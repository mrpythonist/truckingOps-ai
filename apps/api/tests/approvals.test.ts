import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

async function insertLoad(orgId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO loads (organization_id, idempotency_key) VALUES ($1, $2) RETURNING id`,
    [orgId, `load-${Date.now()}-${Math.random()}`],
  );
  return row!.id;
}

async function insertApproval(
  orgId: string,
  loadId: string,
  executionId: string | null = null,
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO approvals (organization_id, subject_type, subject_id, workflow_execution_id, requested_by, payload)
     VALUES ($1, 'load_draft', $2, $3, 'agent:load_intake', '{"load_number": "TO-1001", "total_rate_cents": 150000}') RETURNING id`,
    [orgId, loadId, executionId],
  );
  return row!.id;
}

async function insertExecution(orgId: string, status: string): Promise<string> {
  const workflow = await queryOne<{ id: string }>(
    `SELECT id FROM workflows WHERE key = 'load_intake'`,
  );
  const row = await queryOne<{ id: string }>(
    `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at)
     VALUES ($1, $2, $3, now()) RETURNING id`,
    [orgId, workflow!.id, status],
  );
  return row!.id;
}

/** Enable MFA on the org owner and return a fresh token (totp_enabled). */
async function loginWithMfa(org: TestOrg): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(setup.status).toBe(200);
  const enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ code: authenticator.generate(setup.body.secret as string) });
  expect(enable.status).toBe(200);
  // TOTP codes flip every 30s; a code generated on the boundary can expire
  // before the server checks it. Retry the login once with a fresh code,
  // the same window-flip tolerance as loginWithMfaOnce in helpers.ts.
  let login = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: 'correct-horse-battery-staple-1',
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  if (login.status !== 200) {
    login = await request(app)
      .post('/v1/auth/login')
      .send({
        email: org.email,
        password: 'correct-horse-battery-staple-1',
        totp_code: authenticator.generate(setup.body.secret as string),
      });
  }
  expect(login.status).toBe(200);
  return login.body.tokens.access_token as string;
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

