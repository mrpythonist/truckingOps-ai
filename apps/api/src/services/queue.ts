import { JobsOptions, Queue, Worker } from 'bullmq';
import Redis from 'ioredis';
import { config } from '../config';
import { logger } from '../logger';
import { audit } from './auditService';
import { processDocument } from './documentPipeline';
import { syncIntegration } from './emailSyncService';
import { processEmailMessage } from './loadIntakePipeline';
import { processWorkflowExecutionJob } from './workflowService';

export type JobType =
  | 'audit.flush'
  | 'document.process'
  | 'email.send'
  | 'email.sync'
  | 'load-intake.process'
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

/** Enqueue a job. jobId is derived from the idempotency key when given, so a retry never duplicates work. BullMQ custom ids cannot contain ':', so the derived id uses '-' throughout. */
export async function enqueueJob(
  type: JobType,
  payload: JobPayload,
  idempotencyKey?: string,
): Promise<string> {
  const job = await queue.add(type, payload, {
    ...defaultJobOptions,
    jobId: idempotencyKey ? `${type}-${idempotencyKey}`.replace(/:/g, '-') : undefined,
  });
  return String(job.id);
}

export async function getQueueCounts(): Promise<Record<string, number>> {
  const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed');
  return counts;
}

let worker: Worker<JobPayload> | null = null;

export function startWorker(): Worker<JobPayload> | null {
  if (!config.QUEUE_ENABLED) {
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
        default:
          throw new Error(`Unknown job type: ${job.name}`);
      }
    },
    { connection: queueConnection, concurrency: 5 },
  );
  worker.on('failed', (job, err) => {
    logger.error({ job_id: job?.id, err }, 'Job failed');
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
