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
  // TOTP codes flip every 30s; a code generated on the boundary can expire
  // before the server checks it. Retry the login once with a fresh code,
  // the same window-flip tolerance as loginWithMfaOnce in helpers.ts.
  let login = await request(app)
    .post('/v1/auth/login')
    .send({
      email: org.email,
      password: org.password,
      totp_code: authenticator.generate(setup.body.secret as string),
    });
  if (login.status !== 200) {
    login = await request(app)
      .post('/v1/auth/login')
      .send({
        email: org.email,
        password: org.password,
        totp_code: authenticator.generate(setup.body.secret as string),
      });
  }
  expect(login.status).toBe(200);
  return login.body.tokens.access_token as string;
}

describe('commercial launch (Phase 10)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  describe('v1.0.0 launch readiness', () => {
    it('a tenant user cannot read launch readiness (403); unauthenticated is 401', async () => {
      const org = await registerOrg('comm-403');
      const denied = await request(app)
        .get('/v1/admin/commercial/launch-readiness')
        .set('Authorization', `Bearer ${org.access_token}`);
      expect(denied.status).toBe(403);
      const anon = await request(app).get('/v1/admin/commercial/launch-readiness');
      expect(anon.status).toBe(401);
    });

    it('reports all nine GO conditions open and verdict NO-GO', async () => {
      const org = await registerOrg('comm-ready');
      const admin = await makePlatformAdmin(org);
      const res = await request(app)
        .get('/v1/admin/commercial/launch-readiness')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.data.verdict).toBe('NO-GO');
      expect(res.body.data.conditions).toHaveLength(9);
      expect(res.body.data.counts.total).toBe(9);
      const keys = (res.body.data.conditions as Array<{ key: string }>).map((c) => c.key);
      for (const key of [
        'production_host',
        'production_secrets',
        'domain_tls',
        'storage_scanner',
        'alerting',
        'ci_workflows',
        'pilot_customer',
        'lawyer_review',
        'gmail_casa_qbo',
      ]) {
        expect(keys).toContain(key);
      }
    });

    it('records a decision with audit; a waiver without a note is rejected; unknown key is 404', async () => {
      const org = await registerOrg('comm-decide');
      const admin = await makePlatformAdmin(org);
      const waived = await request(app)
        .post('/v1/admin/commercial/launch-conditions/alerting/decision')
        .set('Authorization', `Bearer ${admin}`)
        .send({ status: 'waived' });
      expect(waived.status).toBe(400);
      const unknown = await request(app)
        .post('/v1/admin/commercial/launch-conditions/nope/decision')
        .set('Authorization', `Bearer ${admin}`)
        .send({ status: 'met', note: 'done' });
      expect(unknown.status).toBe(404);
      const badStatus = await request(app)
        .post('/v1/admin/commercial/launch-conditions/alerting/decision')
        .set('Authorization', `Bearer ${admin}`)
        .send({ status: 'done' });
      expect(badStatus.status).toBe(400);

      const met = await request(app)
        .post('/v1/admin/commercial/launch-conditions/alerting/decision')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          status: 'met',
          note: 'Test-only decision: alerting wired in the test run.',
          evidence: 'test run, not production',
        });
      expect(met.status).toBe(200);
      expect(met.body.data.status).toBe('met');
      expect(met.body.data.decided_by).toBe(org.user_id);
      const auditRow = await queryOne<{ action: string }>(
        `SELECT action FROM audit_logs WHERE action = 'admin.launch_conditions.decision' AND subject_id = $1`,
        [met.body.data.id as string],
      );
      expect(auditRow?.action).toBe('admin.launch_conditions.decision');
      // One condition met still leaves the verdict NO-GO.
      const readiness = await request(app)
        .get('/v1/admin/commercial/launch-readiness')
        .set('Authorization', `Bearer ${admin}`);
      expect(readiness.body.data.verdict).toBe('NO-GO');
      // Restore the test-only decision so the seeded state stays open.
      await request(app)
        .post('/v1/admin/commercial/launch-conditions/alerting/decision')
        .set('Authorization', `Bearer ${admin}`)
        .send({ status: 'open', note: 'Reset after test.' });
    });
  });

  describe('v1.0.1 prospects and pipeline', () => {
    it('a tenant user cannot create prospects (403); validation rejects a bad email', async () => {
      const org = await registerOrg('comm-prosp-403');
      const denied = await request(app)
        .post('/v1/admin/commercial/prospects')
        .set('Authorization', `Bearer ${org.access_token}`)
        .send({ company_name: 'Nope Trucking' });
      expect(denied.status).toBe(403);
      const admin = await makePlatformAdmin(org);
      const bad = await request(app)
        .post('/v1/admin/commercial/prospects')
        .set('Authorization', `Bearer ${admin}`)
        .send({ company_name: 'Bad Email Trucking', contact_email: 'not-an-email' });
      expect(bad.status).toBe(400);
    });

    it('creates, lists, stages, and records interactions for a prospect', async () => {
      const org = await registerOrg('comm-prosp');
      const admin = await makePlatformAdmin(org);
      const created = await request(app)
        .post('/v1/admin/commercial/prospects')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          company_name: 'Prairie Line Carriers',
          contact_name: 'Dana Whitfield',
          contact_email: 'dana@prairieline.example',
          contact_role: 'operations_manager',
          fleet_size: 24,
          fleet_size_source: 'stated',
          source: 'referral',
        });
      expect(created.status).toBe(201);
      expect(created.body.data.stage).toBe('identified');
      const id = created.body.data.id as string;

      const listed = await request(app)
        .get('/v1/admin/commercial/prospects?stage=identified')
        .set('Authorization', `Bearer ${admin}`);
      expect(listed.status).toBe(200);
      expect(
        (listed.body.data as Array<{ id: string }>).some((p) => p.id === id),
      ).toBe(true);

      const staged = await request(app)
        .patch(`/v1/admin/commercial/prospects/${id}/stage`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ stage: 'contacted' });
      expect(staged.status).toBe(200);
      expect(staged.body.data.stage).toBe('contacted');
      const auditRow = await queryOne<{ action: string; details: { from: string; to: string } }>(
        `SELECT action, details FROM audit_logs WHERE action = 'admin.prospects.stage' AND subject_id = $1`,
        [id],
      );
      expect(auditRow?.details.from).toBe('identified');
      expect(auditRow?.details.to).toBe('contacted');
      const badStage = await request(app)
        .patch(`/v1/admin/commercial/prospects/${id}/stage`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ stage: 'signed' });
      expect(badStage.status).toBe(400);

      const interaction = await request(app)
        .post(`/v1/admin/commercial/prospects/${id}/interactions`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ kind: 'email', summary: 'First contact email sent.', outcome: 'No reply yet.' });
      expect(interaction.status).toBe(201);
      const interactions = await request(app)
        .get(`/v1/admin/commercial/prospects/${id}/interactions`)
        .set('Authorization', `Bearer ${admin}`);
      expect(interactions.status).toBe(200);
      expect(
        (interactions.body.data as Array<{ kind: string }>).some((i) => i.kind === 'email'),
      ).toBe(true);
      const missing = await request(app)
        .get('/v1/admin/commercial/prospects/00000000-0000-0000-0000-000000000000')
        .set('Authorization', `Bearer ${admin}`);
      expect(missing.status).toBe(404);
    });

    it('pipeline summary math matches the prospects table', async () => {
      const org = await registerOrg('comm-pipe');
      const admin = await makePlatformAdmin(org);
      // Two fresh prospects in known stages; the summary must include them.
      const a = await request(app)
        .post('/v1/admin/commercial/prospects')
        .set('Authorization', `Bearer ${admin}`)
        .send({ company_name: 'Pipe A Carriers', fleet_size_source: 'unknown' });
      const b = await request(app)
        .post('/v1/admin/commercial/prospects')
        .set('Authorization', `Bearer ${admin}`)
        .send({ company_name: 'Pipe B Carriers', fleet_size_source: 'unknown' });
      await request(app)
        .patch(`/v1/admin/commercial/prospects/${b.body.data.id as string}/stage`)
        .set('Authorization', `Bearer ${admin}`)
        .send({ stage: 'contacted' });

      const res = await request(app)
        .get('/v1/admin/commercial/pipeline')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      const data = res.body.data as {
        stages: Record<string, number>;
        total: number;
        conversions: Array<{ from: string; to: string; numerator: number; denominator: number; rate_pct: number | null; measured: boolean }>;
      };
      expect(data.conversions).toHaveLength(5);
      // Recompute the expected conversions from the table itself: the
      // endpoint must agree with the stored stages.
      const counts = await query<{ stage: string; n: string }>(
        `SELECT stage, COUNT(*)::text AS n FROM prospects GROUP BY stage`,
      );
      const byStage = new Map(counts.map((c) => [c.stage, Number(c.n)]));
      const funnel = ['identified', 'contacted', 'demoed', 'pilot_offered', 'pilot_signed', 'onboarded'];
      const reached = (stage: string): number => {
        const idx = funnel.indexOf(stage);
        return funnel.slice(idx).reduce((sum, s) => sum + (byStage.get(s) ?? 0), 0);
      };
      for (let i = 0; i < funnel.length - 1; i += 1) {
        const conv = data.conversions[i];
        expect(conv.from).toBe(funnel[i]);
        expect(conv.to).toBe(funnel[i + 1]);
        expect(conv.denominator).toBe(reached(funnel[i]));
        expect(conv.numerator).toBe(reached(funnel[i + 1]));
        expect(conv.measured).toBe(conv.denominator > 0);
      }
      expect(data.stages.identified).toBeGreaterThanOrEqual(1);
      expect(data.total).toBeGreaterThanOrEqual(2);
      expect(a.body.data.id).toBeTruthy();
    });
  });

  describe('v1.0.1 pilot measurements and v1.0.2 customer health', () => {
    it('records baseline and actual measurements; health computes time saved only from both', async () => {
      const org = await registerOrg('comm-health');
      const admin = await makePlatformAdmin(org);
      const baseline = await request(app)
        .post(`/v1/admin/commercial/organizations/${org.organization_id}/pilot-measurements`)
        .set('Authorization', `Bearer ${admin}`)
        .send({
          metric_key: 'supervision_minutes_per_load',
          value: 45,
          unit: 'minutes',
          kind: 'baseline',
          source: 'customer_statement',
        });
      expect(baseline.status).toBe(201);
      const badKey = await request(app)
        .post(`/v1/admin/commercial/organizations/${org.organization_id}/pilot-measurements`)
        .set('Authorization', `Bearer ${admin}`)
        .send({
          metric_key: 'made_up_metric',
          value: 1,
          unit: 'x',
          kind: 'baseline',
          source: 'measured',
        });
      expect(badKey.status).toBe(400);
      const unknownOrg = await request(app)
        .post('/v1/admin/commercial/organizations/00000000-0000-0000-0000-000000000000/pilot-measurements')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          metric_key: 'loads_per_month',
          value: 100,
          unit: 'loads',
          kind: 'baseline',
          source: 'measured',
        });
      expect(unknownOrg.status).toBe(404);

      // Baseline only: time saved is not measured yet.
      const healthBefore = await request(app)
        .get(`/v1/admin/commercial/customer-health/${org.organization_id}`)
        .set('Authorization', `Bearer ${admin}`);
      expect(healthBefore.status).toBe(200);
      expect(healthBefore.body.data.time_saved_minutes_per_load).toBeNull();
      expect(healthBefore.body.data.time_saved_measured).toBe(false);
      expect(healthBefore.body.data.agent_executions.total).toBe(0);
      expect(healthBefore.body.data.workflow_success_measured).toBe(false);
      expect(healthBefore.body.data.onboarding).toBeNull();

      const actual = await request(app)
        .post(`/v1/admin/commercial/organizations/${org.organization_id}/pilot-measurements`)
        .set('Authorization', `Bearer ${admin}`)
        .send({
          metric_key: 'supervision_minutes_per_load',
          value: 20,
          unit: 'minutes',
          kind: 'actual',
          source: 'measured',
        });
      expect(actual.status).toBe(201);
      const healthAfter = await request(app)
        .get(`/v1/admin/commercial/customer-health/${org.organization_id}`)
        .set('Authorization', `Bearer ${admin}`);
      expect(healthAfter.body.data.time_saved_minutes_per_load).toBe(25);
      expect(healthAfter.body.data.time_saved_measured).toBe(true);

      const listed = await request(app)
        .get(
          `/v1/admin/commercial/pilot-measurements?organization_id=${org.organization_id}&metric_key=supervision_minutes_per_load`,
        )
        .set('Authorization', `Bearer ${admin}`);
      expect(listed.status).toBe(200);
      expect((listed.body.data as Array<unknown>).length).toBe(2);

      // The org owner was promoted to Platform Admin by
      // makePlatformAdmin, so their original token is an admin token
      // now: the tenant-denied check needs a separate, unpromoted org.
      const tenantOrg = await registerOrg('comm-health-tenant');
      const tenantDenied = await request(app)
        .get(`/v1/admin/commercial/customer-health/${org.organization_id}`)
        .set('Authorization', `Bearer ${tenantOrg.access_token}`);
      expect(tenantDenied.status).toBe(403);
      const unknownHealth = await request(app)
        .get('/v1/admin/commercial/customer-health/00000000-0000-0000-0000-000000000000')
        .set('Authorization', `Bearer ${admin}`);
      expect(unknownHealth.status).toBe(404);
    });
  });

  describe('v1.0.3 unit economics and pricing decisions', () => {
    it('requires a valid period; an empty period reports insufficient data, not zeros as facts', async () => {
      const org = await registerOrg('comm-econ');
      const admin = await makePlatformAdmin(org);
      const missing = await request(app)
        .get('/v1/admin/commercial/unit-economics')
        .set('Authorization', `Bearer ${admin}`);
      expect(missing.status).toBe(400);
      const bad = await request(app)
        .get('/v1/admin/commercial/unit-economics?period_start=2040-02-01&period_end=2040-01-01')
        .set('Authorization', `Bearer ${admin}`);
      expect(bad.status).toBe(400);
      // 2040 is a period this suite never seeds in: no paid invoices,
      // no loads, no usage. Totals are period-scoped, so they are exact.
      const empty = await request(app)
        .get('/v1/admin/commercial/unit-economics?period_start=2040-01-01&period_end=2040-01-31')
        .set('Authorization', `Bearer ${admin}`);
      expect(empty.status).toBe(200);
      expect(empty.body.data.revenue_cents).toBe(0);
      expect(empty.body.data.paid_invoices).toBe(0);
      expect(empty.body.data.insufficient_data).toContain('no_paid_invoices');
      expect(empty.body.data.insufficient_data).toContain('no_loads_in_period');
      expect(empty.body.data.cost_known).toBe(true);
    });

    it('computes a per-organisation margin from seeded records; unpriced usage makes margin unknown', async () => {
      const org = await registerOrg('comm-econ2');
      const admin = await makePlatformAdmin(org);
      const periodStart = '2030-06-01';
      const periodEnd = '2030-06-30';
      const sub = await queryOne<{ id: string }>(
        `INSERT INTO subscriptions (organization_id, plan, status, monthly_price_cents, current_period_start, current_period_end)
         VALUES ($1, 'starter', 'active', 19900, $2, $3) RETURNING id`,
        [org.organization_id, periodStart, periodEnd],
      );
      await query(
        `INSERT INTO billing_invoices
           (organization_id, subscription_id, number, period_start, period_end, subtotal_cents, total_cents, status, paid_at)
         VALUES ($1, $2, $3, $4, $5, 19900, 19900, 'paid', '2030-06-15 12:00:00+00')`,
        [org.organization_id, sub!.id, `BILL-2030-${Date.now()}`, periodStart, periodEnd],
      );
      // Usage with no measured rate. Cost rates persist in the shared
      // test DB (usage.test.ts sets agent_execution/document_processed),
      // so pick a metric whose rate is NULL right now instead of
      // assuming one is.
      const unpricedRate = await queryOne<{ metric: string }>(
        `SELECT metric FROM cost_rates WHERE unit_cost_cents IS NULL ORDER BY metric LIMIT 1`,
      );
      const unpricedMetric = unpricedRate!.metric;
      await query(
        `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
         VALUES ($1, $2, 3, '2030-06-10 12:00:00+00')`,
        [org.organization_id, unpricedMetric],
      );
      const res = await request(app)
        .get(
          `/v1/admin/commercial/unit-economics?period_start=${periodStart}&period_end=${periodEnd}`,
        )
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.data.revenue_cents).toBeGreaterThanOrEqual(19900);
      expect(res.body.data.paid_invoices).toBeGreaterThanOrEqual(1);
      expect(res.body.data.cost_known).toBe(false);
      expect(res.body.data.gross_margin_cents).toBeNull();
      expect(res.body.data.unpriced_metrics).toContain(unpricedMetric);
      expect(res.body.data.insufficient_data).toContain('unmeasured_cost_rates');
      const mine = (res.body.data.per_organization as Array<{
        organization_id: string;
        revenue_cents: number;
        margin_known: boolean;
        paid_invoices: number;
      }>).find((p) => p.organization_id === org.organization_id);
      expect(mine).toBeTruthy();
      expect(mine!.revenue_cents).toBe(19900);
      expect(mine!.paid_invoices).toBe(1);
      expect(mine!.margin_known).toBe(false);
    });

    it('records pricing decisions only with evidence; unknown plan is 404', async () => {
      const org = await registerOrg('comm-price');
      const admin = await makePlatformAdmin(org);
      const noEvidence = await request(app)
        .post('/v1/admin/commercial/pricing-decisions')
        .set('Authorization', `Bearer ${admin}`)
        .send({ plan_key: 'starter', new_monthly_price_cents: 24900, evidence: '   ' });
      expect(noEvidence.status).toBe(400);
      const unknownPlan = await request(app)
        .post('/v1/admin/commercial/pricing-decisions')
        .set('Authorization', `Bearer ${admin}`)
        .send({ plan_key: 'nope', evidence: 'pilot data' });
      expect(unknownPlan.status).toBe(404);
      const created = await request(app)
        .post('/v1/admin/commercial/pricing-decisions')
        .set('Authorization', `Bearer ${admin}`)
        .send({
          plan_key: 'starter',
          old_monthly_price_cents: 19900,
          new_monthly_price_cents: 24900,
          evidence: 'Pilot measured cost per load above the tier allowance; test-only decision.',
        });
      expect(created.status).toBe(201);
      expect(created.body.data.plan_key).toBe('starter');
      const listed = await request(app)
        .get('/v1/admin/commercial/pricing-decisions')
        .set('Authorization', `Bearer ${admin}`);
      expect(listed.status).toBe(200);
      expect(
        (listed.body.data as Array<{ id: string }>).some((d) => d.id === created.body.data.id),
      ).toBe(true);
    });
  });

  describe('v1.0.5 retention and expansion', () => {
    it('reports empty subscription state honestly; retention is null without a period-start base', async () => {
      const org = await registerOrg('comm-ret');
      const admin = await makePlatformAdmin(org);
      // A 2020 period: the platform's test data starts in 2026, so no
      // subscription was created before it and none was cancelled in it.
      const res = await request(app)
        .get('/v1/admin/commercial/retention?period_start=2020-01-01&period_end=2020-01-31')
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.data.customers_at_period_start).toBe(0);
      expect(res.body.data.retention_rate_pct).toBeNull();
      expect(res.body.data.retention_measured).toBe(false);
      expect(res.body.data.insufficient_data).toContain('no_customers_at_period_start');
      expect(res.body.data.expansion_signals).toEqual([]);
    });

    it('counts churn and finds expansion signals from seeded records', async () => {
      const org = await registerOrg('comm-ret2');
      const admin = await makePlatformAdmin(org);
      const periodStart = '2031-01-01';
      const periodEnd = '2031-01-31';
      // One customer present at period start (created before it).
      await query(
        `INSERT INTO subscriptions (organization_id, plan, status, monthly_price_cents, created_at)
         VALUES ($1, 'growth', 'active', 49900, '2030-12-01 12:00:00+00')`,
        [org.organization_id],
      );
      // One churned inside the period.
      const churnOrg = await registerOrg('comm-ret3');
      await query(
        `INSERT INTO subscriptions (organization_id, plan, status, monthly_price_cents, created_at, cancelled_at)
         VALUES ($1, 'starter', 'cancelled', 19900, '2030-11-01 12:00:00+00', '2031-01-10 12:00:00+00')`,
        [churnOrg.organization_id],
      );
      // Usage at 90% of a limit: an expansion signal.
      await query(
        `INSERT INTO usage_limits (organization_id, metric, limit_quantity, alert_at_percent, created_by)
         VALUES ($1, 'agent_execution', 10, 80, $2)`,
        [org.organization_id, org.user_id],
      );
      await query(
        `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
         VALUES ($1, 'agent_execution', 9, '2031-01-15 12:00:00+00')`,
        [org.organization_id],
      );
      const res = await request(app)
        .get(`/v1/admin/commercial/retention?period_start=${periodStart}&period_end=${periodEnd}`)
        .set('Authorization', `Bearer ${admin}`);
      expect(res.status).toBe(200);
      expect(res.body.data.customers_at_period_start).toBeGreaterThanOrEqual(1);
      expect(res.body.data.churned_in_period).toBeGreaterThanOrEqual(1);
      expect(res.body.data.retention_measured).toBe(true);
      expect(res.body.data.retention_rate_pct).toBeGreaterThanOrEqual(0);
      expect(res.body.data.retention_rate_pct).toBeLessThanOrEqual(100);
      const signals = res.body.data.expansion_signals as Array<{
        organization_id: string;
        metric: string;
        state: string;
      }>;
      expect(
        signals.some(
          (s) =>
            s.organization_id === org.organization_id &&
            s.metric === 'agent_execution' &&
            s.state === 'approaching_limit',
        ),
      ).toBe(true);
    });
  });
});
