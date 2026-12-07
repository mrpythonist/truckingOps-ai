/**
 * Subscription and billing tests (v0.9.2).
 *
 * Hypothesis pricing plans, mock-Stripe subscriptions, billing
 * invoices with honest overage handling (unpriced overage is
 * reported, never charged at an invented rate), payment failure
 * dunning, cancellation, and billing history.
 */
import { randomUUID } from 'node:crypto';
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query } from '../src/db';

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

async function seedLoads(orgId: string, count: number, createdAt: string): Promise<void> {
  for (let i = 0; i < count; i++) {
    await query(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key, created_at)
       VALUES ($1, $2, 'delivered', $3, $4)`,
      [orgId, `LD-${randomUUID().slice(0, 8)}`, `load-${randomUUID()}`, createdAt],
    );
  }
}

const PERIOD_START = '2026-11-01';
const PERIOD_END = '2026-11-30';
const LOAD_DAY = '2026-11-15T12:00:00Z';

describe('subscription and billing', () => {
  let org: TestOrg;
  let adminToken: string;

  beforeEach(async () => {
    org = await registerOrg('bill');
    const adminOrg = await registerOrg('bill-admin');
    adminToken = await makePlatformAdmin(adminOrg);
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('lists the four hypothesis pricing plans', async () => {
    const res = await request(app)
      .get('/v1/billing/plans')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(4);
    const starter = res.body.data.find((p: { key: string }) => p.key === 'starter');
    expect(starter.monthly_price_cents).toBe(19900);
    expect(starter.loads_included).toBe(100);
    expect(starter.overage_cents_per_load).toBeNull();
    const enterprise = res.body.data.find((p: { key: string }) => p.key === 'enterprise');
    expect(enterprise.monthly_price_cents).toBeNull();
  });

  it('creates a trial subscription with mock provider ids', async () => {
    const res = await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('trial');
    expect(res.body.data.plan).toBe('starter');
    expect(res.body.data.monthly_price_cents).toBe(19900);
    expect(res.body.data.provider).toBe('stripe_mock');
    expect(res.body.data.provider_customer_id).toMatch(/^cus_mock_/);
    expect(res.body.data.provider_subscription_id).toMatch(/^sub_mock_/);
    expect(res.body.data.trial_ends_at).toBeTruthy();
    const again = await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'growth' });
    expect(again.status).toBe(409);
  });

  it('refuses to bill without a subscription', async () => {
    const res = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(res.status).toBe(409);
  });

  it('generates a subscription-only invoice inside the allowance', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    await seedLoads(org.organization_id, 2, LOAD_DAY);
    const res = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(res.status).toBe(201);
    expect(res.body.data.number).toBe('BILL-0001');
    expect(res.body.data.subtotal_cents).toBe(19900);
    expect(res.body.data.overage_cents).toBe(0);
    expect(res.body.data.total_cents).toBe(19900);
    expect(res.body.data.overage_unpriced).toBe(false);
    expect(res.body.data.status).toBe('issued');
    expect(res.body.data.due_date).toBe('2026-12-14');
    expect(res.body.data.lines).toHaveLength(1);
    expect(res.body.data.lines[0].kind).toBe('subscription');
    const again = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(again.status).toBe(409);
  });

  it('reports overage without charging it while no rate is set', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    await seedLoads(org.organization_id, 105, LOAD_DAY);
    const res = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(res.status).toBe(201);
    expect(res.body.data.overage_unpriced).toBe(true);
    expect(res.body.data.overage_cents).toBe(0);
    expect(res.body.data.total_cents).toBe(19900);
    const overage = res.body.data.lines.find((l: { kind: string }) => l.kind === 'overage');
    expect(overage).toBeTruthy();
    expect(Number(overage.quantity)).toBe(5);
    expect(overage.description).toMatch(/not yet set, not charged/);
  });

  it('charges overage once a Platform Admin sets the rate', async () => {
    // The rate is global: always reset it, even if an assertion fails,
    // so the other tests see the unset state.
    try {
      const rated = await request(app)
        .patch('/v1/admin/pricing-plans/starter')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ overage_cents_per_load: 200 });
      expect(rated.status).toBe(200);
      expect(rated.body.data.overage_cents_per_load).toBe(200);
      await request(app)
        .post('/v1/billing/subscription')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ plan: 'starter' });
      await seedLoads(org.organization_id, 105, LOAD_DAY);
      const res = await request(app)
        .post('/v1/billing/invoices/generate')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ period_start: PERIOD_START, period_end: PERIOD_END });
      expect(res.status).toBe(201);
      expect(res.body.data.overage_unpriced).toBe(false);
      expect(res.body.data.overage_cents).toBe(1000);
      expect(res.body.data.total_cents).toBe(20900);
    } finally {
      await request(app)
        .patch('/v1/admin/pricing-plans/starter')
        .set('Authorization', `Bearer ${adminToken}`)
        .send({ overage_cents_per_load: null });
    }
  });

  it('charges the onboarding fee once, when it has been set', async () => {
    const sub = await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'growth' });
    expect(sub.status).toBe(201);
    const fee = await request(app)
      .patch(`/v1/admin/subscriptions/${sub.body.data.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ onboarding_fee_cents: 5000 });
    expect(fee.status).toBe(200);
    const first = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(first.status).toBe(201);
    expect(first.body.data.onboarding_cents).toBe(5000);
    expect(first.body.data.total_cents).toBe(49900 + 5000);
    const second = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: '2026-12-01', period_end: '2026-12-31' });
    expect(second.status).toBe(201);
    expect(second.body.data.onboarding_cents).toBe(0);
  });

  it('records a successful payment and refuses a second one', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const invoice = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    const paid = await request(app)
      .post(`/v1/billing/invoices/${invoice.body.data.id}/record-payment`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ succeed: true });
    expect(paid.status).toBe(200);
    expect(paid.body.data.status).toBe('paid');
    expect(paid.body.data.paid_at).toBeTruthy();
    expect(paid.body.data.payments).toHaveLength(1);
    expect(paid.body.data.payments[0].provider_reference).toMatch(/^ch_mock_/);
    const again = await request(app)
      .post(`/v1/billing/invoices/${invoice.body.data.id}/record-payment`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ succeed: true });
    expect(again.status).toBe(409);
  });

  it('handles a failed payment with dunning state', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const invoice = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    const failed = await request(app)
      .post(`/v1/billing/invoices/${invoice.body.data.id}/record-payment`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ succeed: false, failure_reason: 'Card declined (mock)' });
    expect(failed.status).toBe(200);
    expect(failed.body.data.status).toBe('failed');
    expect(failed.body.data.payments[0].failure_reason).toBe('Card declined (mock)');
    const sub = await request(app)
      .get('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(sub.body.data.status).toBe('past_due');
    expect(sub.body.data.dunning_attempts).toBe(1);
    expect(sub.body.data.next_retry_at).toBeTruthy();
  });

  it('changes plan and cancels at period end or immediately', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const changed = await request(app)
      .post('/v1/billing/subscription/change-plan')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'growth' });
    expect(changed.status).toBe(200);
    expect(changed.body.data.plan).toBe('growth');
    expect(changed.body.data.status).toBe('active');
    expect(changed.body.data.monthly_price_cents).toBe(49900);
    const atEnd = await request(app)
      .post('/v1/billing/subscription/cancel')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ immediate: false });
    expect(atEnd.status).toBe(200);
    expect(atEnd.body.data.cancel_at_period_end).toBe(true);
    expect(atEnd.body.data.status).toBe('active');
    const now = await request(app)
      .post('/v1/billing/subscription/cancel')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ immediate: true });
    expect(now.status).toBe(200);
    expect(now.body.data.status).toBe('cancelled');
    expect(now.body.data.cancelled_at).toBeTruthy();
  });

  it('refuses to bill an Enterprise subscription with no price set', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'enterprise' });
    const res = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    expect(res.status).toBe(409);
  });

  it('keeps billing apart by tenant and by role', async () => {
    await request(app)
      .post('/v1/billing/subscription')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ plan: 'starter' });
    const invoice = await request(app)
      .post('/v1/billing/invoices/generate')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ period_start: PERIOD_START, period_end: PERIOD_END });
    const other = await registerOrg('bill-other');
    const foreign = await request(app)
      .get(`/v1/billing/invoices/${invoice.body.data.id}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(foreign.status).toBe(404);
    const otherList = await request(app)
      .get('/v1/billing/invoices')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(otherList.body.data).toHaveLength(0);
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
      .get('/v1/billing/plans')
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`);
    expect(denied.status).toBe(403);
  });
});
