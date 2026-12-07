import { JobsOptions, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { config } from '../config';
import { query, queryOne } from '../db';
import { logger } from '../logger';
import { audit } from './auditService';
import { processDocument } from './documentPipeline';
import { syncIntegration } from './emailSyncService';
import { processEmailMessage } from './loadIntakePipeline';
import { recoverStaleExecutions } from './recoveryService';
import { processWorkflowExecutionJob } from './workflowService';

export type JobType =
  | 'audit.flush'
  | 'document.process'
  | 'email.send'
  | 'email.sync'
  | 'load-intake.process'
  | 'maintenance.recover-stale'
  | 'noop'
  | 'workflow-execution';

export interface JobPayload {
  [key: string]: unknown;
}

// BullMQ needs its own connection with maxRetriesPerRequest: null, and
// must not share the application's Redis client: sharing can leave the
// client in a blocked state and hang shutdown.
const queueConnection = new Redis(config.REDIS_URL, { maxRetriesPerRequest: null });

export const queue = new Queue<JobPayload>(`truckingops`, { connection: queueConnection });

const defaultJobOptions: JobsOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5_000 },
  removeOnComplete: { count: 1000 },
  removeOnFail: { count: 1000 },
};

export interface EnqueueOptions {
  /** Override the default attempt count (3). Tests use 1 so a failing job reaches the DLQ immediately. */
  attempts?: number;
  /** Override the base exponential-backoff delay in ms (default 5_000). */
  backoffMs?: number;
}

/** Enqueue a job. jobId is derived from the idempotency key when given, so a retry never duplicates work. BullMQ custom ids cannot contain ':', so the derived id uses '-' throughout. */
export async function enqueueJob(
  type: JobType,
  payload: JobPayload,
  idempotencyKey?: string,
  options?: EnqueueOptions,
): Promise<string> {
  const job = await queue.add(type, payload, {
    ...defaultJobOptions,
    attempts: options?.attempts ?? defaultJobOptions.attempts,
    backoff: { type: 'exponential', delay: options?.backoffMs ?? 5_000 },
    jobId: idempotencyKey ? `${type}-${idempotencyKey}`.replace(/:/g, '-') : undefined,
  });
  return String(job.id);
}

export async function getQueueCounts(): Promise<Record<string, number>> {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  return counts;
}

let worker: Worker<JobPayload> | null = null;

/**
 * Record a permanently failed job in the dead-letter table (migration
 * 047). BullMQ has no native DLQ, and its failed set is capped, so
 * without this a job that exhausts its attempts simply vanishes. The
 * insert must never break the worker, so every failure here is logged
 * and swallowed. Exported for tests, which call it directly; the
 * worker calls it from the 'failed' event.
 */
export async function recordDeadLetterJob(job: {
  id?: string;
  name: string;
  data: JobPayload;
  attemptsMade: number;
  opts?: { attempts?: number };
  failedReason?: string;
}): Promise<void> {
  const maxAttempts = job.opts?.attempts ?? 1;
  if (job.attemptsMade < maxAttempts) return;
  try {
    const organizationId =
      typeof job.data.organization_id === 'string' ? job.data.organization_id : null;
    const inserted = await queryOne<{ id: string }>(
      `INSERT INTO dead_letter_jobs (organization_id, job_type, job_id, payload, error, attempts)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [
        organizationId,
        job.name,
        job.id ?? 'unknown',
        JSON.stringify(job.data),
        (job.failedReason ?? 'unknown error').slice(0, 2000),
        job.attemptsMade,
      ],
    );
    await audit({
      organization_id: organizationId,
      actor_type: 'system',
      actor_id: 'queue',
      action: 'queue.job.dead_lettered',
      subject_type: 'dead_letter_job',
      subject_id: inserted!.id,
      details: { job_type: job.name, attempts: job.attemptsMade, job_id: job.id ?? 'unknown' },
    });
  } catch (err) {
    logger.error({ err, job_id: job.id }, 'Failed to record dead-letter job');
  }
}

export function startWorker(options?: { force?: boolean }): Worker<JobPayload> | null {
  if (!config.QUEUE_ENABLED && !options?.force) {
    logger.info('Queue worker disabled (QUEUE_ENABLED=false)');
    return null;
  }
  worker = new Worker<JobPayload>(
    `truckingops`,
    async (job) => {
      logger.info({ job_id: job.id, type: job.name }, 'Processing job');
      switch (job.name as JobType) {
        case 'noop':
          return { ok: true };
        case 'audit.flush':
          // Audit writes are synchronous today; this job exists so the
          // pipeline is exercised end to end and can take over later.
          return { ok: true, flushed: 0 };
        case 'email.send':
          await audit({
            actor_type: 'system',
            actor_id: 'queue',
            action: 'email.send.queued',
            details: { to: job.data.to },
          });
          return { ok: true };
        case 'email.sync':
          await syncIntegration(String(job.data.organization_id), String(job.data.integration_id));
          return { ok: true };
        case 'load-intake.process':
          return processEmailMessage(
            String(job.data.organization_id),
            String(job.data.email_message_id),
            { user_id: null, actor_type: 'system' },
          );
        case 'document.process':
          return processDocument(String(job.data.organization_id), String(job.data.document_id));
        case 'workflow-execution':
          return processWorkflowExecutionJob({
            workflow_execution_id: String(job.data.workflow_execution_id),
            workflow_key: String(job.data.workflow_key),
            organization_id: String(job.data.organization_id),
          });
        case 'maintenance.recover-stale':
          return recoverStaleExecutions();
        default:
          throw new Error(`Unknown job type: ${job.name}`);
      }
    },
    { connection: queueConnection, concurrency: 5 },
  );
  worker.on('failed', (job, err) => {
    logger.error({ job_id: job?.id, err }, 'Job failed');
    if (job) {
      void recordDeadLetterJob({
        id: job.id,
        name: job.name,
        data: job.data,
        attemptsMade: job.attemptsMade,
        opts: { attempts: job.opts.attempts },
        failedReason: err.message,
      });
    }
  });
  // Hourly stale-execution recovery (v0.9.7). The repeatable job is
  // registered on every worker start with a fixed id, so starting the
  // worker twice does not schedule it twice. It also runs on demand
  // from POST /v1/admin/maintenance/recover-stale.
  void queue
    .add(
      'maintenance.recover-stale',
      {},
      { repeat: { pattern: '0 * * * *' }, jobId: 'maintenance-recover-stale-hourly' },
    )
    .catch((err: unknown) => {
      logger.error({ err }, 'Failed to schedule hourly stale-execution recovery');
    });
  return worker;
}

export async function closeQueue(): Promise<void> {
  if (worker) {
    await worker.close().catch(() => undefined);
    worker = null;
  }
  await queue.close().catch(() => undefined);
  queueConnection.disconnect();
}
