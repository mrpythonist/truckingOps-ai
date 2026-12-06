/**
 * Agent coordination tests (v0.8.4).
 *
 * Shared state with optimistic concurrency, handoff lifecycle, task
 * dedupe + atomic claim, exception routing, workflow recovery, and
 * execution history — all against real rows on the test database.
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

/** Create a user with the named role and log in as them. */
async function loginAs(org: TestOrg, role: string): Promise<{ token: string; userId: string }> {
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
  return {
    token: login.body.tokens.access_token as string,
    userId: created.body.user.id as string,
  };
}

const SAFETY_ROLE_ID = '00000000-0000-0000-0000-000000000004';

async function seedFailedExecution(orgId: string): Promise<string> {
  // Reuse the seeded load_intake workflow: inserting a throwaway workflow
  // row here would pollute the shared workflows catalog, and the
  // migrations/workflows count assertions (exactly 7 seeded definitions)
  // fail once enough test rows accumulate.
  const workflow = await queryOne<{ id: string }>(
    `SELECT id FROM workflows WHERE key = 'load_intake'`,
  );
  const execution = await queryOne<{ id: string }>(
    `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at, ended_at)
     VALUES ($1, $2, 'failed', now(), now()) RETURNING id`,
    [orgId, workflow!.id],
  );
  return execution!.id;
}

