import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { queryOne } from '../src/db';
import { getQueueCounts } from '../src/services/queue';
import { processWorkflowExecutionJob } from '../src/services/workflowService';

async function insertExecution(
  orgId: string,
  status: string,
): Promise<{ id: string; workflow_id: string }> {
  const workflow = await queryOne<{ id: string }>(
    `SELECT id FROM workflows WHERE key = 'load_intake'`,
  );
  const row = await queryOne<{ id: string; workflow_id: string }>(
    `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at)
     VALUES ($1, $2, $3, now()) RETURNING id, workflow_id`,
    [orgId, workflow!.id, status],
  );
  return row!;
}

async function insertException(orgId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO exceptions (organization_id, type, severity, status, title)
     VALUES ($1, 'missing_field', 'high', 'open', 'Rate confirmation missing total rate')
     RETURNING id`,
    [orgId],
  );
  return row!.id;
}

async function loginAs(org: TestOrg, role: string): Promise<string> {
  const email = uniqueEmail(role.toLowerCase().replace(/[^a-z]/g, ''));
  const created = await request(app)
    .post('/v1/users')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({
      email,
      password: 'correct-horse-battery-staple-1',
      first_name: role,
      last_name: 'User',
      role,
    });
  expect(created.status).toBe(201);
  const login = await request(app)
    .post('/v1/auth/login')
    .send({ email, password: 'correct-horse-battery-staple-1' });
  return login.body.tokens.access_token as string;
}

describe('workflow management', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('lists the seven seeded workflow definitions', async () => {
    const org = await registerOrg('wf-defs');
    const res = await request(app)
      .get('/v1/workflows')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(7);
    const intake = res.body.data.find((w: { key: string }) => w.key === 'load_intake');
    expect(intake.name).toBe('Load Intake');
    const one = await request(app)
      .get('/v1/workflows/load_intake')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(one.status).toBe(200);
    expect(one.body.workflow.executions).toBe('0');
  });

  it('execution records are honestly empty before any run; cancel rejects non-running', async () => {
    const org = await registerOrg('wf-empty');
    const list = await request(app)
      .get('/v1/workflow-executions')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.status).toBe(200);
    expect(list.body.pagination.total).toBe(0);

    const failed = await insertExecution(org.organization_id, 'failed');
    const cancelFailed = await request(app)
      .post(`/v1/workflow-executions/${failed.id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(cancelFailed.status).toBe(409);

    const running = await insertExecution(org.organization_id, 'running');
    const cancelled = await request(app)
      .post(`/v1/workflow-executions/${running.id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.execution.status).toBe('cancelled');

    const detail = await request(app)
      .get(`/v1/workflow-executions/${running.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.execution.status).toBe('cancelled');
    expect(detail.body.agent_executions).toEqual([]);
    expect(detail.body.approvals).toEqual([]);
  });

  it('retry creates a new execution and enqueues a dispatch job; the job fails honestly without a runtime', async () => {
    const org = await registerOrg('wf-retry');
    const failed = await insertExecution(org.organization_id, 'failed');
    const retry = await request(app)
      .post(`/v1/workflow-executions/${failed.id}/retry`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(retry.status).toBe(201);
    expect(retry.body.execution.status).toBe('running');
    expect(retry.body.retried_from).toBe(failed.id);

    const counts = await getQueueCounts();
    expect(counts.waiting + counts.delayed).toBeGreaterThanOrEqual(1);

    // The worker is off in tests (QUEUE_ENABLED=false); call the job
    // processor directly to verify the honest failure path.
    const outcome = await processWorkflowExecutionJob({
      workflow_execution_id: retry.body.execution.id as string,
      workflow_key: 'load_intake',
      organization_id: org.organization_id,
    });
    expect(outcome).toEqual({ ok: false, reason: 'no_agent_runtime' });
    const after = await queryOne<{ status: string; error: string }>(
      `SELECT status, error FROM workflow_executions WHERE id = $1`,
      [retry.body.execution.id],
    );
    expect(after?.status).toBe('failed');
    expect(after?.error).toMatch(/No agent runtime registered for workflow load_intake/);

    // A second retry of the same failed execution is a new attempt.
    const retry2 = await request(app)
      .post(`/v1/workflow-executions/${failed.id}/retry`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(retry2.status).toBe(201);
    expect(retry2.body.execution.id).not.toBe(retry.body.execution.id);
  });

  it('schedules are stored and validated; timed execution is not claimed', async () => {
    const org = await registerOrg('wf-sched');
    const bad = await request(app)
      .post('/v1/workflow-schedules')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ workflow_key: 'load_intake', cron: 'every day' });
    expect(bad.status).toBe(400);
    const unknown = await request(app)
      .post('/v1/workflow-schedules')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ workflow_key: 'nope', cron: '0 6 * * *' });
    expect(unknown.status).toBe(400);

    const created = await request(app)
      .post('/v1/workflow-schedules')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ workflow_key: 'load_intake', cron: '0 6 * * 1-5' });
    expect(created.status).toBe(201);
    expect(created.body.schedule.next_run_at).toBeNull();
    expect(created.body.schedule.enabled).toBe(true);

    const dup = await request(app)
      .post('/v1/workflow-schedules')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ workflow_key: 'load_intake', cron: '0 6 * * 1-5' });
    expect(dup.status).toBe(409);

    const list = await request(app)
      .get('/v1/workflow-schedules')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(1);

    const disabled = await request(app)
      .patch(`/v1/workflow-schedules/${created.body.schedule.id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ enabled: false });
    expect(disabled.status).toBe(200);
    expect(disabled.body.schedule.enabled).toBe(false);

    const deleted = await request(app)
      .delete(`/v1/workflow-schedules/${created.body.schedule.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(deleted.status).toBe(200);
  });

  it('exceptions: assign, resolve, dismiss, with role rules', async () => {
    const org = await registerOrg('wf-exc');
    const dispatcher = await loginAs(org, 'Dispatcher');
    const safety = await loginAs(org, 'Safety');
    const id = await insertException(org.organization_id);

    const assignBadUser = await request(app)
      .post(`/v1/exceptions/${id}/assign`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ user_id: '00000000-0000-0000-0000-000000000000' });
    expect(assignBadUser.status).toBe(400);

    const assigned = await request(app)
      .post(`/v1/exceptions/${id}/assign`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ user_id: org.user_id });
    expect(assigned.status).toBe(200);
    expect(assigned.body.exception.status).toBe('in_review');

    const safetyResolve = await request(app)
      .post(`/v1/exceptions/${id}/resolve`)
      .set('Authorization', `Bearer ${safety}`)
      .send({ note: 'done' });
    expect(safetyResolve.status).toBe(403);

    const resolved = await request(app)
      .post(`/v1/exceptions/${id}/resolve`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ note: 'Rate confirmed with broker by phone.' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.exception.status).toBe('resolved');

    const id2 = await insertException(org.organization_id);
    const dispatcherDismiss = await request(app)
      .post(`/v1/exceptions/${id2}/dismiss`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ reason: 'not real' });
    expect(dispatcherDismiss.status).toBe(403);
    const dismissed = await request(app)
      .post(`/v1/exceptions/${id2}/dismiss`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ reason: 'Duplicate of an earlier exception.' });
    expect(dismissed.status).toBe(200);
    expect(dismissed.body.exception.status).toBe('dismissed');

    const list = await request(app)
      .get('/v1/exceptions?status=resolved')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.pagination.total).toBe(1);
  });

  it('a second tenant cannot see another tenant’s executions or exceptions', async () => {
    const orgA = await registerOrg('wf-tenant-a');
    const orgB = await registerOrg('wf-tenant-b');
    const exec = await insertExecution(orgA.organization_id, 'failed');
    const excId = await insertException(orgA.organization_id);
    const crossExec = await request(app)
      .get(`/v1/workflow-executions/${exec.id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(crossExec.status).toBe(404);
    const crossExc = await request(app)
      .get(`/v1/exceptions/${excId}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(crossExc.status).toBe(404);
    const listB = await request(app)
      .get('/v1/exceptions')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(listB.body.pagination.total).toBe(0);
  });
});
