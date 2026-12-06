/**
 * Operations intelligence tests (v0.8.2).
 *
 * Every number asserted here is seeded below from real rows: loads with
 * real statuses and dates, invoices with real due dates, payments with
 * real amounts, trucks with real assignments. Nothing is mocked at the
 * service layer — the endpoints compute from the test database.
 */
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { app, closeTestResources, registerOrg, uniqueEmail, type TestOrg } from './helpers';
import { query, queryOne } from '../src/db';

/** Create a user with the named role and log in as them. */
async function loginAs(org: TestOrg, role: string): Promise<{ token: string; userId: string }> {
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
  return {
    token: login.body.tokens.access_token as string,
    userId: created.body.user.id as string,
  };
}

function isoDaysFromNow(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

async function seedTruck(orgId: string, unit: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO trucks (organization_id, unit_number) VALUES ($1, $2) RETURNING id`,
    [orgId, unit],
  );
  return row!.id;
}

async function seedLoad(
  orgId: string,
  overrides: {
    status?: string;
    pickupDays?: number | null;
    deliveryDays?: number | null;
    totalRateCents?: number;
    truckId?: string | null;
  } = {},
): Promise<string> {
  const pickup =
    overrides.pickupDays === null
      ? null
      : new Date(Date.now() + (overrides.pickupDays ?? 0) * 86_400_000).toISOString();
  const delivery =
    overrides.deliveryDays === null
      ? null
      : new Date(Date.now() + (overrides.deliveryDays ?? 0) * 86_400_000).toISOString();
  const row = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, load_number, status, pickup_date, delivery_date,
        total_rate_cents, idempotency_key, truck_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [
      orgId,
      `LD-${randomUUID().slice(0, 8)}`,
      overrides.status ?? 'delivered',
      pickup,
      delivery,
      overrides.totalRateCents ?? 270_000,
      `load-${randomUUID()}`,
      overrides.truckId ?? null,
    ],
  );
  return row!.id;
}

async function seedInvoice(
  orgId: string,
  loadId: string,
  overrides: {
    status?: string;
    totalCents?: number;
    dueDays?: number | null;
    issueDays?: number;
  } = {},
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO invoices
       (organization_id, load_id, invoice_number, status, line_haul_cents,
        total_cents, issue_date, due_date, idempotency_key)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      orgId,
      loadId,
      `INV-${randomUUID().slice(0, 8)}`,
      overrides.status ?? 'due',
      overrides.totalCents ?? 100_000,
      overrides.totalCents ?? 100_000,
      overrides.issueDays !== undefined ? isoDaysFromNow(overrides.issueDays) : isoDaysFromNow(-40),
      overrides.dueDays === null ? null : isoDaysFromNow(overrides.dueDays ?? -40),
      `inv-${randomUUID()}`,
    ],
  );
  return row!.id;
}

async function seedPayment(
  orgId: string,
  invoiceId: string,
  amountCents: number,
  daysAgo = 0,
): Promise<void> {
  await query(
    `INSERT INTO payments (organization_id, invoice_id, amount_cents, payment_date, status)
     VALUES ($1, $2, $3, $4, 'received')`,
    [orgId, invoiceId, amountCents, isoDaysFromNow(-daysAgo)],
  );
}

async function seedException(orgId: string, type: string, severity = 'high'): Promise<void> {
  await query(
    `INSERT INTO exceptions (organization_id, type, severity, status, title)
     VALUES ($1, $2, $3, 'open', $4)`,
    [orgId, type, severity, `Test ${type} exception`],
  );
}

describe('operations intelligence', () => {
  let org: TestOrg;

  beforeEach(async () => {
    org = await registerOrg('intel');
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('daily summary computes loads, revenue, utilization, delayed, missing POD, aging, and exceptions from real rows', async () => {
    const truck1 = await seedTruck(org.organization_id, 'T-101');
    const truck2 = await seedTruck(org.organization_id, 'T-102');
    // Delivered today, 270,000c, assigned to truck 1, no POD document.
    await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0, truckId: truck1 });
    // In transit, delivery was yesterday: delayed by 1 day.
    await seedLoad(org.organization_id, { status: 'in_transit', pickupDays: -2, deliveryDays: -1 });
    // Invoice overdue 40 days, 100,000c, nothing paid.
    const loadId = await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: -45 });
    await seedInvoice(org.organization_id, loadId, {
      status: 'overdue',
      totalCents: 100_000,
      dueDays: -40,
    });
    await seedException(org.organization_id, 'missing_document', 'high');

    const res = await request(app)
      .get(`/v1/intelligence/daily-summary?date=${today()}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.computed_from).toBe('database');
    expect(data.loads.total).toBe(3);
    expect(data.loads.by_status.delivered).toBe(2);
    expect(data.loads.by_status.in_transit).toBe(1);
    // Only the load delivered today falls in today's period; the
    // load delivered 45 days ago is outside it.
    expect(data.revenue.delivered_loads.count).toBe(1);
    expect(data.revenue.delivered_loads.total_rate_cents).toBe(270_000);
    expect(data.utilization.total_trucks).toBe(2);
    expect(data.utilization.busy_trucks).toBe(1);
    expect(data.utilization.utilization_percent).toBe(50);
    expect(data.delayed_loads).toHaveLength(1);
    expect(data.delayed_loads[0].days_late).toBe(1);
    expect(data.missing_pod).toHaveLength(2);
    expect(data.outstanding_invoices.totals.invoices).toBe(1);
    expect(data.outstanding_invoices.totals.balance_cents).toBe(100_000);
    expect(data.outstanding_invoices.buckets['31_45'].count).toBe(1);
    expect(data.exceptions.open_total).toBe(1);
    expect(data.exceptions.by_type.missing_document).toBe(1);
  });

  it('revenue totals delivered loads, issued invoices, and received payments for the period', async () => {
    const loadId = await seedLoad(org.organization_id, {
      status: 'delivered',
      deliveryDays: 0,
      totalRateCents: 150_000,
    });
    const invoiceId = await seedInvoice(org.organization_id, loadId, {
      status: 'sent',
      totalCents: 150_000,
      dueDays: 30,
      issueDays: 0,
    });
    await seedPayment(org.organization_id, invoiceId, 60_000, 0);

    const res = await request(app)
      .get(`/v1/intelligence/revenue?start=${today()}&end=${today()}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.delivered_loads).toEqual({ count: 1, total_rate_cents: 150_000 });
    expect(res.body.data.invoices_issued).toEqual({ count: 1, total_cents: 150_000 });
    expect(res.body.data.payments_received).toEqual({ count: 1, amount_cents: 60_000 });
  });

  it('utilization is 0 with no trucks and 100 when every truck is busy', async () => {
    const empty = await request(app)
      .get(`/v1/intelligence/utilization?start=${today()}&end=${today()}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(empty.body.data).toEqual({ total_trucks: 0, busy_trucks: 0, utilization_percent: 0 });

    const truck = await seedTruck(org.organization_id, 'T-201');
    await seedLoad(org.organization_id, {
      status: 'in_transit',
      pickupDays: 0,
      deliveryDays: 2,
      truckId: truck,
    });
    const full = await request(app)
      .get(`/v1/intelligence/utilization?start=${today()}&end=${today()}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(full.body.data).toEqual({ total_trucks: 1, busy_trucks: 1, utilization_percent: 100 });
  });

  it('delayed loads exclude delivered loads and loads with no delivery date', async () => {
    await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: -3 });
    await seedLoad(org.organization_id, { status: 'in_transit', deliveryDays: null });
    await seedLoad(org.organization_id, { status: 'in_transit', deliveryDays: 5 });
    const delayedId = await seedLoad(org.organization_id, {
      status: 'picked_up',
      deliveryDays: -2,
    });

    const res = await request(app)
      .get('/v1/intelligence/delayed-loads')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].load_id).toBe(delayedId);
    expect(res.body.data[0].days_late).toBe(2);
  });

  it('missing POD excludes undelivered loads and loads with a POD document', async () => {
    await seedLoad(org.organization_id, { status: 'in_transit', deliveryDays: -1 });
    const withPod = await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0 });
    await query(
      `INSERT INTO documents
         (organization_id, type, original_filename, storage_key, mime_type, size_bytes,
          sha256, source, load_id, malware_scan_status)
       VALUES ($1, 'pod', 'pod.pdf', $2, 'application/pdf', 100, $3, 'upload', $4, 'clean')`,
      [org.organization_id, `upload/${randomUUID()}/pod.pdf`, randomUUID(), withPod],
    );
    const missingId = await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0 });

    const res = await request(app)
      .get('/v1/intelligence/missing-pod')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0].load_id).toBe(missingId);
  });

  it('outstanding invoices reuse the aging computation (buckets and totals)', async () => {
    const loadId = await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: -70 });
    await seedInvoice(org.organization_id, loadId, {
      status: 'overdue',
      totalCents: 80_000,
      dueDays: -65,
    });

    const res = await request(app)
      .get('/v1/intelligence/outstanding-invoices')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.totals.invoices).toBe(1);
    expect(res.body.data.totals.balance_cents).toBe(80_000);
    expect(res.body.data.buckets['61_plus'].count).toBe(1);
  });

  it('exceptions summary counts open exceptions by type and severity', async () => {
    await seedException(org.organization_id, 'rate_mismatch', 'medium');
    await seedException(org.organization_id, 'rate_mismatch', 'high');
    await seedException(org.organization_id, 'missing_document', 'low');
    await query(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, 'rate_mismatch', 'high', 'resolved', 'Resolved one')`,
      [org.organization_id],
    );

    const res = await request(app)
      .get('/v1/intelligence/exceptions-summary')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.open_total).toBe(3);
    expect(res.body.data.by_type).toEqual({ rate_mismatch: 2, missing_document: 1 });
    expect(res.body.data.by_severity).toEqual({ medium: 1, high: 1, low: 1 });
    expect(res.body.data.rows).toHaveLength(3);
  });

  it('generating a report stores a snapshot; regenerating the same period replaces it', async () => {
    const first = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'revenue', period_start: today(), period_end: today() });
    expect(first.status).toBe(201);
    expect(first.body.data.payload.delivered_loads.count).toBe(0);

    await seedLoad(org.organization_id, {
      status: 'delivered',
      deliveryDays: 0,
      totalRateCents: 99_000,
    });
    const second = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'revenue', period_start: today(), period_end: today() });
    expect(second.status).toBe(201);
    expect(second.body.data.id).toBe(first.body.data.id);
    expect(second.body.data.payload.delivered_loads.total_rate_cents).toBe(99_000);

    const listed = await request(app)
      .get('/v1/intelligence/reports?kind=revenue')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(listed.body.data).toHaveLength(1);
    const fetched = await request(app)
      .get(`/v1/intelligence/reports/${first.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(fetched.body.data.payload.delivered_loads.total_rate_cents).toBe(99_000);
  });

  it('report generation validates kind and period order', async () => {
    const badKind = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'not_a_kind', period_start: today(), period_end: today() });
    expect(badKind.status).toBe(400);
    const badPeriod = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ kind: 'revenue', period_start: today(), period_end: isoDaysFromNow(-1) });
    expect(badPeriod.status).toBe(400);
  });

  it('a Dispatcher can view intelligence but cannot generate; Office can generate', async () => {
    const dispatcher = await loginAs(org, 'Dispatcher');
    const view = await request(app)
      .get('/v1/intelligence/daily-summary')
      .set('Authorization', `Bearer ${dispatcher.token}`);
    expect(view.status).toBe(200);
    const generate = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${dispatcher.token}`)
      .send({ kind: 'revenue', period_start: today(), period_end: today() });
    expect(generate.status).toBe(403);

    const office = await loginAs(org, 'Office/AR Clerk');
    const officeGenerate = await request(app)
      .post('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${office.token}`)
      .send({ kind: 'revenue', period_start: today(), period_end: today() });
    expect(officeGenerate.status).toBe(201);
  });

  it('another tenant sees no intelligence data', async () => {
    await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0 });
    const other = await registerOrg('intel-other');
    const res = await request(app)
      .get('/v1/intelligence/daily-summary')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.loads.total).toBe(0);
    expect(res.body.data.revenue.delivered_loads.count).toBe(0);
    const reports = await request(app)
      .get('/v1/intelligence/reports')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(reports.body.data).toHaveLength(0);
  });
});