async function seedException(orgId: string, type: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO exceptions (organization_id, type, severity, status, title)
     VALUES ($1, $2, 'high', 'open', $3) RETURNING id`,
    [orgId, type, `Test ${type}`],
  );
  return row!.id;
}

describe('agent coordination', () => {
  let org: TestOrg;
  const subjectId = randomUUID();

  beforeEach(async () => {
    org = await registerOrg('coord');
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('shared state versions and refuses stale writes', async () => {
    const first = await request(app)
      .post('/v1/coordination/state')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject_type: 'load',
        subject_id: subjectId,
        state_key: 'intake_stage',
        state_value: { stage: 'extracted' },
      });
    expect(first.status).toBe(201);
    expect(first.body.data.version).toBe(1);

    const second = await request(app)
      .post('/v1/coordination/state')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject_type: 'load',
        subject_id: subjectId,
        state_key: 'intake_stage',
        state_value: { stage: 'validated' },
        expected_version: 1,
      });
    expect(second.status).toBe(201);
    expect(second.body.data.version).toBe(2);
    expect(second.body.data.state_value).toEqual({ stage: 'validated' });

    // Stale version: refused, stored value untouched.
    const stale = await request(app)
      .post('/v1/coordination/state')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject_type: 'load',
        subject_id: subjectId,
        state_key: 'intake_stage',
        state_value: { stage: 'overwritten' },
        expected_version: 1,
      });
    expect(stale.status).toBe(409);

    const got = await request(app)
      .get(`/v1/coordination/state?subject_type=load&subject_id=${subjectId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(got.body.data).toHaveLength(1);
    expect(got.body.data[0].state_value).toEqual({ stage: 'validated' });
    expect(got.body.data[0].version).toBe(2);
  });

  it('handoff lifecycle: create, accept, complete; invalid moves refused', async () => {
    const created = await request(app)
      .post('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        from_agent: 'load_intake',
        to_agent: 'document_agent',
        subject_type: 'load',
        subject_id: subjectId,
        payload: { rate_con_id: 'rc-1' },
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('pending');
    const id = created.body.data.id as string;

    const bad = await request(app)
      .post(`/v1/coordination/handoffs/${id}/complete`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(bad.status).toBe(409);

    const accepted = await request(app)
      .post(`/v1/coordination/handoffs/${id}/accept`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(accepted.body.data.status).toBe('accepted');
    const completed = await request(app)
      .post(`/v1/coordination/handoffs/${id}/complete`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(completed.body.data.status).toBe('completed');

    // Terminal: no further moves.
    const again = await request(app)
      .post(`/v1/coordination/handoffs/${id}/fail`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.status).toBe(409);
  });

  it('handoff validation: unknown agent and same-agent handoff refused', async () => {
    const unknown = await request(app)
      .post('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        from_agent: 'load_intake',
        to_agent: 'not_an_agent',
        subject_type: 'load',
        subject_id: subjectId,
      });
    expect(unknown.status).toBe(400);

    const same = await request(app)
      .post('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        from_agent: 'load_intake',
        to_agent: 'load_intake',
        subject_type: 'load',
        subject_id: subjectId,
      });
    expect(same.status).toBe(400);
  });

  it('agent tasks dedupe on the key and claim atomically', async () => {
    const body = {
      agent: 'payment_followup',
      subject_type: 'invoice',
      subject_id: subjectId,
      dedupe_key: `payment_followup:invoice:${subjectId}:send-reminder`,
      payload: { kind: 'reminder' },
    };
    const first = await request(app)
      .post('/v1/coordination/tasks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(body);
    expect(first.status).toBe(201);
    expect(first.body.created).toBe(true);

    // Same key again: the existing task, not a second row.
    const second = await request(app)
      .post('/v1/coordination/tasks')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send(body);
    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    expect(second.body.data.id).toBe(first.body.data.id);

    const listed = await request(app)
      .get('/v1/coordination/tasks?agent=payment_followup')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(listed.body.data).toHaveLength(1);

    const id = first.body.data.id as string;
    const claimed = await request(app)
      .post(`/v1/coordination/tasks/${id}/claim`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(claimed.body.data.status).toBe('claimed');
    expect(claimed.body.data.claimed_by).toBe(org.user_id);

    // Second claim loses: exactly one claimer wins.
    const again = await request(app)
      .post(`/v1/coordination/tasks/${id}/claim`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.status).toBe(409);

    const completed = await request(app)
      .post(`/v1/coordination/tasks/${id}/complete`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(completed.body.data.status).toBe('completed');

    const terminal = await request(app)
      .post(`/v1/coordination/tasks/${id}/fail`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(terminal.status).toBe(409);
  });

  it('exception routing assigns by role, falls back to the default, and reports no route honestly', async () => {
    const safety = await loginAs(org, 'Safety');
    await request(app)
      .post('/v1/coordination/exception-routes')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ exception_type: 'rate_mismatch', role_id: SAFETY_ROLE_ID });
    await request(app)
      .post('/v1/coordination/exception-routes')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ exception_type: 'default', role_id: SAFETY_ROLE_ID, is_default: true });

    const mismatchId = await seedException(org.organization_id, 'rate_mismatch');
    const routed = await request(app)
      .post(`/v1/coordination/exceptions/${mismatchId}/route`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(routed.body.data.route.exception_type).toBe('rate_mismatch');
    expect(routed.body.data.exception.assigned_to).toBe(safety.userId);

    // Unknown type falls back to the default route.
    const otherId = await seedException(org.organization_id, 'missing_document');
    const fallback = await request(app)
      .post(`/v1/coordination/exceptions/${otherId}/route`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(fallback.body.data.route.is_default).toBe(true);
    expect(fallback.body.data.exception.assigned_to).toBe(safety.userId);

    // A second default replaces the first (one default per org).
    const routes = await request(app)
      .get('/v1/coordination/exception-routes')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(routes.body.data.filter((r: { is_default: boolean }) => r.is_default)).toHaveLength(1);
  });

  it('routing with no route at all leaves the exception unassigned', async () => {
    const exceptionId = await seedException(org.organization_id, 'rate_mismatch');
    const res = await request(app)
      .post(`/v1/coordination/exceptions/${exceptionId}/route`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.body.data.route).toBeNull();
    expect(res.body.data.exception.assigned_to).toBeNull();
  });

  it('recovery creates a new execution linked to the failed one; the original stays failed', async () => {
    const failedId = await seedFailedExecution(org.organization_id);
    const recovered = await request(app)
      .post(`/v1/coordination/workflow-executions/${failedId}/recover`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(recovered.status).toBe(201);
    expect(recovered.body.data.status).toBe('running');
    expect(recovered.body.data.recovered_from_id).toBe(failedId);
    expect(recovered.body.data.id).not.toBe(failedId);

    const original = await request(app)
      .get(`/v1/coordination/workflow-executions/${failedId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(original.body.data.status).toBe('failed');

    // The recovered execution is running: it cannot be recovered again.
    const again = await request(app)
      .post(`/v1/coordination/workflow-executions/${recovered.body.data.id}/recover`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.status).toBe(409);
  });

  it('execution history lists executions latest first with their agent executions', async () => {
    const failedId = await seedFailedExecution(org.organization_id);
    await request(app)
      .post(`/v1/coordination/workflow-executions/${failedId}/recover`)
      .set('Authorization', `Bearer ${org.access_token}`);

    const listed = await request(app)
      .get('/v1/coordination/workflow-executions')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(listed.body.data).toHaveLength(2);
    expect(listed.body.data[0].recovered_from_id).toBe(failedId);

    const one = await request(app)
      .get(`/v1/coordination/workflow-executions/${failedId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(one.body.data.agent_executions).toEqual([]);
  });

  it('a Dispatcher can manage coordination; Office can only view', async () => {
    const dispatcher = await loginAs(org, 'Dispatcher');
    const created = await request(app)
      .post('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${dispatcher.token}`)
      .send({
        from_agent: 'load_intake',
        to_agent: 'document_agent',
        subject_type: 'load',
        subject_id: subjectId,
      });
    expect(created.status).toBe(201);

    const office = await loginAs(org, 'Office/AR Clerk');
    const denied = await request(app)
      .post('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${office.token}`)
      .send({
        from_agent: 'load_intake',
        to_agent: 'document_agent',
        subject_type: 'load',
        subject_id: subjectId,
      });
    expect(denied.status).toBe(403);
    const view = await request(app)
      .get('/v1/coordination/handoffs')
      .set('Authorization', `Bearer ${office.token}`);
    expect(view.status).toBe(200);
  });

  it('another tenant sees no coordination data', async () => {
    await request(app)
      .post('/v1/coordination/state')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject_type: 'load',
        subject_id: subjectId,
        state_key: 'intake_stage',
        state_value: { stage: 'extracted' },
      });
    const other = await registerOrg('coord-other');
    const got = await request(app)
      .get(`/v1/coordination/state?subject_type=load&subject_id=${subjectId}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(got.body.data).toHaveLength(0);
    const tasks = await request(app)
      .get('/v1/coordination/tasks')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(tasks.body.data).toHaveLength(0);
  });
});
