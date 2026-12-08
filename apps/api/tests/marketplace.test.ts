import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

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
  const secret = setup.body.secret as string;
  const login = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: org.password,
      totp_code: authenticator.generate(secret),
    });
  if (login.status === 200) return login.body.tokens.access_token as string;
  // TOTP window flip between the enable code and the login code: retry
  // once with a fresh code (same pattern as loginWithMfaOnce).
  const retry = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: org.password,
      totp_code: authenticator.generate(secret),
    });
  expect(retry.status).toBe(200);
  return retry.body.tokens.access_token as string;
}

/** Unique template key per run: the shared test DB persists across runs. */
function uniqueKey(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 10000)}`;
}

describe('agent marketplace (Phase 11, v1.1.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('the eight catalog agents are seeded as released v1.0.0 templates', async () => {
    const org = await registerOrg('mkt-seed');
    const admin = await makePlatformAdmin(org);
    const res = await request(app)
      .get('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`);
    expect(res.status).toBe(200);
    const templates = res.body.data as Array<{
      key: string;
      version_count: number;
      latest_released_version: string | null;
    }>;
    for (const key of [
      'load_intake',
      'document_management',
      'load_tracking',
      'broker_communication',
      'invoice_automation',
      'payment_follow_up',
      'compliance_monitoring',
      'operations_intelligence',
    ]) {
      const found = templates.find((t) => t.key === key);
      expect(found).toBeDefined();
      expect(found!.version_count).toBe(1);
      expect(found!.latest_released_version).toBe('1.0.0');
    }
  });

  it('a tenant cannot read the marketplace (403); unauthenticated is 401', async () => {
    const org = await registerOrg('mkt-403');
    const denied = await request(app)
      .get('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(denied.status).toBe(403);
    const anon = await request(app).get('/v1/admin/marketplace/templates');
    expect(anon.status).toBe(401);
  });

  it('creates a template; duplicate key is 409, unknown agent is 404, bad key is 400', async () => {
    const org = await registerOrg('mkt-create');
    const admin = await makePlatformAdmin(org);
    const created = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        agent_key: 'load_tracking',
        key: uniqueKey('load-tracking-custom'),
        name: 'Load Tracking — Custom',
        description: 'Test template.',
        default_config: { poll_interval_seconds: 300 },
      });
    expect(created.status).toBe(201);
    expect(created.body.data.agent_key).toBe('load_tracking');
    expect(created.body.data.default_config).toEqual({ poll_interval_seconds: 300 });

    const createdKey = created.body.data.key as string;
    const dup = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({ agent_key: 'load_tracking', key: createdKey, name: 'Again' });
    expect(dup.status).toBe(409);

    const unknown = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({ agent_key: 'no_such_agent', key: 'no-such', name: 'Nope' });
    expect(unknown.status).toBe(404);

    const badKey = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({ agent_key: 'load_tracking', key: 'Bad Key!', name: 'Bad' });
    expect(badKey.status).toBe(400);
  });

  it('versions move draft -> released -> deprecated; duplicates and bad labels rejected', async () => {
    const org = await registerOrg('mkt-version');
    const admin = await makePlatformAdmin(org);
    const template = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({ agent_key: 'document_management', key: uniqueKey('doc-mgmt-custom'), name: 'Docs Custom' });
    expect(template.status).toBe(201);
    const templateId = template.body.data.id as string;

    const bad = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: 'not a version!!' });
    expect(bad.status).toBe(400);

    const created = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: '1.1.0', changelog: 'Tuned extraction prompts.' });
    expect(created.status).toBe(201);
    expect(created.body.data.status).toBe('draft');
    const versionId = created.body.data.id as string;

    const dup = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: '1.1.0' });
    expect(dup.status).toBe(409);

    const released = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${versionId}/release`)
      .set('Authorization', `Bearer ${admin}`);
    expect(released.status).toBe(200);
    expect(released.body.data.status).toBe('released');
    expect(released.body.data.released_at).not.toBeNull();

    const again = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${versionId}/release`)
      .set('Authorization', `Bearer ${admin}`);
    expect(again.status).toBe(409);

    const deprecated = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${versionId}/deprecate`)
      .set('Authorization', `Bearer ${admin}`);
    expect(deprecated.status).toBe(200);
    expect(deprecated.body.data.status).toBe('deprecated');
  });

  it('only a released version can be deployed; redeploying upgrades the pinned version', async () => {
    const org = await registerOrg('mkt-deploy');
    const admin = await makePlatformAdmin(org);
    const template = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({ agent_key: 'invoice_automation', key: uniqueKey('invoice-custom'), name: 'Invoice Custom' });
    const templateId = template.body.data.id as string;

    const draft = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: '2.0.0' });
    const draftId = draft.body.data.id as string;

    const blocked = await request(app)
      .post(`/v1/admin/marketplace/organizations/${org.organization_id}/deployments`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: draftId });
    expect(blocked.status).toBe(409);

    await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${draftId}/release`)
      .set('Authorization', `Bearer ${admin}`);

    const deployed = await request(app)
      .post(`/v1/admin/marketplace/organizations/${org.organization_id}/deployments`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: draftId, config_override: { auto_submit: false } });
    expect(deployed.status).toBe(201);
    expect(deployed.body.data.version).toBe('2.0.0');
    expect(deployed.body.data.status).toBe('active');
    expect(deployed.body.data.config_override).toEqual({ auto_submit: false });
    const deploymentId = deployed.body.data.id as string;

    const v21 = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: '2.1.0' });
    await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${v21.body.data.id}/release`)
      .set('Authorization', `Bearer ${admin}`);
    const upgraded = await request(app)
      .post(`/v1/admin/marketplace/organizations/${org.organization_id}/deployments`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: v21.body.data.id });
    expect(upgraded.status).toBe(201);
    expect(upgraded.body.data.id).toBe(deploymentId);
    expect(upgraded.body.data.version).toBe('2.1.0');

    const unknownOrg = await request(app)
      .post('/v1/admin/marketplace/organizations/00000000-0000-0000-0000-000000000000/deployments')
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: v21.body.data.id });
    expect(unknownOrg.status).toBe(404);
  });

  it('a deployment can be paused and resumed; an unknown deployment is 404', async () => {
    const org = await registerOrg('mkt-pause');
    const other = await registerOrg('mkt-pause-other');
    const admin = await makePlatformAdmin(org);
    const templates = await request(app)
      .get('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`);
    const loadIntake = (templates.body.data as Array<{ key: string; id: string }>).find(
      (t) => t.key === 'load_intake',
    )!;
    const detail = await request(app)
      .get(`/v1/admin/marketplace/templates/${loadIntake.id}`)
      .set('Authorization', `Bearer ${admin}`);
    const versionId = detail.body.data.versions[0].id as string;
    const deployed = await request(app)
      .post(`/v1/admin/marketplace/organizations/${org.organization_id}/deployments`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: versionId });
    const deploymentId = deployed.body.data.id as string;

    const paused = await request(app)
      .post(`/v1/admin/marketplace/deployments/${deploymentId}/status`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'paused' });
    expect(paused.status).toBe(200);
    expect(paused.body.data.status).toBe('paused');

    const unknown = await request(app)
      .post('/v1/admin/marketplace/deployments/00000000-0000-0000-0000-000000000000/status')
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'active' });
    expect(unknown.status).toBe(404);
    expect(other.organization_id).not.toBe(org.organization_id);

    const resumed = await request(app)
      .post(`/v1/admin/marketplace/deployments/${deploymentId}/status`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ status: 'active' });
    expect(resumed.status).toBe(200);
    expect(resumed.body.data.status).toBe('active');
  });

  it('performance comparison reports real aggregates and honest empty states', async () => {
    const org = await registerOrg('mkt-perf');
    const admin = await makePlatformAdmin(org);
    // A fresh template (not a seeded one): no prior run can have
    // deployed it, so the empty state is truly empty.
    const template = await request(app)
      .post('/v1/admin/marketplace/templates')
      .set('Authorization', `Bearer ${admin}`)
      .send({
        agent_key: 'payment_follow_up',
        key: uniqueKey('payment-perf'),
        name: 'Payment Perf',
      });
    expect(template.status).toBe(201);
    const templateId = template.body.data.id as string;

    const empty = await request(app)
      .get(`/v1/admin/marketplace/templates/${templateId}/performance`)
      .set('Authorization', `Bearer ${admin}`);
    expect(empty.status).toBe(200);
    expect(empty.body.data.deployments).toEqual([]);
    expect(empty.body.data.totals.executions).toBe(0);
    expect(empty.body.data.totals.success_rate).toBeNull();
    expect(empty.body.data.totals.avg_duration_seconds).toBeNull();

    const version = await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ version: '1.0.0' });
    await request(app)
      .post(`/v1/admin/marketplace/templates/${templateId}/versions/${version.body.data.id}/release`)
      .set('Authorization', `Bearer ${admin}`);
    await request(app)
      .post(`/v1/admin/marketplace/organizations/${org.organization_id}/deployments`)
      .set('Authorization', `Bearer ${admin}`)
      .send({ template_version_id: version.body.data.id });

    const agent = await queryOne<{ id: string }>(
      `SELECT id FROM agents WHERE key = 'payment_follow_up'`,
    );
    await query(
      `INSERT INTO agent_executions
         (organization_id, agent_id, thread_id, status, started_at, ended_at, estimated_cost_cents)
       VALUES ($1, $2, 'thread-1', 'completed', '2026-12-08 10:00:00+00', '2026-12-08 10:02:00+00', 100),
              ($1, $2, 'thread-2', 'completed', '2026-12-08 10:00:00+00', '2026-12-08 10:05:00+00', 200),
              ($1, $2, 'thread-3', 'failed', '2026-12-08 10:00:00+00', '2026-12-08 10:01:00+00', NULL)`,
      [org.organization_id, agent!.id],
    );

    const perf = await request(app)
      .get(`/v1/admin/marketplace/templates/${templateId}/performance`)
      .set('Authorization', `Bearer ${admin}`);
    expect(perf.status).toBe(200);
    expect(perf.body.data.deployments).toHaveLength(1);
    const row = perf.body.data.deployments[0];
    expect(row.executions).toBe(3);
    expect(row.completed).toBe(2);
    expect(row.failed).toBe(1);
    expect(row.success_rate).toBeCloseTo(2 / 3);
    expect(row.avg_duration_seconds).toBeCloseTo(160); // (120 + 300 + 60) / 3
    expect(row.avg_cost_cents).toBeCloseTo(150); // (100 + 200) / 2, NULL excluded
    expect(perf.body.data.totals.executions).toBe(3);
    expect(perf.body.data.totals.success_rate).toBeCloseTo(2 / 3);

    const unknown = await request(app)
      .get('/v1/admin/marketplace/templates/00000000-0000-0000-0000-000000000000/performance')
      .set('Authorization', `Bearer ${admin}`);
    expect(unknown.status).toBe(404);
  });
});
