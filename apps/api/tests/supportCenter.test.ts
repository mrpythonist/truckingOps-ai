/**
 * Customer support center tests (v0.9.4).
 *
 * Public KB + status page, tenant feedback, admin management, and
 * the optional ticket category added to support-ticket creation.
 */
import { authenticator } from 'otplib';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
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

async function createArticle(
  adminToken: string,
  title: string,
  category = 'onboarding',
): Promise<{ id: string; slug: string; title: string }> {
  // The test database persists across runs, and slugs are global, so
  // each run needs a unique title (and therefore slug).
  const uniqueTitle = `${title} ${Date.now()}-${Math.floor(Math.random() * 10000)}`;
  const res = await request(app)
    .post('/v1/admin/kb-articles')
    .set('Authorization', `Bearer ${adminToken}`)
    .send({ title: uniqueTitle, body: `How to ${title.toLowerCase()}.`, category });
  expect(res.status).toBe(201);
  return { ...(res.body.data as { id: string; slug: string }), title: uniqueTitle };
}

describe('customer support center', () => {
  let org: TestOrg;
  let adminToken: string;

  beforeEach(async () => {
    org = await registerOrg('support-center');
    const adminOrg = await registerOrg('support-center-admin');
    adminToken = await makePlatformAdmin(adminOrg);
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('keeps drafts private and publishes articles publicly', async () => {
    const article = await createArticle(adminToken, 'Connect your Gmail account');
    const before = await request(app).get('/v1/kb');
    expect(before.status).toBe(200);
    expect((before.body.data as Array<{ slug: string }>).some((a) => a.slug === article.slug)).toBe(
      false,
    );
    const bySlugDraft = await request(app).get(`/v1/kb/${article.slug}`);
    expect(bySlugDraft.status).toBe(404);
    const publish = await request(app)
      .post(`/v1/admin/kb-articles/${article.id}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'published' });
    expect(publish.status).toBe(200);
    expect(publish.body.data.status).toBe('published');
    expect(publish.body.data.published_at).toBeTruthy();
    const after = await request(app).get('/v1/kb');
    expect((after.body.data as Array<{ slug: string }>).some((a) => a.slug === article.slug)).toBe(
      true,
    );
    const bySlug = await request(app).get(`/v1/kb/${article.slug}`);
    expect(bySlug.status).toBe(200);
    expect(bySlug.body.data.title).toBe(article.title);
    const filtered = await request(app).get('/v1/kb?category=billing');
    expect(
      (filtered.body.data as Array<{ slug: string }>).some((a) => a.slug === article.slug),
    ).toBe(false);
  });

  it('refuses duplicate slugs and tenant management', async () => {
    const article = await createArticle(adminToken, 'Set up your first approval policy');
    const duplicate = await request(app)
      .post('/v1/admin/kb-articles')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: article.title, body: 'Again.', category: 'general' });
    expect(duplicate.status).toBe(409);
    const tenantCreate = await request(app)
      .post('/v1/admin/kb-articles')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ title: 'Tenant article', body: 'No.', category: 'general' });
    expect(tenantCreate.status).toBe(403);
    const updated = await request(app)
      .patch(`/v1/admin/kb-articles/${article.id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Set up approval policies' });
    expect(updated.status).toBe(200);
    expect(updated.body.data.title).toBe('Set up approval policies');
  });

  it('publishes incidents and updates on the public status page', async () => {
    const created = await request(app)
      .post('/v1/admin/incidents')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Email sync delayed',
        description: 'Gmail sync runs are delayed by about an hour.',
        severity: 'major',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('investigating');
    expect(created.body.data.resolved_at).toBeNull();
    const id = created.body.data.id as string;
    const note = await request(app)
      .post(`/v1/admin/incidents/${id}/updates`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ body: 'We found the stuck queue and are draining it.' });
    expect(note.status).toBe(201);
    expect(note.body.data.status_at_time).toBe('investigating');
    const list = await request(app).get('/v1/incidents');
    expect((list.body.data as Array<{ id: string }>).some((i) => i.id === id)).toBe(true);
    const detail = await request(app).get(`/v1/incidents/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.updates).toHaveLength(1);
    const resolved = await request(app)
      .patch(`/v1/admin/incidents/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'resolved' });
    expect(resolved.status).toBe(200);
    expect(resolved.body.data.resolved_at).toBeTruthy();
    const reopened = await request(app)
      .patch(`/v1/admin/incidents/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'monitoring' });
    expect(reopened.body.data.resolved_at).toBeNull();
  });

  it('lets a customer give feedback and an admin work it', async () => {
    const created = await request(app)
      .post('/v1/feedback')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        type: 'feature_request',
        subject: 'Export invoices as CSV',
        body: 'We need a CSV export for our accountant.',
      });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('new');
    const id = created.body.data.id as string;
    const mine = await request(app)
      .get('/v1/feedback')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect((mine.body.data as Array<{ id: string }>).some((f) => f.id === id)).toBe(true);
    const other = await registerOrg('support-center-other');
    const theirs = await request(app)
      .get('/v1/feedback')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect((theirs.body.data as Array<{ id: string }>).some((f) => f.id === id)).toBe(false);
    const all = await request(app)
      .get('/v1/admin/feedback')
      .set('Authorization', `Bearer ${adminToken}`);
    expect((all.body.data as Array<{ id: string }>).some((f) => f.id === id)).toBe(true);
    const planned = await request(app)
      .patch(`/v1/admin/feedback/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'planned', admin_note: 'Queued for the next release.' });
    expect(planned.status).toBe(200);
    expect(planned.body.data.status).toBe('planned');
    expect(planned.body.data.admin_note).toBe('Queued for the next release.');
    const badStatus = await request(app)
      .patch(`/v1/admin/feedback/${id}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ status: 'done' });
    expect(badStatus.status).toBe(400);
    const tenantSet = await request(app)
      .patch(`/v1/admin/feedback/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'shipped' });
    expect(tenantSet.status).toBe(403);
  });

  it('records an optional category on support tickets', async () => {
    const ticket = await request(app)
      .post('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        subject: 'Invoice total looks wrong',
        body: 'The December invoice does not match our plan.',
        category: 'billing',
      });
    expect(ticket.status).toBe(201);
    expect(ticket.body.data.category).toBe('billing');
    const bad = await request(app)
      .post('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject: 'Bad category', body: 'x', category: 'teleportation' });
    expect(bad.status).toBe(400);
    const uncategorized = await request(app)
      .post('/v1/support-tickets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ subject: 'No category', body: 'x' });
    expect(uncategorized.status).toBe(201);
    expect(uncategorized.body.data.category).toBeNull();
  });
});
