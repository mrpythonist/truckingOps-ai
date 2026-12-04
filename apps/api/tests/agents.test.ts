import { afterAll, describe, expect, it } from 'vitest';
import { authenticator } from 'otplib';
import request from 'supertest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query } from '../src/db';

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
  return login.body.tokens.access_token as string;
}

describe('agent management', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('lists all eight agents with honest zero usage and no_runs health', async () => {
    const org = await registerOrg('agents-list');
    const res = await request(app)
      .get('/v1/agents')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(8);
    const intake = res.body.data.find((a: { key: string }) => a.key === 'load_intake');
    expect(intake.enabled).toBe(true);
    expect(intake.usage.executions).toBe(0);
    expect(intake.usage.estimated_cost_cents).toBe(0);
    expect(intake.health).toBe('no_runs');
    expect(intake.tools).toContain('read_email');
    expect(intake.approval_gate).toMatch(/human approval/);
  });

  it('disabling an agent stops new runs for that tenant only; config is stored', async () => {
    const orgA = await registerOrg('agents-disable-a');
    const orgB = await registerOrg('agents-disable-b');
    const patched = await request(app)
      .patch('/v1/agents/load_intake')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ enabled: false, config: { cost_budget_cents: 5000 } });
    expect(patched.status).toBe(200);
    expect(patched.body.agent.enabled).toBe(false);
    expect(patched.body.agent.config.cost_budget_cents).toBe(5000);

    const other = await request(app)
      .get('/v1/agents/load_intake')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(other.body.agent.enabled).toBe(true);

    // A config-only PATCH must not reset enabled.
    const configOnly = await request(app)
      .patch('/v1/agents/load_intake')
      .set('Authorization', `Bearer ${orgA.access_token}`)
      .send({ config: { cost_budget_cents: 9000 } });
    expect(configOnly.status).toBe(200);
    expect(configOnly.body.agent.enabled).toBe(false);
    expect(configOnly.body.agent.config.cost_budget_cents).toBe(9000);
  });

  it('a Dispatcher can view agents but cannot configure them; unknown agent is 404', async () => {
    const org = await registerOrg('agents-rbac');
    const dispatcher = await loginAs(org, 'Dispatcher');
    const view = await request(app).get('/v1/agents').set('Authorization', `Bearer ${dispatcher}`);
    expect(view.status).toBe(200);
    const patch = await request(app)
      .patch('/v1/agents/load_intake')
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ enabled: false });
    expect(patch.status).toBe(403);
    const missing = await request(app)
      .get('/v1/agents/no_such_agent')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(missing.status).toBe(404);
  });

  it('execution history is honestly empty before any run; load_intake has its released 0.4.1 version', async () => {
    const org = await registerOrg('agents-empty');
    const execs = await request(app)
      .get('/v1/agents/load_intake/executions')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(execs.status).toBe(200);
    expect(execs.body.pagination.total).toBe(0);
    expect(execs.body.data).toEqual([]);
    const versions = await request(app)
      .get('/v1/agents/load_intake/versions')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(versions.status).toBe(200);
    // Migration 019 released load-intake 0.4.1; other agents have no versions yet.
    expect(versions.body.data).toHaveLength(1);
    expect(versions.body.data[0].version).toBe('0.4.1');
    expect(versions.body.data[0].is_current).toBe(true);
    const missing = await request(app)
      .get('/v1/agent-executions/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(missing.status).toBe(404);
  });

  it('pinning an unknown version is rejected', async () => {
    const org = await registerOrg('agents-pin');
    const res = await request(app)
      .patch('/v1/agents/load_intake')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ pinned_version_id: '00000000-0000-0000-0000-000000000000' });
    expect(res.status).toBe(400);
  });

  it('a Platform Admin without MFA cannot sign in', async () => {
    const org = await registerOrg('agents-mfa-admin');
    await query(
      `UPDATE users SET role_id = (SELECT id FROM roles WHERE name = 'Platform Admin' AND organization_id IS NULL) WHERE id = $1`,
      [org.user_id],
    );
    const login = await request(app)
      .post('/v1/auth/login')
      .send({ email: org.email, password: 'correct-horse-battery-staple-1' });
    expect(login.status).toBe(403);
    expect(login.body.error.message).toMatch(/MFA/);
  });

  it('a Platform Admin with MFA signs in with a code', async () => {
    const org = await registerOrg('agents-mfa-ok');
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
    expect(login.body.tokens.access_token).toBeTruthy();
  });
});