describe('approval center', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('lists pending approvals first and shows the subject summary with documents', async () => {
    const org = await registerOrg('ap-list');
    const loadId = await insertLoad(org.organization_id);
    await query(
      `INSERT INTO documents (organization_id, load_id, type, original_filename, storage_key, sha256, source)
       VALUES ($1, $2, 'rate_confirmation', 'rc-1001.pdf', 'test/rc-1001.pdf', 'abc', 'upload')`,
      [org.organization_id, loadId],
    );
    const approvalId = await insertApproval(org.organization_id, loadId);
    const res = await request(app)
      .get('/v1/approvals')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].status).toBe('pending');
    const detail = await request(app)
      .get(`/v1/approvals/${approvalId}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.subject.id).toBe(loadId);
    expect(detail.body.data.subject.status).toBe('draft');
    expect(detail.body.data.documents).toHaveLength(1);
    expect(detail.body.data.documents[0].type).toBe('rate_confirmation');
  });

  it('refuses to decide without MFA (403), then approves with MFA and marks the load approved', async () => {
    const org = await registerOrg('ap-mfa');
    const loadId = await insertLoad(org.organization_id);
    const approvalId = await insertApproval(org.organization_id, loadId);
    const noMfa = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ decision: 'approved', note: 'Looks right.' });
    expect(noMfa.status).toBe(403);
    expect(noMfa.body.error.code).toBe('FORBIDDEN');
    const token = await loginWithMfa(org);
    const decided = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved', note: 'Looks right.' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.decided.status).toBe('approved');
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('approved');
  });

  it('accepts an edited decision only with edits, and rejects a second decision (409)', async () => {
    const org = await registerOrg('ap-edit');
    const token = await loginWithMfa(org);
    const loadId = await insertLoad(org.organization_id);
    const approvalId = await insertApproval(org.organization_id, loadId);
    const noEdits = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'edited' });
    expect(noEdits.status).toBe(400);
    const edited = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'edited', edits: { total_rate_cents: 152000 }, note: 'Rate corrected.' });
    expect(edited.status).toBe(200);
    expect(edited.body.data.decided.status).toBe('edited');
    const again = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved' });
    expect(again.status).toBe(409);
  });

  it('rejecting creates an approval_rejected exception and moves the linked execution to exception', async () => {
    const org = await registerOrg('ap-reject');
    const token = await loginWithMfa(org);
    const loadId = await insertLoad(org.organization_id);
    const executionId = await insertExecution(org.organization_id, 'awaiting_approval');
    const approvalId = await insertApproval(org.organization_id, loadId, executionId);
    const rejected = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'rejected', note: 'Rate does not match the confirmation.' });
    expect(rejected.status).toBe(200);
    expect(rejected.body.data.exception_id).toBeTruthy();
    const exception = await queryOne<{ type: string; status: string }>(
      `SELECT type, status FROM exceptions WHERE id = $1`,
      [rejected.body.data.exception_id as string],
    );
    expect(exception!.type).toBe('approval_rejected');
    expect(exception!.status).toBe('open');
    const execution = await queryOne<{ status: string }>(
      `SELECT status FROM workflow_executions WHERE id = $1`,
      [executionId],
    );
    expect(execution!.status).toBe('exception');
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('draft');
  });

  it('a Dispatcher cannot decide approvals (403) and cross-tenant approvals are 404', async () => {
    const org = await registerOrg('ap-rbac');
    const loadId = await insertLoad(org.organization_id);
    const approvalId = await insertApproval(org.organization_id, loadId);
    const dispatcher = await loginAs(org, 'Dispatcher');
    const res = await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ decision: 'approved' });
    expect(res.status).toBe(403);
    const other = await registerOrg('ap-other');
    const cross = await request(app)
      .get(`/v1/approvals/${approvalId}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(404);
  });

  it('escalating a pending approval notifies the organization owners', async () => {
    const org = await registerOrg('ap-escalate');
    const loadId = await insertLoad(org.organization_id);
    const approvalId = await insertApproval(org.organization_id, loadId);
    const res = await request(app)
      .post(`/v1/approvals/${approvalId}/escalate`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.notified_owners).toBe(1);
    const notifications = await query<{ type: string }>(
      `SELECT type FROM notifications WHERE organization_id = $1`,
      [org.organization_id],
    );
    expect(notifications).toHaveLength(1);
    expect(notifications[0].type).toBe('approval_escalated');
  });

  it('history lists decided approvals and policies are created, validated, and deduped', async () => {
    const org = await registerOrg('ap-policy');
    const token = await loginWithMfa(org);
    const loadId = await insertLoad(org.organization_id);
    const approvalId = await insertApproval(org.organization_id, loadId);
    await request(app)
      .post(`/v1/approvals/${approvalId}/decide`)
      .set('Authorization', `Bearer ${token}`)
      .send({ decision: 'approved' });
    const history = await request(app)
      .get('/v1/approvals/history')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].status).toBe('approved');
    expect(history.body.data[0].decided_by_name).toBe('Test Owner');
    const role = await queryOne<{ id: string }>(
      `SELECT id FROM roles WHERE name = 'Owner' AND organization_id IS NULL`,
    );
    const created = await request(app)
      .post('/v1/approval-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject_type: 'load_draft', required_role_id: role!.id, escalation_after_hours: 24 });
    expect(created.status).toBe(201);
    expect(created.body.data.escalation_after_hours).toBe(24);
    const duplicate = await request(app)
      .post('/v1/approval-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject_type: 'load_draft' });
    expect(duplicate.status).toBe(409);
    const badRole = await request(app)
      .post('/v1/approval-policies')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject_type: 'invoice_draft',
        required_role_id: '00000000-0000-0000-0000-000000000000',
      });
    expect(badRole.status).toBe(400);
    const list = await request(app)
      .get('/v1/approval-policies')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data).toHaveLength(1);
  });
});
