import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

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
      password: 'correct-horse-battery-staple-1',
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  expect(login.status).toBe(200);
  return login.body.tokens.access_token as string;
}

describe('internal operations console', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('a tenant user cannot reach the admin console (403); a Platform Admin can list tenants', async () => {
    const org = await registerOrg('admin-403');
    const denied = await request(app)
      .get('/v1/admin/tenants')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(denied.status).toBe(403);
    const adminToken = await makePlatformAdmin(org);
    const res = await request(app)
      .get('/v1/admin/tenants')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBeGreaterThan(0);
    expect(res.body.data[0]).toHaveProperty('users');
    expect(res.body.data[0]).toHaveProperty('open_tickets');
  });

  it('tenant detail shows users, usage, and execution counts; status changes are audited', async () => {
    const org = await registerOrg('admin-tenant');
    const adminToken = await makePlatformAdmin(org);
    const detail = await request(app)
      .get(`/v1/admin/tenants/${org.organization_id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.users).toHaveLength(1);
    expect(detail.body.data.executions.total).toBe('0');
    expect(detail.body.data.usage).toEqual([]);
    const patched = await request(app)
      .patch(`/v1/admin/tenants/${org.organization_id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ onboarding_status: 'in_progress' });
    expect(patched.status).toBe(200);
    expect(patched.body.data.onboarding_status).toBe('in_progress');
    const bad = await request(app)
      .patch(`/v1/admin/tenants/${org.organization_id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'deleted' });
    expect(bad.status).toBe(400);
    const audit = await queryOne<{ action: string }>(
      `SELECT action FROM audit_logs WHERE subject_id = $1 AND action = 'admin.tenants.update' ORDER BY created_at DESC LIMIT 1`,
      [org.organization_id],
    );
    expect(audit?.action).toBe('admin.tenants.update');
    const missing = await request(app)
      .get('/v1/admin/tenants/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(missing.status).toBe(404);
  });

  it('executions are listed failed-first across all tenants', async () => {
    const org = await registerOrg('admin-exec');
    const adminToken = await makePlatformAdmin(org);
    const workflow = await queryOne<{ id: string }>(
      `SELECT id FROM workflows WHERE key = 'load_intake'`,
    );
    await query(
      `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at)
       VALUES ($1, $2, 'failed', now())`,
      [org.organization_id, workflow!.id],
    );
    await query(
      `INSERT INTO workflow_executions (organization_id, workflow_id, status, started_at)
       VALUES ($1, $2, 'completed', now())`,
      [org.organization_id, workflow!.id],
    );
    const res = await request(app)
      .get('/v1/admin/executions')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data[0].status).toBe('failed');
    expect(res.body.data[0].organization_name).toBeTruthy();
    const filtered = await request(app)
      .get('/v1/admin/executions?status=completed')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(filtered.body.data.every((e: { status: string }) => e.status === 'completed')).toBe(
      true,
    );
  });

  it('support tickets work both sides: customer creates, admin replies, customer replies back', async () => {
    const org = await registerOrg('admin-ticket');
    const created = await request(app)
      .post('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject: 'Rate confirmation not importing',
        body: 'The PDF never appears.',
        priority: 'high',
      });
    expect(created.status).toBe(201);
    const ticketId = created.body.data.id as string;
    expect(created.body.data.status).toBe('open');
    const mine = await request(app)
      .get('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(mine.body.data).toHaveLength(1);
    const adminToken = await makePlatformAdmin(org);
    const adminList = await request(app)
      .get('/v1/admin/support-tickets')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminList.status).toBe(200);
    expect(adminList.body.data.some((t: { id: string }) => t.id === ticketId)).toBe(true);
    const reply = await request(app)
      .post(`/v1/admin/support-tickets/${ticketId}/reply`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ body: 'We are looking into it.' });
    expect(reply.status).toBe(201);
    const detail = await request(app)
      .get(`/v1/admin/support-tickets/${ticketId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detail.body.data.messages).toHaveLength(2);
    expect(detail.body.data.messages[1].author_type).toBe('platform_admin');
    expect(detail.body.data.status).toBe('waiting_customer');
    const customerReply = await request(app)
      .post(`/v1/support-tickets/${ticketId}/reply`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ body: 'Any update?' });
    expect(customerReply.status).toBe(201);
    const other = await registerOrg('admin-ticket-other');
    const cross = await request(app)
      .get(`/v1/support-tickets/${ticketId}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(404);
    const resolved = await request(app)
      .patch(`/v1/admin/support-tickets/${ticketId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'resolved', assigned_to: org.user_id });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.status).toBe('resolved');
  });

  it('internal notes are created, listed, and deleted by Platform Admins only', async () => {
    const org = await registerOrg('admin-notes');
    const adminToken = await makePlatformAdmin(org);
    const created = await request(app)
      .post(`/v1/admin/tenants/${org.organization_id}/notes`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Onboarding call', body: 'Owner prefers email over phone.' });
    expect(created.status).toBe(201);
    const list = await request(app)
      .get(`/v1/admin/tenants/${org.organization_id}/notes`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(list.body.data).toHaveLength(1);
    // The org owner was promoted to Platform Admin above, so their old
    // token passes the admin check; a plain tenant user must be denied.
    const other = await registerOrg('admin-notes-other');
    const denied = await request(app)
      .post(`/v1/admin/tenants/${org.organization_id}/notes`)
      .set('Authorization', `Bearer ${other.access_token}`)
      .send({ title: 'Nope', body: 'Tenant users cannot write notes.' });
    expect(denied.status).toBe(403);
    const deleted = await request(app)
      .delete(`/v1/admin/notes/${created.body.data.id}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deleted.status).toBe(200);
    const after = await request(app)
      .get(`/v1/admin/tenants/${org.organization_id}/notes`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(after.body.data).toHaveLength(0);
  });
});
