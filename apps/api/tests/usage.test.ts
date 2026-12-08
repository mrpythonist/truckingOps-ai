/**
 * Usage and cost management tests (v0.9.3).
 *
 * Metering into usage_records, costing from measured rates only (a
 * NULL rate means unpriced — never an invented cost), usage limits,
 * cost alerts, and the platform-internal gross margin.
 */
import { randomUUID } from 'node:crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';
import { recordUsageForExecution } from '../src/services/usageService';

/** Promote an org owner to Platform Admin (MFA first, then login with a code). */
async function makePlatformAdmin(org: TestOrg): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(setup.status).toBe(200);
  // One retry: a TOTP code generated near a window boundary can be rejected
  // (same window-flip flake as the login retry below).
  let enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ code: authenticator.generate(setup.body.secret as string) });
  if (enable.status !== 200) {
    enable = await request(app)
      .post('/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ code: authenticator.generate(setup.body.secret as string) });
  }
  expect(enable.status).toBe(200);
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

async function setRate(adminToken: string, metric: string, cents: number | null): Promise<void> {
  const res = await request(app)
    .post('/v1/admin/cost-rates')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ metric, unit_cost_cents: cents });
  expect(res.status).toBe(200);
}

async function record(org: TestOrg, metric: string, quantity: number): Promise<number> {
  const res = await request(app)
    .post('/v1/usage/records')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ metric, quantity });
  expect(res.status).toBe(201);
  return res.status;
}

async function summary(org: TestOrg, start: string, end: string): Promise<Record<string, unknown>> {
  const res = await request(app)
    .get(`/v1/usage/summary?period_start=${start}&period_end=${end}`)
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(res.status).toBe(200);
  return res.body.data as Record<string, unknown>;
}

const DEC_START = '2026-12-01';
const DEC_END = '2026-12-31';

