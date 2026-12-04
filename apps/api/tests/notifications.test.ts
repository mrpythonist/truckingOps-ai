import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { queryOne } from '../src/db';

async function insertNotification(
  orgId: string,
  userId: string | null,
  type: string,
  title: string,
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO notifications (organization_id, user_id, type, title) VALUES ($1, $2, $3, $4) RETURNING id`,
    [orgId, userId, type, title],
  );
  return row!.id;
}

describe('activity and notifications', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('the activity feed shows real rows only, tenant-scoped, filterable by kind', async () => {
    const org = await registerOrg('act-feed');
    const empty = await request(app)
      .get('/v1/activity')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(empty.status).toBe(200);
    // Registration and login already wrote audit rows; the feed is not empty,
    // but every row must belong to this organization.
    expect(empty.body.data.length).toBeGreaterThan(0);
    expect(empty.body.data.every((r: { kind: string }) => typeof r.kind === 'string')).toBe(true);
    const other = await registerOrg('act-other');
    const cross = await request(app)
      .get('/v1/activity')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(200);
    const crossIds = new Set(cross.body.data.map((r: { id: string }) => r.id));
    const mineIds = new Set(empty.body.data.map((r: { id: string }) => r.id));
    for (const id of crossIds) expect(mineIds.has(id)).toBe(false);
    const audits = await request(app)
      .get('/v1/activity?kind=audit')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(audits.status).toBe(200);
    expect(audits.body.data.every((r: { kind: string }) => r.kind === 'audit')).toBe(true);
  });

  it('a Dispatcher can view the activity feed (activity:view is a tenant role permission)', async () => {
    const org = await registerOrg('act-dispatcher');
    const created = await request(app)
      .post('/v1/users')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        email: `dispatcher-${Date.now()}@example.test`,
        password: 'correct-horse-battery-staple-1',
        first_name: 'Dispatch',
        last_name: 'User',
        role: 'Dispatcher',
      });
    expect(created.status).toBe(201);
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: created.body.user.email, password: 'correct-horse-battery-staple-1' });
    const res = await request(app)
      .get('/v1/activity')
      .set('Authorization', `Bearer ${login.body.tokens.access_token}`);
    expect(res.status).toBe(200);
  });

  it('notifications list shows addressed and org-wide rows; marking read works and is idempotent', async () => {
    const org: TestOrg = await registerOrg('notif-list');
    const mine = await insertNotification(
      org.organization_id,
      org.user_id,
      'approval_escalated',
      'Mine',
    );
    const orgWide = await insertNotification(
      org.organization_id,
      null,
      'exception_created',
      'Org-wide',
    );
    const other = await registerOrg('notif-other');
    await insertNotification(
      other.organization_id,
      other.user_id,
      'approval_escalated',
      'Not mine',
    );
    const res = await request(app)
      .get('/v1/notifications')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const ids = res.body.data.map((n: { id: string }) => n.id);
    expect(ids).toContain(mine);
    expect(ids).toContain(orgWide);
    expect(ids).toHaveLength(2);
    const read = await request(app)
      .post(`/v1/notifications/${mine}/read`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(read.status).toBe(200);
    expect(read.body.data.read).toBe(true);
    const again = await request(app)
      .post(`/v1/notifications/${mine}/read`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.status).toBe(200);
    expect(again.body.data.already_read).toBe(true);
    const unread = await request(app)
      .get('/v1/notifications?unread=true')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unread.body.data.map((n: { id: string }) => n.id)).toEqual([orgWide]);
    const cross = await request(app)
      .post(`/v1/notifications/${mine}/read`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(404);
  });

  it('notification preferences default to on and patch upserts per user', async () => {
    const org = await registerOrg('notif-prefs');
    const defaults = await request(app)
      .get('/v1/notification-preferences')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(defaults.status).toBe(200);
    expect(defaults.body.data).toEqual({ email_enabled: true, in_app_enabled: true, types: {} });
    const patched = await request(app)
      .patch('/v1/notification-preferences')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ email_enabled: false, types: { approval_escalated: { email: false } } });
    expect(patched.status).toBe(200);
    expect(patched.body.data.email_enabled).toBe(false);
    expect(patched.body.data.in_app_enabled).toBe(true);
    expect(patched.body.data.types).toEqual({ approval_escalated: { email: false } });
    const again = await request(app)
      .get('/v1/notification-preferences')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(again.body.data.email_enabled).toBe(false);
    const empty = await request(app)
      .patch('/v1/notification-preferences')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(empty.status).toBe(400);
  });
});
