import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query } from '../src/db';

/** Promote an org owner to Platform Admin (MFA first, then login with a code). */
async function makePlatformAdmin(org: TestOrg): Promise<string> {
  const setup = await request(app)
    .post('/v1/auth/mfa/setup')
    .set('Authorization', `Bearer ${org.access_token}`);
  expect(setup.status).toBe(200);
  const secret = setup.body.secret as string;
  const enable = await request(app)
    .post('/v1/auth/mfa/enable')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ code: authenticator.generate(secret) });
  expect(enable.status).toBe(200);
  await query(
    `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Platform Admin' AND organization_id IS NULL) WHERE id = $1`,
    [org.user_id],
  );
  const login = await request(app)
    .post('/v1/auth/login')
    .send({ email: org.email, password: org.password, totp_code: authenticator.generate(secret) });
  if (login.status === 200) return login.body.tokens.access_token as string;
  // TOTP window flip: retry once with a fresh code.
  const retry = await request(app)
    .post('/v1/auth/login')
    .send({ email: org.email, password: org.password, totp_code: authenticator.generate(secret) });
  expect(retry.status).toBe(200);
  return retry.body.tokens.access_token as string;
}

function uniqueKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

describe('advanced TMS ecosystem (Phase 11, v1.2.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('seeds the nine adapters with honest statuses', async () => {
    const org = await registerOrg('tms-seed');
    const admin = await makePlatformAdmin(org);
    const res = await request(app)
      .get('/v1/admin/integrations/adapters')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    const adapters = res.body.data as Array<{ key: string; status: string }>;
    const byKey = new Map(adapters.map((a) => [a.key, a.status]));
    expect(byKey.get('gmail')).toBe('active');
    expect(byKey.get('outlook')).toBe('active');
    expect(byKey.get('webhook')).toBe('active');
    expect(byKey.get('quickbooks')).toBe('beta');
    expect(byKey.get('samsara')).toBe('beta');
    expect(byKey.get('motive')).toBe('beta');
    expect(byKey.get('mcleod')).toBe('planned');
    expect(byKey.get('dat')).toBe('planned');
    expect(byKey.get('truckstop')).toBe('planned');
  });

  it('a tenant cannot touch the admin registry (403); unauthenticated is 401', async () => {
    const org = await registerOrg('tms-403');
    const denied = await request(app)
      .post('/v1/admin/integrations/adapters')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ key: 'x', provider: 'X', category: 'other', capability: 'x' });
    expect(denied.status).toBe(403);
    const anon = await request(app).get('/v1/admin/integrations/adapters');
    expect(anon.status).toBe(401);
  });

  it('an admin can add and update an adapter; duplicates and bad categories are rejected', async () => {
    const org = await registerOrg('tms-admin');
    const admin = await makePlatformAdmin(org);
    const key = uniqueKey('custom-tms');
    const created = await request(app)
      .post('/v1/admin/integrations/adapters')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        key,
        provider: 'Custom TMS',
        category: 'tms',
        capability: 'Test adapter.',
        status: 'beta',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('beta');

    const dup = await request(app)
      .post('/v1/admin/integrations/adapters')
      .set('Authorization', `Bearer ${admin}`)
      .send({ key, provider: 'Again', category: 'tms', capability: 'x' });
    expect(dup.status).toBe(409);

    const bad = await request(app)
      .post('/v1/admin/integrations/adapters')
      .set('Authorization', `Bearer ${admin}`)
      .send({ key: uniqueKey('bad-cat'), provider: 'X', category: 'nope', capability: 'x' });
    expect(bad.status).toBe(400);

    const updated = await request(app)
      .patch(`/v1/admin/integrations/adapters/${key}`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'active', notes: 'Promoted after sandbox verification.' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.status).toBe('active');

    const unknown = await request(app)
      .patch('/v1/admin/integrations/adapters/no-such-adapter')
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'active' });
    expect(unknown.status).toBe(404);
  });

  it('a tenant lists adapters with connection state (fresh org: all disconnected)', async () => {
    const org = await registerOrg('tms-list');
    const res = await request(app)
      .get('/v1/integrations/adapters')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const adapters = res.body.data as Array<{ key: string; connected_status: string | null }>;
    expect(adapters.length).toBeGreaterThanOrEqual(9);
    for (const a of adapters) expect(a.connected_status).toBeNull();
  });

  it('records sync runs; planned adapters cannot sync; bad counts are rejected', async () => {
    const org = await registerOrg('tms-sync');
    const token = org.access_token;

    const run = await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'gmail', status: 'success', records_synced: 42, records_failed: 0 });
    expect(run.status).toBe(201);
    expect(run.body.data.records_synced).toBe(42);

    const failed = await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'samsara', status: 'failed', records_synced: 3, records_failed: 2, error: 'Token expired' });
    expect(failed.status).toBe(201);

    const planned = await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'mcleod', status: 'success', records_synced: 1 });
    expect(planned.status).toBe(409);

    const unknown = await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'no-such', status: 'success' });
    expect(unknown.status).toBe(404);

    const negative = await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'gmail', status: 'success', records_synced: -1 });
    expect(negative.status).toBe(400);

    const listed = await request(app)
      .get('/v1/integrations/sync-runs?adapter_key=gmail')
      .set('Authorization', `Bearer ${token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data).toHaveLength(1);
    expect(listed.body.data[0].records_synced).toBe(42);
  });

  it('health is computed from real runs: unknown until a run exists, degraded after a failure', async () => {
    const org = await registerOrg('tms-health');
    const token = org.access_token;

    const fresh = await request(app)
      .get('/v1/integrations/health')
      .set('Authorization', `Bearer ${token}`);
    expect(fresh.status).toBe(200);
    const freshHealth = fresh.body.data as Array<{
      adapter_key: string;
      health: string;
      success_rate_30d: number | null;
    }>;
    const gmailFresh = freshHealth.find((h) => h.adapter_key === 'gmail')!;
    expect(gmailFresh.health).toBe('unknown');
    expect(gmailFresh.success_rate_30d).toBeNull();
    const mcleodFresh = freshHealth.find((h) => h.adapter_key === 'mcleod')!;
    expect(mcleodFresh.health).toBe('not_applicable');

    await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'gmail', status: 'success', records_synced: 10 });
    await request(app)
      .post('/v1/integrations/sync-runs')
      .set('Authorization', `Bearer ${token}`)
      .send({ adapter_key: 'gmail', status: 'failed', records_synced: 0, error: 'Timeout' });

    const after = await request(app)
      .get('/v1/integrations/health')
      .set('Authorization', `Bearer ${token}`);
    const gmailAfter = (after.body.data as Array<{
      adapter_key: string;
      health: string;
      runs_30d: number;
      success_rate_30d: number | null;
      records_synced_30d: number;
    }>).find((h) => h.adapter_key === 'gmail')!;
    expect(gmailAfter.health).toBe('degraded');
    expect(gmailAfter.runs_30d).toBe(2);
    expect(gmailAfter.success_rate_30d).toBeCloseTo(0.5);
    expect(gmailAfter.records_synced_30d).toBe(10);
  });

  it('onboarding returns the standard steps; completing one records it', async () => {
    const org = await registerOrg('tms-onboard');
    const token = org.access_token;

    const initial = await request(app)
      .get('/v1/integrations/onboarding/gmail')
      .set('Authorization', `Bearer ${token}`);
    expect(initial.status).toBe(200);
    expect(initial.body.data.total_count).toBe(4);
    expect(initial.body.data.completed_count).toBe(0);
    expect(initial.body.data.steps.every((s: { status: string }) => s.status === 'pending')).toBe(true);

    const done = await request(app)
      .post('/v1/integrations/onboarding/gmail/steps/connect_oauth')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'done' });
    expect(done.status).toBe(200);
    expect(done.body.data.completed_count).toBe(1);
    const step = done.body.data.steps.find((s: { key: string }) => s.key === 'connect_oauth');
    expect(step.status).toBe('done');
    expect(step.completed_at).not.toBeNull();

    const unknownStep = await request(app)
      .post('/v1/integrations/onboarding/gmail/steps/no_such_step')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'done' });
    expect(unknownStep.status).toBe(404);

    const unknownAdapter = await request(app)
      .get('/v1/integrations/onboarding/no-such-adapter')
      .set('Authorization', `Bearer ${token}`);
    expect(unknownAdapter.status).toBe(404);

    // Planned adapters still have a (gated) onboarding process.
    const mcleod = await request(app)
      .get('/v1/integrations/onboarding/mcleod')
      .set('Authorization', `Bearer ${token}`);
    expect(mcleod.status).toBe(200);
    expect(mcleod.body.data.steps[0].key).toBe('partnership_agreement');
  });
});
