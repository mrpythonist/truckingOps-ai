import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { queryOne } from '../src/db';
import { app, closeTestResources, registerOrg } from './helpers';

function unique(prefix: string): string {
  return `${prefix}-${Date.now()}-${Math.floor(Math.random() * 100000)}`;
}

describe('scalable managed operations (Phase 11, v1.6.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('supervision queues and workload routes: create, route an exception, duplicate rejected', async () => {
    const org = await registerOrg('mo-queues');
    const queueRes = await request(app)
      .post('/v1/managed-operations/queues')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        name: unique('billing-exceptions'),
        description: 'Invoice and rate exceptions',
        exception_types: ['rate_mismatch', 'overdue_invoice'],
      });
    expect(queueRes.status).toBe(201);
    expect(queueRes.body.queue.name).toContain('billing-exceptions');

    const dupQueue = await request(app)
      .post('/v1/managed-operations/queues')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: queueRes.body.queue.name });
    expect(dupQueue.status).toBe(409);

    const badType = await request(app)
      .post('/v1/managed-operations/queues')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ name: unique('bad'), exception_types: ['not_a_type'] });
    expect(badType.status).toBe(400);

    const routeRes = await request(app)
      .post('/v1/managed-operations/routes')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ exception_type: 'rate_mismatch', queue_id: queueRes.body.queue.id });
    expect(routeRes.status).toBe(201);
    expect(routeRes.body.route.queue_name).toContain('billing-exceptions');

    const dupRoute = await request(app)
      .post('/v1/managed-operations/routes')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ exception_type: 'rate_mismatch', queue_id: queueRes.body.queue.id });
    expect(dupRoute.status).toBe(409);

    // Seed a real exception and route it.
    const exception = await queryOne<{ id: string }>(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, 'rate_mismatch', 'medium', 'open', 'Rate mismatch on load')
       RETURNING id`,
      [org.organization_id],
    );
    const routed = await request(app)
      .post(`/v1/managed-operations/exceptions/${exception!.id}/route`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(routed.status).toBe(200);
    expect(routed.body.queue.id).toBe(queueRes.body.queue.id);
    expect(routed.body.assigned_to).toBeNull();

    // No route for this type.
    const other = await queryOne<{ id: string }>(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, 'compliance_flag', 'high', 'open', 'Compliance flag')
       RETURNING id`,
      [org.organization_id],
    );
    const unrouted = await request(app)
      .post(`/v1/managed-operations/exceptions/${other!.id}/route`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unrouted.status).toBe(404);

    const queues = await request(app)
      .get('/v1/managed-operations/queues')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(queues.status).toBe(200);
    expect(queues.body.queues.some((q: { id: string }) => q.id === queueRes.body.queue.id)).toBe(true);

    const anon = await request(app).get('/v1/managed-operations/queues');
    expect(anon.status).toBe(401);
  });

  it('health monitors run against real tables: empty org passes, stale load fails, thresholds respected', async () => {
    const org = await registerOrg('mo-health');
    const runAll = await request(app)
      .post('/v1/managed-operations/health-monitors/run-all')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(runAll.status).toBe(200);
    expect(runAll.body.monitors).toHaveLength(5);
    const byKey = new Map(runAll.body.monitors.map((m: { check_key: string }) => [m.check_key, m]));
    // Empty org: no pending approvals, no failed jobs, no open exceptions,
    // no stale loads, no usage at all — everything passes.
    expect(byKey.get('pending_approvals_age')?.last_status).toBe('pass');
    expect(byKey.get('failed_jobs')?.last_status).toBe('pass');
    expect(byKey.get('open_exceptions')?.last_status).toBe('pass');
    expect(byKey.get('stale_loads')?.last_status).toBe('pass');
    expect(byKey.get('unmeasured_costs')?.last_status).toBe('pass');

    // Record usage of a metric with no cost rate in the test database
    // (llm_tokens has a NULL rate): the cost is now genuinely
    // unmeasured, so the check must fail.
    await queryOne(
      `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
       VALUES ($1, 'llm_tokens', 10, now())`,
      [org.organization_id],
    );
    const unmeasured = await request(app)
      .post('/v1/managed-operations/health-monitors/unmeasured_costs/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unmeasured.status).toBe(200);
    expect(unmeasured.body.monitor.last_status).toBe('fail');
    expect(unmeasured.body.monitor.last_value.cost_known).toBe(false);
    expect(unmeasured.body.monitor.last_value.unpriced_metrics).toContain('llm_tokens');

    // A stale load: delivery date in the past, not delivered.
    const stale = new Date(Date.now() - 5 * 24 * 3600 * 1000).toISOString().slice(0, 10);
    const broker = await queryOne<{ id: string }>(
      `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'Stale Freight LLC', 'MC-999999') RETURNING id`,
      [org.organization_id],
    );
    const customer = await queryOne<{ id: string }>(
      `INSERT INTO customers (organization_id, name) VALUES ($1, 'Stale Distribution Inc') RETURNING id`,
      [org.organization_id],
    );
    await queryOne(
      `INSERT INTO loads
         (organization_id, broker_id, customer_id, load_number, status, delivery_date,
          line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
          currency, payment_terms_days, idempotency_key)
       VALUES ($1, $2, $3, $4, 'dispatched', $5, 100000, 0, 0, 100000, 'USD', 30, $6)`,
      [
        org.organization_id,
        broker!.id,
        customer!.id,
        unique('MO-STALE'),
        stale,
        `load-${Date.now()}-${Math.floor(Math.random() * 100000)}`,
      ],
    );
    const rerun = await request(app)
      .post('/v1/managed-operations/health-monitors/stale_loads/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(rerun.status).toBe(200);
    // 1 stale load is within the default max of 3: warn, not fail.
    expect(rerun.body.monitor.last_status).toBe('warn');
    expect(rerun.body.monitor.last_value.stale_loads).toBe(1);

    // Three more stale loads (4 total) cross the default max of 3: fail.
    for (let i = 0; i < 3; i++) {
      await queryOne(
        `INSERT INTO loads
           (organization_id, broker_id, customer_id, load_number, status, delivery_date,
            line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
            currency, payment_terms_days, idempotency_key)
         VALUES ($1, $2, $3, $4, 'dispatched', $5, 100000, 0, 0, 100000, 'USD', 30, $6)`,
        [
          org.organization_id,
          broker!.id,
          customer!.id,
          unique('MO-STALE'),
          stale,
          `load-${Date.now()}-${i}-${Math.floor(Math.random() * 100000)}`,
        ],
      );
    }
    const rerunFail = await request(app)
      .post('/v1/managed-operations/health-monitors/stale_loads/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(rerunFail.body.monitor.last_status).toBe('fail');
    expect(rerunFail.body.monitor.last_value.stale_loads).toBe(4);

    // Raise the threshold above the count: back to warn, proving the
    // configured thresholds drive the verdict (and are not reset by a run).
    const configured = await request(app)
      .post('/v1/managed-operations/health-monitors')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ check_key: 'stale_loads', thresholds: { max_stale: 5 } });
    expect(configured.status).toBe(201);
    expect(configured.body.monitor.thresholds.max_stale).toBe(5);
    const rerun2 = await request(app)
      .post('/v1/managed-operations/health-monitors/stale_loads/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(rerun2.body.monitor.last_status).toBe('warn');
    expect(rerun2.body.monitor.thresholds.max_stale).toBe(5);

    const unknown = await request(app)
      .post('/v1/managed-operations/health-monitors/not_a_check/run')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unknown.status).toBe(404);
  });

  it('cost budgets: create, status is unknown while rates are unmeasured, duplicate rejected', async () => {
    const org = await registerOrg('mo-budget');
    const created = await request(app)
      .post('/v1/managed-operations/cost-budgets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ scope: 'all', monthly_budget_cents: 100000, alert_at_percent: 80 });
    expect(created.status).toBe(201);
    expect(created.body.budget.scope).toBe('all');

    const dup = await request(app)
      .post('/v1/managed-operations/cost-budgets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ scope: 'all', monthly_budget_cents: 50000 });
    expect(dup.status).toBe(409);

    const bad = await request(app)
      .post('/v1/managed-operations/cost-budgets')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ scope: 'all', monthly_budget_cents: 0 });
    expect(bad.status).toBe(400);

    // Record unpriced usage (llm_tokens has no cost rate) so the
    // budget cost is genuinely unknown — never reported as zero.
    await queryOne(
      `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
       VALUES ($1, 'llm_tokens', 100, now())`,
      [org.organization_id],
    );

    const status = await request(app)
      .get('/v1/managed-operations/cost-budgets/status')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(status.status).toBe(200);
    expect(status.body.budgets).toHaveLength(1);
    // No cost rates exist in the test database, so the cost is
    // genuinely unknown — never reported as zero.
    expect(status.body.budgets[0].status).toBe('unknown');
    expect(status.body.budgets[0].cost_cents).toBeNull();
    expect(status.body.budgets[0].percent_used).toBeNull();

    const deleted = await request(app)
      .delete(`/v1/managed-operations/cost-budgets/${created.body.budget.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(deleted.status).toBe(204);
  });

  it('onboarding report: no checklist yet, then target set and on-track computed', async () => {
    const org = await registerOrg('mo-onboarding');
    const before = await request(app)
      .get('/v1/managed-operations/onboarding')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(before.status).toBe(200);
    expect(before.body.checklist).toBeNull();
    expect(before.body.sla_days).toBe(14);
    expect(before.body.on_track).toBeNull();

    const target = await request(app)
      .post('/v1/managed-operations/onboarding-target')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ sla_days: 7 });
    expect(target.status).toBe(201);
    expect(target.body.target.sla_days).toBe(7);

    const bad = await request(app)
      .post('/v1/managed-operations/onboarding-target')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ sla_days: 0 });
    expect(bad.status).toBe(400);

    const after = await request(app)
      .get('/v1/managed-operations/onboarding')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(after.body.sla_days).toBe(7);
  });

  it('overview combines health, budgets, margin, and onboarding without inventing figures', async () => {
    const org = await registerOrg('mo-overview');
    const today = new Date().toISOString().slice(0, 10);
    const overview = await request(app)
      .get(`/v1/managed-operations/overview?period_start=2026-12-01&period_end=${today}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(overview.status).toBe(200);
    expect(overview.body.organization_id).toBe(org.organization_id);
    expect(overview.body.health).toEqual([]);
    expect(overview.body.budgets).toEqual([]);
    expect(overview.body.margin.revenue_cents).toBe(0);
    // No usage at all, so the cost is known to be zero — not unknown.
    expect(overview.body.margin.margin_known).toBe(true);
    expect(overview.body.margin.cost_cents).toBe(0);
    expect(overview.body.margin.margin_cents).toBe(0);
    expect(overview.body.onboarding.checklist).toBeNull();
  });
});
