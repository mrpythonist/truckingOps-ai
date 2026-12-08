import { createServer, type Server } from 'node:http';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources, registerOrg } from './helpers';

describe('enterprise readiness (Phase 11, v1.7.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('enterprise settings: validation, upsert, and tenant isolation', async () => {
    const org = await registerOrg('ent-settings');
    const other = await registerOrg('ent-settings-other');

    const none = await request(app)
      .get('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(none.status).toBe(200);
    expect(none.body.settings).toBeNull();

    const badRetention = await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ data_retention_days: 10 });
    expect(badRetention.status).toBe(400);

    const badCidr = await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ allowed_ip_ranges: ['not-a-cidr'] });
    expect(badCidr.status).toBe(400);

    const badTimeout = await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ session_timeout_minutes: 5 });
    expect(badTimeout.status).toBe(400);

    const saved = await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        data_retention_days: 365,
        session_timeout_minutes: 60,
        require_mfa_for_roles: ['Owner'],
        allowed_ip_ranges: ['203.0.113.0/24'],
      });
    expect(saved.status).toBe(200);
    expect(saved.body.settings.data_retention_days).toBe(365);
    expect(saved.body.settings.session_timeout_minutes).toBe(60);
    expect(saved.body.settings.require_mfa_for_roles).toEqual(['Owner']);
    expect(saved.body.settings.allowed_ip_ranges).toEqual(['203.0.113.0/24']);

    // The other tenant sees nothing of this org's settings.
    const otherSettings = await request(app)
      .get('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(otherSettings.body.settings).toBeNull();

    const anon = await request(app).get('/v1/enterprise/settings');
    expect(anon.status).toBe(401);
  });

  it('audit logs: writes are recorded and queryable with filters', async () => {
    const org = await registerOrg('ent-audit');
    await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ data_retention_days: 180 });

    const logs = await request(app)
      .get('/v1/enterprise/audit-logs?action=enterprise.settings.updated')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(logs.status).toBe(200);
    expect(logs.body.audit_logs.length).toBeGreaterThanOrEqual(1);
    expect(logs.body.audit_logs[0].action).toBe('enterprise.settings.updated');
    expect(logs.body.audit_logs[0].organization_id).toBe(org.organization_id);

    const summary = await request(app)
      .get('/v1/enterprise/audit-logs/summary?days=30')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(summary.status).toBe(200);
    expect(summary.body.summary.total).toBeGreaterThanOrEqual(1);
    expect(
      summary.body.summary.by_action.some(
        (a: { action: string }) => a.action === 'enterprise.settings.updated',
      ),
    ).toBe(true);

    const other = await registerOrg('ent-audit-other');
    const otherLogs = await request(app)
      .get('/v1/enterprise/audit-logs?action=enterprise.settings.updated')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(otherLogs.body.audit_logs).toEqual([]);
  });

  it('security posture reports measured facts, never an asserted healthy', async () => {
    const org = await registerOrg('ent-posture');
    const posture = await request(app)
      .get('/v1/enterprise/security-posture')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(posture.status).toBe(200);
    expect(posture.body.organization_id).toBe(org.organization_id);
    expect(posture.body.users_total).toBe(1);
    expect(posture.body.users_without_mfa).toBe(1);
    expect(posture.body.users_without_mfa_emails).toEqual([org.email]);
    expect(posture.body.data_retention_days).toBeNull();
    expect(posture.body.session_timeout_minutes).toBeNull();
    expect(posture.body.compliance).toEqual([]);
  });

  it('enterprise onboarding: standard milestones seeded, milestone updates, unknown key 404', async () => {
    const org = await registerOrg('ent-onboarding');
    const none = await request(app)
      .get('/v1/enterprise/onboarding-plan')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(none.body.plan).toBeNull();

    const created = await request(app)
      .put('/v1/enterprise/onboarding-plan')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        plan: 'enterprise',
        assigned_success_manager: org.user_id,
        kickoff_date: '2026-12-08',
        target_go_live_date: '2027-01-15',
      });
    expect(created.status).toBe(200);
    expect(created.body.plan.plan).toBe('enterprise');
    expect(created.body.plan.milestones).toHaveLength(6);
    expect(created.body.plan.milestones.map((m: { key: string }) => m.key)).toEqual([
      'kickoff',
      'data_migration_plan',
      'integration_setup',
      'security_review',
      'user_training',
      'go_live',
    ]);
    expect(created.body.plan.milestones.every((m: { status: string }) => m.status === 'pending')).toBe(true);

    const updated = await request(app)
      .patch('/v1/enterprise/onboarding-plan/milestones/kickoff')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'in_progress', due_date: '2026-12-10' });
    expect(updated.status).toBe(200);
    const kickoff = updated.body.plan.milestones.find((m: { key: string }) => m.key === 'kickoff');
    expect(kickoff.status).toBe('in_progress');
    expect(kickoff.due_date).toBe('2026-12-10');

    const badKey = await request(app)
      .patch('/v1/enterprise/onboarding-plan/milestones/nope')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'complete' });
    expect(badKey.status).toBe(404);

    const badManager = await request(app)
      .put('/v1/enterprise/onboarding-plan')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ assigned_success_manager: '00000000-0000-0000-0000-000000000000' });
    expect(badManager.status).toBe(404);
  });

  it('custom integrations: validation, duplicate provider key, real connectivity test', async () => {
    const org = await registerOrg('ent-custom');

    const badUrl = await request(app)
      .post('/v1/enterprise/custom-integrations')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: 'Bad', provider_key: 'bad', base_url: 'ftp://example.com', auth_type: 'none' });
    expect(badUrl.status).toBe(400);

    // A tiny local server stands in for the customer system.
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const created = await request(app)
        .post('/v1/enterprise/custom-integrations')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({
          name: 'Acme TMS',
          provider_key: 'acme_tms',
          base_url: `http://127.0.0.1:${port}/health`,
          auth_type: 'api_key',
          secret_ref: 'vault://custom/acme_tms/api_key',
        });
      expect(created.status).toBe(201);
      expect(created.body.integration.status).toBe('not_tested');
      expect(created.body.integration.secret_ref).toBe('vault://custom/acme_tms/api_key');

      const dup = await request(app)
        .post('/v1/enterprise/custom-integrations')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({
          name: 'Acme TMS again',
          provider_key: 'acme_tms',
          base_url: `http://127.0.0.1:${port}/health`,
          auth_type: 'none',
        });
      expect(dup.status).toBe(409);

      const tested = await request(app)
        .post(`/v1/enterprise/custom-integrations/${created.body.integration.id}/test`)
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(tested.status).toBe(200);
      expect(tested.body.reachable).toBe(true);
      expect(tested.body.status_code).toBe(200);
      expect(tested.body.integration.status).toBe('ok');
      expect(tested.body.integration.last_test_status).toBe('ok');

      const unreachable = await request(app)
        .post('/v1/enterprise/custom-integrations')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({
          name: 'Nowhere',
          provider_key: 'nowhere',
          base_url: 'http://127.0.0.1:1/health',
          auth_type: 'none',
        });
      expect(unreachable.status).toBe(201);
      const failed = await request(app)
        .post(`/v1/enterprise/custom-integrations/${unreachable.body.integration.id}/test`)
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(failed.status).toBe(200);
      expect(failed.body.reachable).toBe(false);
      expect(failed.body.integration.status).toBe('failed');
      expect(typeof failed.body.integration.last_test_error).toBe('string');

      const deleted = await request(app)
        .delete(`/v1/enterprise/custom-integrations/${unreachable.body.integration.id}`)
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(deleted.status).toBe(204);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('compliance readiness: SOC 2 computes real controls, attestation is recorded, never a certification', async () => {
    const org = await registerOrg('ent-compliance');

    const frameworks = await request(app)
      .get('/v1/enterprise/compliance/frameworks')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(frameworks.status).toBe(200);
    expect(frameworks.body.frameworks).toEqual(['soc2', 'iso27001', 'gdpr', 'hipaa']);
    expect(frameworks.body.disclaimer).toMatch(/not a certification/);

    const run = await request(app)
      .post('/v1/enterprise/compliance/soc2/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(run.status).toBe(201);
    const assessment = run.body.assessment;
    expect(assessment.framework).toBe('soc2');
    expect(assessment.status).toBe('gaps_found');
    const byKey = new Map(assessment.controls.map((c: { key: string }) => [c.key, c]));
    // Fresh org: no MFA, no retention, no session timeout, no access
    // reviews — the assessment says so honestly.
    expect(byKey.get('mfa_enforced')?.status).toBe('not_met');
    expect(byKey.get('data_retention_policy')?.status).toBe('not_met');
    expect(byKey.get('session_timeout')?.status).toBe('not_met');
    expect(byKey.get('access_reviews')?.status).toBe('not_met');
    expect(byKey.get('encryption_in_transit')?.status).toBe('not_assessed');
    expect(['met', 'partial']).toContain(byKey.get('audit_logging')?.status);
    expect(typeof byKey.get('mfa_enforced')?.evidence).toBe('string');

    const unknown = await request(app)
      .post('/v1/enterprise/compliance/made_up/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unknown.status).toBe(404);

    // Configure retention + session timeout, re-run: those controls flip.
    await request(app)
      .put('/v1/enterprise/settings')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ data_retention_days: 365, session_timeout_minutes: 60 });
    const rerun = await request(app)
      .post('/v1/enterprise/compliance/soc2/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(rerun.status).toBe(201);
    const rerunByKey = new Map(rerun.body.assessment.controls.map((c: { key: string }) => [c.key, c]));
    expect(rerunByKey.get('data_retention_policy')?.status).toBe('met');
    expect(rerunByKey.get('session_timeout')?.status).toBe('met');
    expect(rerun.body.assessment.status).toBe('gaps_found');

    // A human attests one control with a note; the attestation is
    // recorded as such, not as a computed fact.
    const attested = await request(app)
      .patch(`/v1/enterprise/compliance/${assessment.id}/controls/access_reviews`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'met', note: 'Quarterly access review completed 2026-12-01, signed off by the Owner.' });
    expect(attested.status).toBe(200);
    const control = attested.body.assessment.controls.find((c: { key: string }) => c.key === 'access_reviews');
    expect(control.status).toBe('met');
    expect(control.source).toBe('attested');
    expect(control.attested_by).toBe(org.user_id);
    expect(typeof control.attested_at).toBe('string');

    const noNote = await request(app)
      .patch(`/v1/enterprise/compliance/${assessment.id}/controls/access_reviews`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ status: 'met', note: '   ' });
    expect(noNote.status).toBe(400);

    const listed = await request(app)
      .get('/v1/enterprise/compliance?framework=soc2')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.assessments.length).toBeGreaterThanOrEqual(2);
  });
});