describe('usage and cost management', () => {
  let org: TestOrg;
  let adminToken: string;

  beforeEach(async () => {
    org = await registerOrg('usage');
    const adminOrg = await registerOrg('usage-admin');
    adminToken = await makePlatformAdmin(adminOrg);
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('reports usage honestly when no rate is measured yet', async () => {
    await setRate(adminToken, 'agent_execution', null);
    await record(org, 'agent_execution', 3);
    const data = await summary(org, DEC_START, DEC_END);
    expect(data.cost_known).toBe(false);
    expect(data.total_cost_cents).toBeNull();
    expect(data.unpriced_metrics).toContain('agent_execution');
    const metric = (data.metrics as Array<Record<string, unknown>>).find(
      (m) => m.metric === 'agent_execution',
    );
    expect(metric?.quantity).toBe(3);
    expect(metric?.unit_cost_cents).toBeNull();
    expect(metric?.cost_cents).toBeNull();
  });

  it('costs usage once a measured rate is set', async () => {
    await setRate(adminToken, 'agent_execution', 50);
    await record(org, 'agent_execution', 3);
    const data = await summary(org, DEC_START, DEC_END);
    expect(data.cost_known).toBe(true);
    expect(data.total_cost_cents).toBe(150);
    const metric = (data.metrics as Array<Record<string, unknown>>).find(
      (m) => m.metric === 'agent_execution',
    );
    expect(metric?.cost_cents).toBe(150);
  });

  it('refuses unknown metrics and non-positive quantities', async () => {
    const badMetric = await request(app)
      .post('/v1/usage/records')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ metric: 'teleportation', quantity: 1 });
    expect(badMetric.status).toBe(400);
    const badQty = await request(app)
      .post('/v1/usage/records')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ metric: 'agent_execution', quantity: 0 });
    expect(badQty.status).toBe(400);
  });

  it('flags limits as approached and then exceeded', async () => {
    const limit = await request(app)
      .post(`/v1/admin/organizations/${org.organization_id}/usage-limits`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ metric: 'agent_execution', limit_quantity: 5, alert_at_percent: 80 });
    expect(limit.status).toBe(201);
    await record(org, 'agent_execution', 4);
    let data = await summary(org, DEC_START, DEC_END);
    let metric = (data.metrics as Array<Record<string, unknown>>).find(
      (m) => m.metric === 'agent_execution',
    );
    expect(metric?.approaching_limit).toBe(true);
    expect(metric?.limit_exceeded).toBe(false);
    await record(org, 'agent_execution', 1);
    data = await summary(org, DEC_START, DEC_END);
    metric = (data.metrics as Array<Record<string, unknown>>).find(
      (m) => m.metric === 'agent_execution',
    );
    expect(metric?.limit_exceeded).toBe(true);
    expect(metric?.approaching_limit).toBe(false);
  });

  it('triggers and acknowledges cost alerts', async () => {
    await setRate(adminToken, 'agent_execution', 50);
    const created = await request(app)
      .post('/v1/usage/cost-alerts')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ metric: 'agent_execution', threshold_cents: 100 });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('active');
    await record(org, 'agent_execution', 1);
    let list = await request(app)
      .get('/v1/usage/cost-alerts')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data[0].status).toBe('active');
    await record(org, 'agent_execution', 1);
    list = await request(app)
      .get('/v1/usage/cost-alerts')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(list.body.data[0].status).toBe('triggered');
    expect(list.body.data[0].usage_cents).toBe(100);
    const ack = await request(app)
      .post(`/v1/usage/cost-alerts/${created.body.data.id}/acknowledge`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(ack.status).toBe(200);
    expect(ack.body.data.status).toBe('acknowledged');
  });

  it('keeps gross margin platform-internal', async () => {
    await setRate(adminToken, 'agent_execution', 50);
    const tenant = await request(app)
      .get(
        `/v1/usage/margin?period_start=${DEC_START}&period_end=${DEC_END}&organization_id=${org.organization_id}`,
      )
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(tenant.status).toBe(403);
    const admin = await request(app)
      .get(
        `/v1/usage/margin?period_start=${DEC_START}&period_end=${DEC_END}&organization_id=${org.organization_id}`,
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admin.status).toBe(200);
    expect(admin.body.data.revenue_cents).toBe(0);
    expect(admin.body.data.cost_cents).toBe(0);
    expect(admin.body.data.margin_cents).toBe(0);
    expect(admin.body.data.margin_known).toBe(true);
    expect(admin.body.data.margin_percent).toBeNull();
  });

  it('computes margin from paid invoices minus measured costs', async () => {
    await setRate(adminToken, 'agent_execution', 50);
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const invoice = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: DEC_START, period_end: DEC_END });
    expect(invoice.status).toBe(201);
    const paid = await request(app)
      .post(`/v1/billing/invoices/${invoice.body.data.id}/record-payment`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ succeed: true });
    expect(paid.status).toBe(200);
    await record(org, 'agent_execution', 2);
    const admin = await request(app)
      .get(
        `/v1/usage/margin?period_start=${DEC_START}&period_end=${DEC_END}&organization_id=${org.organization_id}`,
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admin.status).toBe(200);
    expect(admin.body.data.revenue_cents).toBe(19900);
    expect(admin.body.data.cost_cents).toBe(100);
    expect(admin.body.data.margin_cents).toBe(19800);
    expect(admin.body.data.margin_percent).toBe(99.5);
    expect(admin.body.data.margin_known).toBe(true);
  });

  it('reports margin unknown while any used metric is unpriced', async () => {
    await setRate(adminToken, 'agent_execution', null);
    await setRate(adminToken, 'document_processed', 25);
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const invoice = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: DEC_START, period_end: DEC_END });
    await request(app)
      .post(`/v1/billing/invoices/${invoice.body.data.id}/record-payment`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ succeed: true });
    await record(org, 'agent_execution', 1);
    await record(org, 'document_processed', 4);
    const admin = await request(app)
      .get(
        `/v1/usage/margin?period_start=${DEC_START}&period_end=${DEC_END}&organization_id=${org.organization_id}`,
      )
      .set('Authorization', `Bearer ${adminToken}`);
    expect(admin.body.data.margin_known).toBe(false);
    expect(admin.body.data.margin_cents).toBeNull();
    expect(admin.body.data.unpriced_metrics).toContain('agent_execution');
    expect(admin.body.data.revenue_cents).toBe(19900);
  });

  it('meters one usage row per agent execution, deduped', async () => {
    await setRate(adminToken, 'agent_execution', 50);
    const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = 'load_intake'`);
    const execution = await queryOne<{ id: string }>(
      `INSERT INTO agent_executions (organization_id, agent_id, thread_id, status)
       VALUES ($1, $2, $3, 'completed') RETURNING id`,
      [org.organization_id, agent!.id, `usage-test-${randomUUID()}`],
    );
    const first = await recordUsageForExecution(org.organization_id, execution!.id);
    expect(first).toBeTruthy();
    expect(first!.metric).toBe('agent_execution');
    expect(first!.unit_cost_cents).toBe(50);
    const second = await recordUsageForExecution(org.organization_id, execution!.id);
    expect(second).toBeNull();
    const rows = await query<{ id: string }>(
      `SELECT id FROM usage_records WHERE agent_execution_id = $1`,
      [execution!.id],
    );
    expect(rows).toHaveLength(1);
  });

  it('keeps usage apart by tenant and by role', async () => {
    await record(org, 'agent_execution', 2);
    const other = await registerOrg('usage-other');
    const data = await summary(other, DEC_START, DEC_END);
    const metric = (data.metrics as Array<Record<string, unknown>>).find(
      (m) => m.metric === 'agent_execution',
    );
    expect(metric?.quantity).toBe(0);
    const email = uniqueEmail('dispatcher');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email,
        password: 'correct-horse-battery-staple-1',
        first_name: 'Dispatcher',
        last_name: 'User',
        role: 'Dispatcher',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email, password: 'correct-horse-battery-staple-1' });
    const denied = await request(app)
      .post('/v1/usage/records')
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`)
      .send({ metric: 'agent_execution', quantity: 1 });
    expect(denied.status).toBe(403);
  });
});
