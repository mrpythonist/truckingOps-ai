import { afterAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { query, queryOne } from '../src/db';
import {
  app,
  closeTestResources,
  registerOrg,
  seedDeliveredLoad,
  seedMatchedDoc,
} from './helpers';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysAgo(n: number): string {
  return new Date(Date.now() - n * 24 * 3600 * 1000).toISOString().slice(0, 10);
}

function period(): { start: string; end: string } {
  return { start: daysAgo(30), end: today() };
}

describe('advanced business intelligence (Phase 11, v1.5.0)', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('an empty organization gets zeros and nulls, never invented figures', async () => {
    const org = await registerOrg('bi-empty');
    const { start, end } = period();
    const kpi = await request(app)
      .get(`/v1/bi/kpi?period_start=${start}&period_end=${end}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(kpi.status).toBe(200);
    expect(kpi.body.data.loads_total).toBe(0);
    expect(kpi.body.data.loads_delivered).toBe(0);
    expect(kpi.body.data.missing_pod_rate).toBeNull();
    expect(kpi.body.data.approval_turnaround_hours_avg).toBeNull();
    expect(kpi.body.data.revenue_cents).toBe(0);

    const forecast = await request(app)
      .get('/v1/bi/revenue-forecast')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(forecast.status).toBe(200);
    expect(forecast.body.data.projected_next_4_weeks_cents).toBeNull();
    expect(forecast.body.data.insufficient_data).toMatch(/Fewer than 3 weeks/);
    expect(forecast.body.data.confidence).toBe('low');

    const anon = await request(app).get(
      `/v1/bi/kpi?period_start=${start}&period_end=${end}`,
    );
    expect(anon.status).toBe(401);

    const badDates = await request(app)
      .get('/v1/bi/kpi?period_start=not-a-date&period_end=2026-12-08')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(badDates.status).toBe(400);
  });

  it('computes a real KPI from seeded loads, invoices, approvals and exceptions', async () => {
    const org = await registerOrg('bi-kpi');
    const { start, end } = period();
    const orgId = org.organization_id;

    // Delivered load 1 with a POD; delivered load 2 without one.
    const load1 = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET delivery_date = CURRENT_DATE WHERE id = $1`,
      [load1.loadId],
    );
    await seedMatchedDoc(orgId, load1.loadId, 'pod');
    const load2 = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET delivery_date = CURRENT_DATE WHERE id = $1`,
      [load2.loadId],
    );
    // A delayed load: approved, delivery date yesterday.
    const load3 = await seedDeliveredLoad(orgId);
    await query(
      `UPDATE loads SET status = 'approved', delivery_date = CURRENT_DATE - INTERVAL '1 day' WHERE id = $1`,
      [load3.loadId],
    );

    // An issued invoice, paid today (history transition recorded).
    const invoice = await queryOne<{ id: string }>(
      `INSERT INTO invoices
         (organization_id, load_id, invoice_number, status, line_haul_cents,
          fuel_surcharge_cents, accessorial_cents, total_cents, currency,
          issue_date, due_date, idempotency_key)
       VALUES ($1, $2, $3, 'paid', 245000, 15000, 10000, 270000, 'USD',
               CURRENT_DATE, CURRENT_DATE + INTERVAL '30 days', $4)
       RETURNING id`,
      [orgId, load1.loadId, `INV-${randomUUID().slice(0, 8)}`, `inv-${randomUUID()}`],
    );
    await query(
      `INSERT INTO invoice_history (organization_id, invoice_id, from_status, to_status, action)
       VALUES ($1, $2, 'sent', 'paid', 'mark_paid')`,
      [orgId, invoice!.id],
    );

    // One decided approval (2h turnaround) and one pending.
    await query(
      `INSERT INTO approvals (organization_id, subject_type, subject_id, requested_by, payload, status, decided_by, decision, created_at, decided_at)
       VALUES ($1, 'load_draft', $2, 'agent', '{}'::jsonb, 'approved', $3, 'approved', now() - INTERVAL '2 hours', now())`,
      [orgId, randomUUID(), org.user_id],
    );
    await query(
      `INSERT INTO approvals (organization_id, subject_type, subject_id, requested_by, payload, status)
       VALUES ($1, 'invoice_draft', $2, 'agent', '{}'::jsonb, 'pending')`,
      [orgId, randomUUID()],
    );
    // One open high-severity exception.
    await query(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, 'missing_document', 'high', 'open', 'Missing POD')`,
      [orgId],
    );

    const res = await request(app)
      .get(`/v1/bi/kpi?period_start=${start}&period_end=${end}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const kpi = res.body.data;
    expect(kpi.loads_total).toBe(3);
    expect(kpi.loads_delivered).toBe(2);
    expect(kpi.loads_delayed).toBe(1);
    expect(kpi.missing_pod).toBe(1);
    expect(kpi.missing_pod_rate).toBeCloseTo(0.5);
    expect(kpi.invoices_issued).toBe(1);
    expect(kpi.invoices_issued_cents).toBe(270000);
    expect(kpi.invoices_paid).toBe(1);
    expect(kpi.revenue_cents).toBe(270000);
    expect(kpi.approvals_pending).toBe(1);
    expect(kpi.approvals_decided).toBe(1);
    expect(kpi.approval_turnaround_hours_avg).toBeCloseTo(2, 0);
    expect(kpi.exceptions_open).toBe(1);
    expect(kpi.exceptions_high_severity_open).toBe(1);
    expect(kpi.documents_processed).toBe(1);
  });

  it('trends bucket real weeks and the forecast projects from paid weeks', async () => {
    const org = await registerOrg('bi-trend');
    const orgId = org.organization_id;
    // Four weeks of paid revenue: 100k, 120k, 140k, 160k.
    for (let w = 0; w < 4; w += 1) {
      const weeksAgo = 3 - w;
      const { loadId } = await seedDeliveredLoad(orgId);
      const total = 100000 + w * 20000;
      const invoice = await queryOne<{ id: string }>(
        `INSERT INTO invoices
           (organization_id, load_id, invoice_number, status, line_haul_cents,
            fuel_surcharge_cents, accessorial_cents, total_cents, currency,
            issue_date, due_date, idempotency_key)
         VALUES ($1, $2, $3, 'paid', $4, 0, 0, $4, 'USD',
                 CURRENT_DATE - ($5 || ' days')::interval,
                 CURRENT_DATE + INTERVAL '30 days', $6)
         RETURNING id`,
        [
          orgId,
          loadId,
          `INV-${randomUUID().slice(0, 8)}`,
          total,
          String(weeksAgo * 7),
          `inv-${randomUUID()}`,
        ],
      );
      await query(
        `INSERT INTO invoice_history (organization_id, invoice_id, from_status, to_status, action, created_at)
         VALUES ($1, $2, 'sent', 'paid', 'mark_paid', CURRENT_DATE - ($3 || ' days')::interval)`,
        [orgId, invoice!.id, String(weeksAgo * 7)],
      );
    }

    const trends = await request(app)
      .get('/v1/bi/trends?weeks=4')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(trends.status).toBe(200);
    expect(trends.body.data.trends).toHaveLength(4);
    const totalRevenue = (trends.body.data.trends as Array<{ revenue_cents: number }>).reduce(
      (s, t) => s + t.revenue_cents,
      0,
    );
    expect(totalRevenue).toBe(520000);

    const forecast = await request(app)
      .get('/v1/bi/revenue-forecast')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(forecast.status).toBe(200);
    expect(forecast.body.data.weeks_with_revenue).toBe(4);
    expect(forecast.body.data.insufficient_data).toBeNull();
    expect(forecast.body.data.slope_cents_per_week).toBeGreaterThan(0);
    expect(forecast.body.data.projected_next_4_weeks_cents).toHaveLength(4);
    expect(forecast.body.data.projected_next_4_weeks_cents[0]).toBeGreaterThan(0);
    // Fewer than 8 weeks of data: confidence stays low.
    expect(forecast.body.data.confidence).toBe('low');
  });

  it('cost analysis is consistent with the KPI load count', async () => {
    const org = await registerOrg('bi-cost');
    const { start, end } = period();
    const load1 = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET delivery_date = CURRENT_DATE WHERE id = $1`, [load1.loadId]);
    await query(
      `INSERT INTO usage_records (organization_id, metric, quantity, recorded_at)
       VALUES ($1, 'agent_execution', 10, now())`,
      [org.organization_id],
    );
    const res = await request(app)
      .get(`/v1/bi/cost-analysis?period_start=${start}&period_end=${end}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.metrics).toHaveLength(6);
    const kpi = await request(app)
      .get(`/v1/bi/kpi?period_start=${start}&period_end=${end}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    if (res.body.data.cost_cents !== null) {
      expect(res.body.data.cost_per_load_cents).toBe(
        Math.round(res.body.data.cost_cents / kpi.body.data.loads_delivered),
      );
    } else {
      expect(res.body.data.cost_per_load_cents).toBeNull();
      expect(res.body.data.cost_known).toBe(false);
    }
  });

  it('exception trends bucket by week and type', async () => {
    const org = await registerOrg('bi-exc');
    await query(
      `INSERT INTO exceptions (organization_id, type, severity, status, title, created_at)
       VALUES ($1, 'missing_document', 'medium', 'open', 'Missing POD', now()),
              ($1, 'rate_mismatch', 'high', 'open', 'Rate differs', now() - INTERVAL '8 days'),
              ($1, 'missing_document', 'low', 'resolved', 'Old one', now() - INTERVAL '8 days')`,
      [org.organization_id],
    );
    const res = await request(app)
      .get('/v1/bi/exception-trends?weeks=2')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.trends).toHaveLength(2);
    const total = (res.body.data.trends as Array<{ total: number }>).reduce(
      (s, t) => s + t.total,
      0,
    );
    expect(total).toBe(3);
    expect(res.body.data.open_by_severity).toEqual(
      expect.arrayContaining([
        { severity: 'high', count: 1 },
        { severity: 'medium', count: 1 },
      ]),
    );
  });

  it('recommendations flag measured problems and label themselves derived', async () => {
    const org = await registerOrg('bi-rec');
    const { start, end } = period();
    const load1 = await seedDeliveredLoad(org.organization_id);
    await query(`UPDATE loads SET delivery_date = CURRENT_DATE WHERE id = $1`, [load1.loadId]);
    // No POD for this delivered load: missing_pod_rate is 1.0.
    const load2 = await seedDeliveredLoad(org.organization_id);
    await query(
      `UPDATE loads SET status = 'approved', delivery_date = CURRENT_DATE - INTERVAL '1 day' WHERE id = $1`,
      [load2.loadId],
    );
    const res = await request(app)
      .get(`/v1/bi/recommendations?period_start=${start}&period_end=${end}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const codes = (res.body.data.recommendations as Array<{ code: string }>).map((r) => r.code);
    expect(codes).toContain('chase_missing_pods');
    expect(codes).toContain('review_delayed_loads');
    for (const r of res.body.data.recommendations as Array<{
      derived: boolean;
      basis: Record<string, unknown>;
    }>) {
      expect(r.derived).toBe(true);
      expect(r.basis).toBeDefined();
    }
    const pods = (res.body.data.recommendations as Array<{ code: string; basis: { missing_pod: number } }>).find(
      (r) => r.code === 'chase_missing_pods',
    )!;
    expect(pods.basis.missing_pod).toBe(1);
  });

  it('snapshots freeze a computation and can be listed and read back', async () => {
    const org = await registerOrg('bi-snap');
    const { start, end } = period();
    const created = await request(app)
      .post('/v1/bi/snapshots')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'customer_kpi', period_start: start, period_end: end });
    expect(created.status).toBe(201);
    expect(created.body.data.kind).toBe('customer_kpi');
    expect(created.body.data.payload.loads_total).toBe(0);

    const bad = await request(app)
      .post('/v1/bi/snapshots')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'nope', period_start: start, period_end: end });
    expect(bad.status).toBe(400);

    const listed = await request(app)
      .get('/v1/bi/snapshots?kind=customer_kpi')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(listed.status).toBe(200);
    expect(listed.body.data.length).toBeGreaterThanOrEqual(1);

    const read = await request(app)
      .get(`/v1/bi/snapshots/${created.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(read.status).toBe(200);
    expect(read.body.data.payload.period_start).toBe(start);

    const unknown = await request(app)
      .get('/v1/bi/snapshots/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(unknown.status).toBe(404);
  });
});
