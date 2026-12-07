/**
 * Service management tests (v0.9.1).
 *
 * Plan-derived service configs, the human supervision queue with
 * one open assignment per subject, and SLA events computed from the
 * clock — response and resolution targets from the config's hours.
 */
import { randomUUID } from 'node:crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';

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
  const { query } = await import('../src/db');
  await query(
    `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Platform Admin' AND organization_id IS NULL) WHERE id = $1`,
    [org.user_id],
  );
  // One retry: a TOTP code generated near a window boundary can 401
  // (known test flake — see the Phase 7 run log).
  let login = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: 'correct-horse-battery-staple-1',
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  if (login.status === 401) {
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
  expect(login.status).toBe(200);
  return {
    token: login.body.tokens.access_token as string,
    userId: created.body.user.id as string,
  };
}

describe('service management', () => {
  let org: TestOrg;
  let adminOrg: TestOrg;
  let adminToken: string;

  beforeEach(async () => {
    // The admin lives in a separate organization: promoting org's owner
    // would replace its tenant role, and tenant endpoints check the
    // role's permissions (a Platform Admin holds service:manage, not
    // service:view).
    org = await registerOrg('svc');
    adminOrg = await registerOrg('svc-admin');
    adminToken = await makePlatformAdmin(adminOrg);
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('creates the config with Starter defaults and lets the Owner read it', async () => {
    const res = await request(app)
      .get('/v1/service/config')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.supervision_queue).toBe('shared');
    expect(res.body.data.sla_response_hours).toBe(24);
    expect(res.body.data.sla_resolution_hours).toBe(72);
  });

  it('keeps the Dispatcher out and lets the Office/AR Clerk view', async () => {
    const dispatcher = await loginAs(org, 'Dispatcher');
    const denied = await request(app)
      .get('/v1/service/config')
      .set('Authorization', `Bearer ${dispatcher.token}`);
    expect(denied.status).toBe(403);
    const clerk = await loginAs(org, 'Office/AR Clerk');
    const allowed = await request(app)
      .get('/v1/service/config')
      .set('Authorization', `Bearer ${clerk.token}`);
    expect(allowed.status).toBe(200);
  });

  it('lets a Platform Admin update a customer config; a tenant cannot', async () => {
    const tenantOrg = await registerOrg('svc-tenant');
    const tenant = await request(app)
      .patch(`/v1/admin/service-configs/${tenantOrg.organization_id}`)
      .set('Authorization', `Bearer ${tenantOrg.access_token}`)
      .send({ supervision_queue: 'priority' });
    expect(tenant.status).toBe(403);
    const updated = await request(app)
      .patch(`/v1/admin/service-configs/${org.organization_id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ supervision_queue: 'priority', sla_response_hours: 4, sla_resolution_hours: 24 });
    expect(updated.status).toBe(200);
    expect(updated.body.data.supervision_queue).toBe('priority');
    expect(updated.body.data.sla_response_hours).toBe(4);
    const bad = await request(app)
      .patch(`/v1/admin/service-configs/${org.organization_id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ sla_response_hours: 0 });
    expect(bad.status).toBe(400);
    const missing = await request(app)
      .patch(`/v1/admin/service-configs/${randomUUID()}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ supervision_queue: 'shared' });
    expect(missing.status).toBe(404);
  });

  it('dedupes supervision assignments: one open assignment per subject', async () => {
    const subjectId = randomUUID();
    const first = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/supervision-assignments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'support_ticket',
        subject_id: subjectId,
        notes: 'Needs a human.',
      });
    expect(first.status).toBe(201);
    expect(first.body.data.created).toBe(true);
    expect(first.body.data.queue).toBe('shared');
    const second = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/supervision-assignments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'support_ticket',
        subject_id: subjectId,
      });
    expect(second.status).toBe(200);
    expect(second.body.data.created).toBe(false);
    expect(second.body.data.id).toBe(first.body.data.id);
    const tenantList = await request(app)
      .get('/v1/service/assignments')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(tenantList.status).toBe(200);
    expect(tenantList.body.data).toHaveLength(1);
  });

  it('moves assignments through the status machine and refuses bad moves', async () => {
    const subjectId = randomUUID();
    const created = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/supervision-assignments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'exception',
        subject_id: subjectId,
      });
    const id = created.body.data.id as string;
    // Assigning without an assignee is refused.
    const noAssignee = await request(app)
      .patch(`/v1/admin/supervision-assignments/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'assigned' });
    expect(noAssignee.status).toBe(400);
    // Assigning to a non-admin is refused (a Dispatcher is not a Platform Admin).
    const dispatcher = await loginAs(org, 'Dispatcher');
    const wrongRole = await request(app)
      .patch(`/v1/admin/supervision-assignments/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'assigned', assigned_to: dispatcher.userId });
    expect(wrongRole.status).toBe(400);
    // The admin user itself is a Platform Admin; find its id via the token user.
    const { queryOne } = await import('../src/db');
    const admin = await queryOne<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [
      adminOrg.email,
    ]);
    const assigned = await request(app)
      .patch(`/v1/admin/supervision-assignments/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'assigned', assigned_to: admin!.id });
    expect(assigned.status).toBe(200);
    expect(assigned.body.data.status).toBe('assigned');
    expect(assigned.body.data.assigned_to).toBe(admin!.id);
    const resolved = await request(app)
      .patch(`/v1/admin/supervision-assignments/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'resolved' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.resolved_at).toBeTruthy();
    const reopen = await request(app)
      .patch(`/v1/admin/supervision-assignments/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'assigned', assigned_to: admin!.id });
    expect(reopen.status).toBe(409);
  });

  it('evaluates SLA events from the clock: open, breached, and met', async () => {
    const subjectId = randomUUID();
    const now = new Date();
    const fresh = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/sla-events/evaluate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'support_ticket',
        subject_id: subjectId,
        subject_created_at: now.toISOString(),
      });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data).toHaveLength(2);
    expect(fresh.body.data.map((e: { status: string }) => e.status)).toEqual(['open', 'open']);
    // Created 30 hours ago: Starter response target is 24h (breached),
    // resolution target is 72h (still open).
    const old = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/sla-events/evaluate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'support_ticket',
        subject_id: subjectId,
        subject_created_at: new Date(now.getTime() - 30 * 60 * 60 * 1000).toISOString(),
      });
    const response = old.body.data.find((e: { kind: string }) => e.kind === 'response');
    const resolution = old.body.data.find((e: { kind: string }) => e.kind === 'resolution');
    expect(response.status).toBe('breached');
    expect(response.breached_at).toBeTruthy();
    expect(resolution.status).toBe('open');
    // Responded 2 hours after creation: inside the 24h target, so met.
    const met = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/sla-events/evaluate`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'support_ticket',
        subject_id: subjectId,
        subject_created_at: new Date(now.getTime() - 30 * 60 * 60 * 1000).toISOString(),
        responded_at: new Date(now.getTime() - 28 * 60 * 60 * 1000).toISOString(),
      });
    const metResponse = met.body.data.find((e: { kind: string }) => e.kind === 'response');
    expect(metResponse.status).toBe('met');
    expect(metResponse.breached_at).toBeNull();
  });

  it('shows support history and keeps tenants apart', async () => {
    const ticket = await request(app)
      .post('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject: 'Need help with onboarding', body: 'Where do I connect Gmail?' });
    expect(ticket.status).toBe(201);
    const history = await request(app)
      .get('/v1/service/support-history')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.status).toBe(200);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].messages).toBe(1);
    const other = await registerOrg('svc-other');
    const otherHistory = await request(app)
      .get('/v1/service/support-history')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(otherHistory.body.data).toHaveLength(0);
    const otherAssignments = await request(app)
      .get('/v1/service/assignments')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(otherAssignments.body.data).toHaveLength(0);
  });

  it('reports the supervision queue overview to a Platform Admin', async () => {
    const subjectId = randomUUID();
    await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/supervision-assignments`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        subject_type: 'exception',
        subject_id: subjectId,
      });
    const overview = await request(app)
      .get('/v1/admin/supervision-queue')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(overview.status).toBe(200);
    expect(overview.body.data.open_by_queue.shared).toBeGreaterThanOrEqual(1);
    expect(overview.body.data.open_by_status.pending).toBeGreaterThanOrEqual(1);
    const tenantOrg = await registerOrg('svc-tenant2');
    const tenant = await request(app)
      .get('/v1/admin/supervision-queue')
      .set('Authorization', `Bearer ${tenantOrg.access_token}`);
    expect(tenant.status).toBe(403);
  });
});
