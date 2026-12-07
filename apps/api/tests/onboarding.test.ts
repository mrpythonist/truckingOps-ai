/**
 * Customer onboarding tests (v0.9.0).
 *
 * The nine-step readiness checklist completes only against live data
 * (organisation profile, fleet rows, integrations, agent config,
 * approval policies, sync runs); invitations are hashed tokens with a
 * 7-day expiry, accepted through the unauthenticated accept endpoint.
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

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
  let login = await request(app)
    .post('/v1/auth/login')
    .send({ email, password: 'correct-horse-battery-staple-1' });
  if (login.status === 401) {
    // Known pre-existing flake: the TOTP window flips on some test
    // logins (same flake noted in the Phase 7 run log). One retry.
    login = await request(app)
      .post('/v1/auth/login')
      .send({ email, password: 'correct-horse-battery-staple-1' });
  }
  return {
    token: login.body.tokens.access_token as string,
    userId: created.body.user.id as string,
  };
}

async function seedTruck(orgId: string): Promise<void> {
  await query(`INSERT INTO trucks (organization_id, unit_number) VALUES ($1, 'T-100')`, [orgId]);
}

async function seedConnectedIntegration(orgId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO integrations (organization_id, provider, status) VALUES ($1, 'gmail', 'connected') RETURNING id`,
    [orgId],
  );
  return row!.id;
}

async function seedAgentConfig(orgId: string): Promise<void> {
  const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = 'load_intake'`);
  await query(`INSERT INTO organization_agents (organization_id, agent_id) VALUES ($1, $2)`, [
    orgId,
    agent!.id,
  ]);
}

async function seedApprovalPolicy(orgId: string): Promise<void> {
  await query(
    `INSERT INTO approval_policies (organization_id, subject_type) VALUES ($1, 'invoice_draft')`,
    [orgId],
  );
}

async function seedCompletedSync(orgId: string): Promise<void> {
  const integrationId = await seedConnectedIntegration(orgId);
  await query(
    `INSERT INTO email_sync_runs (organization_id, integration_id, provider, status)
     VALUES ($1, $2, 'gmail', 'completed')`,
    [orgId, integrationId],
  );
}

describe('customer onboarding', () => {
  let org: TestOrg;

  beforeEach(async () => {
    org = await registerOrg('onb');
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('creates the checklist with nine steps and registration already complete', async () => {
    const res = await request(app)
      .get('/v1/onboarding/checklist')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('in_progress');
    expect(res.body.data.items).toHaveLength(9);
    const registration = res.body.data.items.find(
      (i: { step_key: string }) => i.step_key === 'registration',
    );
    expect(registration.status).toBe('complete');
    const pending = res.body.data.items.filter((i: { status: string }) => i.status === 'pending');
    expect(pending).toHaveLength(8);
  });

  it('refuses organization_setup until the profile has a legal name and MC/DOT number', async () => {
    const before = await request(app)
      .post('/v1/onboarding/checklist/steps/organization_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(before.status).toBe(409);
    const patched = await request(app)
      .patch('/v1/organizations/me')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ legal_name: 'Test Carrier LLC', mc_number: `MC-${randomUUID().slice(0, 8)}` });
    expect(patched.status).toBe(200);
    const after = await request(app)
      .post('/v1/onboarding/checklist/steps/organization_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(after.status).toBe(200);
    const item = after.body.data.items.find(
      (i: { step_key: string }) => i.step_key === 'organization_setup',
    );
    expect(item.status).toBe('complete');
  });

  it('refuses fleet_setup until a fleet row exists, then completes it', async () => {
    const before = await request(app)
      .post('/v1/onboarding/checklist/steps/fleet_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(before.status).toBe(409);
    await seedTruck(org.organization_id);
    const after = await request(app)
      .post('/v1/onboarding/checklist/steps/fleet_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(after.status).toBe(200);
  });

  it('refuses agent_configuration and approval_policy_setup until the real rows exist', async () => {
    const agentBefore = await request(app)
      .post('/v1/onboarding/checklist/steps/agent_configuration/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(agentBefore.status).toBe(409);
    const policyBefore = await request(app)
      .post('/v1/onboarding/checklist/steps/approval_policy_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(policyBefore.status).toBe(409);
    await seedAgentConfig(org.organization_id);
    await seedApprovalPolicy(org.organization_id);
    const agentAfter = await request(app)
      .post('/v1/onboarding/checklist/steps/agent_configuration/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(agentAfter.status).toBe(200);
    const policyAfter = await request(app)
      .post('/v1/onboarding/checklist/steps/approval_policy_setup/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(policyAfter.status).toBe(200);
  });

  it('refuses integration_onboarding until an integration is connected, and allows skipping it', async () => {
    const before = await request(app)
      .post('/v1/onboarding/checklist/steps/integration_onboarding/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(before.status).toBe(409);
    const skipped = await request(app)
      .post('/v1/onboarding/checklist/steps/integration_onboarding/skip')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ notes: 'No email account yet; connecting later.' });
    expect(skipped.status).toBe(200);
    const item = skipped.body.data.items.find(
      (i: { step_key: string }) => i.step_key === 'integration_onboarding',
    );
    expect(item.status).toBe('skipped');
    const again = await request(app)
      .post('/v1/onboarding/checklist/steps/integration_onboarding/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(again.status).toBe(409);
  });

  it('refuses to skip a non-skippable step', async () => {
    const res = await request(app)
      .post('/v1/onboarding/checklist/steps/fleet_setup/skip')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(res.status).toBe(400);
  });

  it('invites, lists, revokes, and accepts a user invitation', async () => {
    const email = uniqueEmail('invitee');
    const created = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email, role: 'Dispatcher' });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('pending');
    expect(created.body.data.token).toBeTruthy();
    const token = created.body.data.token as string;
    const duplicate = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email, role: 'Dispatcher' });
    expect(duplicate.status).toBe(409);
    const list = await request(app)
      .get('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].token).toBeUndefined();
    const accepted = await request(app).post('/v1/onboarding/invitations/accept').send({
      token,
      first_name: 'Invited',
      last_name: 'Dispatcher',
      password: 'correct-horse-battery-staple-1',
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.data.organizationId).toBe(org.organization_id);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email, password: 'correct-horse-battery-staple-1' });
    expect(login.status).toBe(200);
    // The accepted invitation now satisfies the user_invitations step.
    const step = await request(app)
      .post('/v1/onboarding/checklist/steps/user_invitations/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(step.status).toBe(200);
  });

  it('rejects an unknown invitation token and a revoked invitation', async () => {
    const bad = await request(app).post('/v1/onboarding/invitations/accept').send({
      token: 'not-a-real-token',
      first_name: 'No',
      last_name: 'Body',
      password: 'correct-horse-battery-staple-1',
    });
    expect(bad.status).toBe(404);
    const email = uniqueEmail('revokee');
    const created = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email, role: 'Safety' });
    expect(created.status).toBe(201);
    const revoked = await request(app)
      .post(`/v1/onboarding/invitations/${created.body.data.id}/revoke`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(revoked.status).toBe(200);
    expect(revoked.body.data.status).toBe('revoked');
    const accept = await request(app).post('/v1/onboarding/invitations/accept').send({
      token: created.body.data.token,
      first_name: 'Revoked',
      last_name: 'User',
      password: 'correct-horse-battery-staple-1',
    });
    expect(accept.status).toBe(409);
  });

  it('refuses Platform Admin invitations and invitations for existing users', async () => {
    const admin = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email: uniqueEmail('admin'), role: 'Platform Admin' });
    expect(admin.status).toBe(400);
    const existing = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email: org.email, role: 'Dispatcher' });
    expect(existing.status).toBe(409);
  });

  it('completes the whole checklist and flips the organization to complete', async () => {
    await request(app)
      .patch('/v1/organizations/me')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ legal_name: 'Test Carrier LLC', mc_number: `MC-${randomUUID().slice(0, 8)}` });
    await seedTruck(org.organization_id);
    await seedAgentConfig(org.organization_id);
    await seedApprovalPolicy(org.organization_id);
    await seedCompletedSync(org.organization_id);
    const early = await request(app)
      .post('/v1/onboarding/checklist/steps/readiness_review/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(early.status).toBe(409);
    for (const step of [
      'organization_setup',
      'fleet_setup',
      'agent_configuration',
      'approval_policy_setup',
      'initial_data_sync',
    ]) {
      const res = await request(app)
        .post(`/v1/onboarding/checklist/steps/${step}/complete`)
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({});
      expect(res.status, step).toBe(200);
    }
    for (const step of ['user_invitations', 'integration_onboarding']) {
      const res = await request(app)
        .post(`/v1/onboarding/checklist/steps/${step}/skip`)
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ notes: 'Skipped in test.' });
      expect(res.status, step).toBe(200);
    }
    const done = await request(app)
      .post('/v1/onboarding/checklist/steps/readiness_review/complete')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(done.status).toBe(200);
    expect(done.body.data.status).toBe('complete');
    const orgRow = await queryOne<{ onboarding_status: string }>(
      `SELECT onboarding_status FROM organizations WHERE id = $1`,
      [org.organization_id],
    );
    expect(orgRow?.onboarding_status).toBe('complete');
  });

  it('keeps tenants apart and keeps Dispatcher read-only', async () => {
    const other = await registerOrg('onb-other');
    const mine = await request(app)
      .get('/v1/onboarding/checklist')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(mine.status).toBe(200);
    expect(mine.body.data.organization_id).toBe(other.organization_id);
    const dispatcher = await loginAs(org, 'Dispatcher');
    const view = await request(app)
      .get('/v1/onboarding/checklist')
      .set('Authorization', `Bearer ${dispatcher.token}`);
    expect(view.status).toBe(200);
    const manage = await request(app)
      .post('/v1/onboarding/checklist/steps/fleet_setup/complete')
      .set('Authorization', `Bearer ${dispatcher.token}`)
      .send({});
    expect(manage.status).toBe(403);
  });
});
