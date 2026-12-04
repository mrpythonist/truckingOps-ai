import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail } from './helpers';

describe('multi-tenancy and RBAC', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('a Dispatcher cannot create users or manage the organization', async () => {
    const org = await registerOrg('rbac-dispatcher');
    // Create a Dispatcher user in the same org.
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('dispatcher'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Dispatch',
        last_name: 'Er',
        role: 'Dispatcher',
      });
    expect(created.status).toBe(201);

    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const dispatcherToken = login.body.tokens.access_token as string;

    const tryCreate = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${dispatcherToken}`)
      .send({
        email: uniqueEmail('other'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'O',
        last_name: 'T',
        role: 'Dispatcher',
      });
    expect(tryCreate.status).toBe(403);
    expect(tryCreate.body.error.code).toBe('FORBIDDEN');

    const tryPatchOrg = await request(app)
      .patch('/v1/organizations/me')
      .set('Authorization', `Bearer ${dispatcherToken}`)
      .send({ name: 'Hijacked Name' });
    expect(tryPatchOrg.status).toBe(403);
  });

  it('a cross-tenant user read by ID fails (404, not a leak)', async () => {
    const orgA = await registerOrg('tenant-a');
    const orgB = await registerOrg('tenant-b');
    // Org B's owner tries to change the role of Org A's owner.
    const res = await request(app)
      .patch(`/v1/users/${orgA.user_id}/role`)
      .set('Authorization', `Bearer ${orgB.access_token}`)
      .send({ role: 'Dispatcher' });
    expect(res.status).toBe(404);
    // Org A's owner is unchanged.
    const me = await request(app)
      .get('/v1/auth/me')
      .set('Authorization', `Bearer ${orgA.access_token}`);
    expect(me.body.user.role).toBe('Owner');
  });

  it('a request naming another organization_id in the body is rejected', async () => {
    const orgA = await registerOrg('tenant-body-a');
    const orgB = await registerOrg('tenant-body-b');
    const res = await request(app)
      .patch('/v1/organizations/me')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ name: 'Renamed', organization_id: orgB.organization_id });
    expect(res.status).toBe(403);
  });

  it('a Safety user cannot see the audit log or manage users', async () => {
    const org = await registerOrg('rbac-safety');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('safety'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Safe',
        last_name: 'Ty',
        role: 'Safety',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const token = login.body.tokens.access_token as string;

    const auditRes = await request(app)
      .get('/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${token}`);
    expect(auditRes.status).toBe(403);

    const usersRes = await request(app).get('/v1/users').set('Authorization', `Bearer ${token}`);
    expect(usersRes.status).toBe(403);
  });

  it('an Office/AR Clerk can view the audit log but cannot manage users', async () => {
    const org = await registerOrg('rbac-clerk');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('clerk'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Clerk',
        last_name: 'Erk',
        role: 'Office/AR Clerk',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const token = login.body.tokens.access_token as string;

    const auditRes = await request(app)
      .get('/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${token}`);
    expect(auditRes.status).toBe(200);
    expect(Array.isArray(auditRes.body.data)).toBe(true);

    const usersRes = await request(app).get('/v1/users').set('Authorization', `Bearer ${token}`);
    expect(usersRes.status).toBe(403);
  });

  it('an Owner can change a role and the change is audited', async () => {
    const org = await registerOrg('rbac-rolechange');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: uniqueEmail('rolechange'),
        password: 'correct-horse-battery-staple-1',
        first_name: 'Role',
        last_name: 'Changer',
        role: 'Dispatcher',
      });
    expect(created.status).toBe(201);
    const change = await request(app)
      .patch(`/v1/users/${created.body.user.id}/role`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ role: 'Safety' });
    expect(change.status).toBe(200);

    const logs = await request(app)
      .get('/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(logs.status).toBe(200);
    expect(
      logs.body.data.some((row: { action: string }) => row.action === 'users.role_change'),
    ).toBe(true);
  });
});
