import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';

/** Create a user with the given role and return a token for them. */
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
  expect(login.status).toBe(200);
  return login.body.tokens.access_token as string;
}

/**
 * Permission matrix (v0.9.8): the role × route grants for the Phase 8
 * surfaces, verified against the live API. Expected grants come from
 * the seed migrations (041–044) and the Phase 8 run record:
 * onboarding:view all four tenant roles, onboarding:manage Owner
 * only; service:view Owner + Clerk, service:manage Platform Admin
 * only; billing:view Owner + Clerk, billing:manage Owner only;
 * usage:view Owner + Clerk, usage:manage Owner + Platform Admin.
 * A denied role must get 403 — never a 404 or a 200 with empty data.
 */
describe('permission matrix', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('enforces the Phase 8 permission grants across roles', async () => {
    const org = await registerOrg('perms-matrix');
    const owner = org.access_token;
    const dispatcher = await loginAs(org, 'Dispatcher');
    const clerk = await loginAs(org, 'Office/AR Clerk');
    const safety = await loginAs(org, 'Safety');

    // onboarding:view — all four tenant roles.
    for (const [name, token] of [
      ['owner', owner],
      ['dispatcher', dispatcher],
      ['clerk', clerk],
      ['safety', safety],
    ] as const) {
      const res = await request(app)
        .get('/v1/onboarding/checklist')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status, `onboarding:view for ${name}`).toBe(200);
    }

    // onboarding:manage — Owner only.
    const inviteBody = { email: uniqueEmail('invite'), role: 'Dispatcher' };
    const inviteOwner = await request(app)
      .post('/v1/onboarding/invitations')
      .set('Authorization', `Bearer ${owner}`)
      .send(inviteBody);
    expect(inviteOwner.status).toBe(201);
    for (const [name, token] of [
      ['dispatcher', dispatcher],
      ['clerk', clerk],
      ['safety', safety],
    ] as const) {
      const res = await request(app)
        .post('/v1/onboarding/invitations')
        .set('Authorization', `Bearer ${token}`)
        .send({ email: uniqueEmail('invite'), role: 'Dispatcher' });
      expect(res.status, `onboarding:manage for ${name}`).toBe(403);
    }

    // billing:view — Owner + Clerk.
    for (const [name, token, expected] of [
      ['owner', owner, 200],
      ['clerk', clerk, 200],
      ['dispatcher', dispatcher, 403],
      ['safety', safety, 403],
    ] as const) {
      const res = await request(app)
        .get('/v1/billing/subscription')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status, `billing:view for ${name}`).toBe(expected);
    }

    // usage:view — Owner + Clerk (period params are required).
    for (const [name, token, expected] of [
      ['owner', owner, 200],
      ['clerk', clerk, 200],
      ['dispatcher', dispatcher, 403],
      ['safety', safety, 403],
    ] as const) {
      const res = await request(app)
        .get('/v1/usage/summary?period_start=2026-12-01&period_end=2026-12-31')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status, `usage:view for ${name}`).toBe(expected);
    }

    // service:view — Owner + Clerk.
    for (const [name, token, expected] of [
      ['owner', owner, 200],
      ['clerk', clerk, 200],
      ['dispatcher', dispatcher, 403],
      ['safety', safety, 403],
    ] as const) {
      const res = await request(app)
        .get('/v1/service/config')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status, `service:view for ${name}`).toBe(expected);
    }

    // fleets:manage — Owner only (matrix doc v0.3.1).
    const fleetOwner = await request(app)
      .post('/v1/fleets')
      .set('Authorization', `Bearer ${owner}`)
      .send({ name: 'Matrix Fleet' });
    expect(fleetOwner.status).toBe(201);
    for (const [name, token] of [
      ['dispatcher', dispatcher],
      ['clerk', clerk],
      ['safety', safety],
    ] as const) {
      const res = await request(app)
        .post('/v1/fleets')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Matrix Fleet 2' });
      expect(res.status, `fleets:manage for ${name}`).toBe(403);
    }

    // invoices:view — Owner + Clerk + Dispatcher (view only, migration 025),
    // never Safety.
    for (const [name, token, expected] of [
      ['owner', owner, 200],
      ['clerk', clerk, 200],
      ['dispatcher', dispatcher, 200],
      ['safety', safety, 403],
    ] as const) {
      const res = await request(app)
        .get('/v1/invoices')
        .set('Authorization', `Bearer ${token}`);
      expect(res.status, `invoices:view for ${name}`).toBe(expected);
    }

    // Admin console — Platform Admin only; the Owner gets 403.
    const adminDenied = await request(app)
      .get('/v1/admin/tenants')
      .set('Authorization', `Bearer ${owner}`);
    expect(adminDenied.status).toBe(403);
  });

  it('a Safety user cannot see financial surfaces at all', async () => {
    const org = await registerOrg('perms-safety');
    const safety = await loginAs(org, 'Safety');
    for (const path of [
      '/v1/billing/subscription',
      '/v1/billing/invoices',
      '/v1/usage/summary?period_start=2026-12-01&period_end=2026-12-31',
      '/v1/invoices',
    ]) {
      const res = await request(app)
        .get(path)
        .set('Authorization', `Bearer ${safety}`);
      expect(res.status, `Safety GET ${path}`).toBe(403);
    }
  });
});
