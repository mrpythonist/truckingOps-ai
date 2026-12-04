import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query } from '../src/db';

async function makePlatformAdmin(org: TestOrg): Promise<string> {
  // MFA must be enabled BEFORE promotion: a Platform Admin without MFA
  // cannot sign in (v0.3.2 hardening). Set it up while still an Owner.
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

describe('contact requests (marketing site)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('accepts a contact request without authentication and stores it', async () => {
    const res = await request(app)
      .post('/v1/contact-requests')
      .send({
        type: 'contact',
        name: 'Carol Carrier',
        email: uniqueEmail('carol'),
        company: 'Carol Trucking LLC',
        message: 'We run 22 trucks and want to see a demo.',
      });
    expect(res.status).toBe(201);
    expect(res.body.contact_request.id).toBeTruthy();
    expect(res.body.contact_request.type).toBe('contact');
    const rows = await query<{ status: string }>(
      `SELECT status FROM contact_requests WHERE id = $1`,
      [res.body.contact_request.id],
    );
    expect(rows[0]?.status).toBe('new');
  });

  it('accepts a demo request with a fleet size', async () => {
    const res = await request(app)
      .post('/v1/contact-requests')
      .send({
        type: 'demo',
        name: 'Dan Dispatcher',
        email: uniqueEmail('dan'),
        company: 'Dan Freight',
        fleet_size: 35,
        message: 'Show us load intake end to end.',
      });
    expect(res.status).toBe(201);
    expect(res.body.contact_request.type).toBe('demo');
  });

  it('rejects an invalid request (bad email, unknown type, fleet size 0)', async () => {
    const badEmail = await request(app).post('/v1/contact-requests').send({
      type: 'contact',
      name: 'X',
      email: 'not-an-email',
    });
    expect(badEmail.status).toBe(400);
    const badType = await request(app)
      .post('/v1/contact-requests')
      .send({
        type: 'sales',
        name: 'X',
        email: uniqueEmail('x'),
      });
    expect(badType.status).toBe(400);
    const badFleet = await request(app)
      .post('/v1/contact-requests')
      .send({
        type: 'demo',
        name: 'X',
        email: uniqueEmail('x'),
        fleet_size: 0,
      });
    expect(badFleet.status).toBe(400);
  });

  it('a tenant Owner cannot list contact requests (admin only)', async () => {
    const org = await registerOrg('contact-owner');
    const res = await request(app)
      .get('/v1/admin/contact-requests')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(403);
  });

  it('a Platform Admin can list contact requests, newest first', async () => {
    const org = await registerOrg('contact-admin');
    await request(app)
      .post('/v1/contact-requests')
      .send({
        type: 'demo',
        name: 'Eve Enterprise',
        email: uniqueEmail('eve'),
        company: 'Eve Lines',
        fleet_size: 48,
      });
    const adminToken = await makePlatformAdmin(org);
    const res = await request(app)
      .get('/v1/admin/contact-requests')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(res.status).toBe(200);
    expect(res.body.pagination.total).toBeGreaterThanOrEqual(1);
    expect(res.body.data[0].type).toBe('demo');
    expect(res.body.data[0].status).toBe('new');
  });
});
