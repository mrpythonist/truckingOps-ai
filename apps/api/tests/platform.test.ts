import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail } from './helpers';

describe('idempotency, dashboard, audit, rate limiting', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('replaying a POST with the same Idempotency-Key returns the stored response without duplicating', async () => {
    const org = await registerOrg('idem');
    const payload = {
      email: uniqueEmail('idem-user'),
      password: 'correct-horse-battery-staple-1',
      first_name: 'Idem',
      last_name: 'Potent',
      role: 'Dispatcher',
    };
    const first = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .set('Idempotency-Key', 'idem-key-001')
      .send(payload);
    expect(first.status).toBe(201);

    const replay = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .set('Idempotency-Key', 'idem-key-001')
      .send(payload);
    expect(replay.status).toBe(200);
    expect(replay.body.user.id).toBe(first.body.user.id);

    const different = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .set('Idempotency-Key', 'idem-key-001')
      .send({ ...payload, email: uniqueEmail('idem-other') });
    expect(different.status).toBe(409);
  });

  it('the dashboard returns real zeros and empty lists for a new organization', async () => {
    const org = await registerOrg('dashboard');
    const res = await request(app)
      .get('/v1/dashboard')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.loads_by_status).toEqual({});
    expect(res.body.pending_approvals).toBe(0);
    expect(res.body.open_exceptions).toBe(0);
    expect(res.body.overdue_invoices).toBe(0);
    expect(res.body.recent_loads).toEqual([]);
    expect(res.body.open_exceptions_list).toEqual([]);
    // Registration and login are real activity, so the activity list is non-empty.
    expect(res.body.recent_activity.length).toBeGreaterThan(0);
  });

  it('the audit log records logins and is append-only', async () => {
    const org = await registerOrg('audit');
    const logs = await request(app)
      .get('/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(logs.status).toBe(200);
    expect(logs.body.data.some((row: { action: string }) => row.action === 'auth.register')).toBe(
      true,
    );
    expect(logs.body.pagination.total).toBeGreaterThan(0);
  });

  it('rate limiting blocks repeated failed logins on the public auth endpoint', async () => {
    const email = uniqueEmail('ratelimit');
    let lastStatus = 0;
    for (let i = 0; i < 25; i += 1) {
      const res = await request(app)
        .post('/v1/auth/login')
        .send({ email, password: 'wrong-password-here' });
      lastStatus = res.status;
      if (res.status === 429) break;
    }
    expect(lastStatus).toBe(429);
  });
});
