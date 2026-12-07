import { createServer, type Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { query, queryOne } from '../src/db';
import { fetchWithRetry } from '../src/services/httpClient';
import { closeQueue, enqueueJob, startWorker, type JobType } from '../src/services/queue';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';

/** Promote an org owner to Platform Admin (MFA first, then login with a code). */
async function makePlatformAdmin(org: TestOrg): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(setup.status).toBe(200);
  const enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ code: authenticator.generate(setup.body.secret as string) });
  expect(enable.status).toBe(200);
  await query(
    `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Platform Admin' AND organization_id IS NULL) WHERE id = $1`,
    [org.user_id],
  );
  const login = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: org.password,
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  expect(login.status).toBe(200);
  return login.body.tokens.access_token as string;
}

async function waitFor(
  check: () => Promise<boolean>,
  timeoutMs = 10_000,
  intervalMs = 200,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return true;
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return check();
}

describe('reliability engineering (v0.9.7)', () => {
  afterAll(async () => {
    await closeQueue().catch(() => undefined);
    await closeTestResources();
  });

  describe('fetchWithRetry', () => {
    let server: Server;
    let base: string;
    const counts = new Map<string, number>();

    beforeAll(async () => {
      server = createServer((req, res) => {
        const path = req.url ?? '/';
        counts.set(path, (counts.get(path) ?? 0) + 1);
        if (path === '/flaky-500') {
          if ((counts.get(path) ?? 0) <= 2) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end('{"error":"boom"}');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
          return;
        }
        if (path === '/rate-limited') {
          if ((counts.get(path) ?? 0) === 1) {
            res.writeHead(429, { 'Retry-After': '0', 'Content-Type': 'application/json' });
            res.end('{"error":"slow down"}');
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"ok":true}');
          return;
        }
        if (path === '/hang') {
          // Never responds: the client timeout must fire.
          return;
        }
        if (path === '/bad-request') {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"error":"bad"}');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('{"ok":true}');
      });
      await new Promise<void>((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('stub server did not bind');
      base = `http://127.0.0.1:${address.port}`;
    });

    afterAll(async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    });

    it('retries 500s and succeeds', async () => {
      const res = await fetchWithRetry(`${base}/flaky-500`, {}, { backoffMs: 10 });
      expect(res.status).toBe(200);
      expect(counts.get('/flaky-500')).toBe(3);
    });

    it('honours Retry-After on 429 and succeeds', async () => {
      const res = await fetchWithRetry(`${base}/rate-limited`, {}, { backoffMs: 10 });
      expect(res.status).toBe(200);
      expect(counts.get('/rate-limited')).toBe(2);
    });

    it('returns 4xx responses without retrying', async () => {
      const res = await fetchWithRetry(`${base}/bad-request`, {}, { backoffMs: 10 });
      expect(res.status).toBe(400);
      expect(counts.get('/bad-request')).toBe(1);
    });

    it('times out a hung provider and throws after the attempts are exhausted', async () => {
      await expect(
        fetchWithRetry(`${base}/hang`, {}, { maxAttempts: 2, timeoutMs: 100, backoffMs: 10 }),
      ).rejects.toThrow();
      expect(counts.get('/hang')).toBe(2);
    });
  });

  describe('dead-letter queue', () => {
    it('records an exhausted job, and a Platform Admin can list, retry, and discard it', async () => {
      const org = await registerOrg('reliability-dlq');
      // A tenant user cannot see the dead-letter queue (checked before
      // this owner is promoted to Platform Admin below).
      const denied = await request(app)
        .get('/v1/admin/dead-letter-jobs')
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(denied.status).toBe(403);
      const adminToken = await makePlatformAdmin(org);

      const worker = startWorker({ force: true });
      expect(worker).not.toBeNull();
      const jobId = await enqueueJob(
        'bogus-test' as JobType,
        { organization_id: org.organization_id, note: 'reliability-probe' },
        undefined,
        { attempts: 1, backoffMs: 10 },
      );
      const found = await waitFor(async () => {
        const row = await queryOne<{ id: string }>(
          `SELECT id FROM dead_letter_jobs WHERE job_id = $1 AND status = 'pending'`,
          [jobId],
        );
        return row !== null;
      });
      expect(found).toBe(true);
      const row = await queryOne<{
        id: string;
        job_type: string;
        error: string;
        attempts: number;
        payload: Record<string, unknown>;
      }>(
        `SELECT id, job_type, error, attempts, payload FROM dead_letter_jobs WHERE job_id = $1`,
        [jobId],
      );
      expect(row?.job_type).toBe('bogus-test');
      expect(row?.error).toContain('Unknown job type');
      // The dead-letter audit event must be recorded: before the v0.9.8
      // audit fix, the numeric BullMQ job id failed the UUID subject
      // column and the event was silently lost.
      const dlqEvent = await queryOne<{ subject_id: string | null }>(
        `SELECT subject_id FROM audit_logs
         WHERE action = 'queue.job.dead_lettered' AND organization_id = $1`,
        [org.organization_id],
      );
      expect(dlqEvent?.subject_id).toBe(row!.id);
      expect(row?.attempts).toBe(1);
      expect(row?.payload.note).toBe('reliability-probe');

      const list = await request(app)
        .get('/v1/admin/dead-letter-jobs?status=pending')
        .set('Authorization', `Bearer ${adminToken}`);
      expect(list.status).toBe(200);
      expect(
        (list.body.data as Array<{ id: string }>).some((d) => d.id === row!.id),
      ).toBe(true);
      // The list-view audit event must be recorded too: before the
      // v0.9.8 audit fix, the literal subject 'list' failed the UUID
      // column and the event was silently lost. The original value is
      // kept in details.subject_ref.
      const viewEvent = await queryOne<{ subject_id: string | null; details: { subject_ref?: string } }>(
        `SELECT subject_id, details FROM audit_logs
         WHERE action = 'admin.dead_letter_jobs.view' AND user_id = $1
         ORDER BY created_at DESC LIMIT 1`,
        [org.user_id],
      );
      expect(viewEvent).not.toBeNull();
      expect(viewEvent!.subject_id).toBeNull();
      expect(viewEvent!.details.subject_ref).toBe('list');

      const retry = await request(app)
        .post(`/v1/admin/dead-letter-jobs/${row!.id}/retry`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(retry.status).toBe(200);
      expect(retry.body.data.status).toBe('retried');
      expect(retry.body.data.retried_job_id).toBeTruthy();

      // A retried row cannot be retried or discarded again.
      const retryAgain = await request(app)
        .post(`/v1/admin/dead-letter-jobs/${row!.id}/retry`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(retryAgain.status).toBe(409);

      // Discard works on a fresh pending row.
      await query(
        `INSERT INTO dead_letter_jobs (organization_id, job_type, job_id, payload, error, attempts)
         VALUES ($1, 'bogus-test', $2, '{}'::jsonb, 'probe', 1)`,
        [org.organization_id, `discard-probe-${randomUUID()}`],
      );
      const probe = await queryOne<{ id: string }>(
        `SELECT id FROM dead_letter_jobs WHERE job_type = 'bogus-test' AND status = 'pending' ORDER BY created_at DESC LIMIT 1`,
      );
      const discard = await request(app)
        .post(`/v1/admin/dead-letter-jobs/${probe!.id}/discard`)
        .set('Authorization', `Bearer ${adminToken}`)
        .send({});
      expect(discard.status).toBe(200);
      expect(discard.body.data.status).toBe('discarded');
    });
  });

  describe('stale-execution recovery', () => {
    it('fails stale running executions and leaves fresh and awaiting ones alone', async () => {
      const org = await registerOrg('reliability-recovery');
      const adminToken = await makePlatformAdmin(org);
      const workflow = await queryOne<{ id: string }>(
        `SELECT id FROM workflows WHERE key = 'load_intake'`,
      );
      const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = 'load_intake'`);
      const staleWorkflow = await queryOne<{ id: string }>(
        `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at, updated_at)
         VALUES ($1, $2, 'running', now() - interval '2 hours', now() - interval '2 hours')
         RETURNING id`,
        [org.organization_id, workflow!.id],
      );
      const freshWorkflow = await queryOne<{ id: string }>(
        `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at)
         VALUES ($1, $2, 'running', now()) RETURNING id`,
        [org.organization_id, workflow!.id],
      );
      const staleAgent = await queryOne<{ id: string }>(
        `INSERT INTO agent_executions (organization_id, agent_id, thread_id, status, started_at, updated_at)
         VALUES ($1, $2, $3, 'running', now() - interval '2 hours', now() - interval '2 hours')
         RETURNING id`,
        [org.organization_id, agent!.id, `thread-${randomUUID()}`],
      );
      // The recovered counts are NOT asserted exactly: recovery is
      // platform-wide, the shared test DB is never truncated, and the
      // hourly maintenance job the DLQ test's worker registers can fire
      // mid-test and recover rows first (observed 2026-12-07: a job
      // recovery landed 8 s before the endpoint call). The seeded-row
      // assertions below are the precise checks; the counts only need
      // to be present numbers.
      const res = await request(app)
        .post('/v1/admin/maintenance/recover-stale')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ threshold_minutes: 30 });
      expect(res.status).toBe(200);
      expect(typeof res.body.data.workflows).toBe('number');
      expect(typeof res.body.data.agents).toBe('number');
      const staleAfter = await queryOne<{ status: string; error: string | null }>(
        `SELECT status, error FROM workflow_executions WHERE id = $1`,
        [staleWorkflow!.id],
      );
      expect(staleAfter?.status).toBe('failed');
      expect(staleAfter?.error).toContain('Stale execution recovered');
      const freshAfter = await queryOne<{ status: string }>(
        `SELECT status FROM workflow_executions WHERE id = $1`,
        [freshWorkflow!.id],
      );
      expect(freshAfter?.status).toBe('running');
      const agentAfter = await queryOne<{ status: string }>(
        `SELECT status FROM agent_executions WHERE id = $1`,
        [staleAgent!.id],
      );
      expect(agentAfter?.status).toBe('timed_out');
      const events = await query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE action IN ('workflow_execution.recovered_stale', 'agent_execution.recovered_stale') AND organization_id = $1`,
        [org.organization_id],
      );
      expect(events.length).toBe(2);
    });
  });

  describe('idempotent actions', () => {
    it('replays a coordination state write instead of creating a second version', async () => {
      const org = await registerOrg('reliability-idem');
      const subjectId = randomUUID();
      const payload = {
        subject_type: 'load',
        subject_id: subjectId,
        state_key: 'intake_stage',
        state_value: { stage: 'extracted' },
      };
      const key = `idem-${randomUUID()}`;
      const first = await request(app)
        .post('/v1/coordination/state')
        .set('Authorization', `Bearer ${org.access_token}`)
        .set('Idempotency-Key', key)
        .send(payload);
      expect(first.status).toBe(201);
      expect(first.body.data.version).toBe(1);
      // The replay uses the same key: it must return the stored
      // response (200), not create a second version.
      const replay = await request(app)
        .post('/v1/coordination/state')
        .set('Authorization', `Bearer ${org.access_token}`)
        .set('Idempotency-Key', key)
        .send(payload);
      expect(replay.status).toBe(200);
      expect(replay.body.data.version).toBe(1);
      const versions = await query<{ version: number }>(
        `SELECT version FROM shared_workflow_state WHERE organization_id = $1 AND subject_type = 'load' AND subject_id = $2 AND state_key = 'intake_stage' ORDER BY version`,
        [org.organization_id, subjectId],
      );
      expect(versions.map((v) => v.version)).toEqual([1]);
    });
  });
});
