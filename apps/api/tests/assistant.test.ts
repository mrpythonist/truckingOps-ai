/**
 * Natural language operations assistant tests (v0.8.3).
 *
 * The assistant is deterministic: questions match an allowlisted
 * intent catalog, answers come from real rows on the test database.
 * No model is involved, so every assertion below is about the parser,
 * the permission gates, the citations, and the audit log.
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

async function seedLoad(
  orgId: string,
  overrides: { status?: string; deliveryDays?: number | null; loadNumber?: string } = {},
): Promise<{ id: string; loadNumber: string }> {
  const delivery =
    overrides.deliveryDays === null
      ? null
      : new Date(Date.now() + (overrides.deliveryDays ?? 0) * 86_400_000).toISOString();
  const loadNumber = overrides.loadNumber ?? `LD-${randomUUID().slice(0, 8)}`;
  const row = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, load_number, status, delivery_date, total_rate_cents, idempotency_key)
     VALUES ($1, $2, $3, $4, 270000, $5) RETURNING id`,
    [orgId, loadNumber, overrides.status ?? 'delivered', delivery, `load-${randomUUID()}`],
  );
  return { id: row!.id, loadNumber };
}

async function seedOverdueInvoice(orgId: string, loadId: string): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO invoices
       (organization_id, load_id, invoice_number, status, line_haul_cents,
        total_cents, issue_date, due_date, idempotency_key)
     VALUES ($1, $2, $3, 'overdue', 100000, 100000, $4, $5, $6) RETURNING id`,
    [
      orgId,
      loadId,
      `INV-${randomUUID().slice(0, 8)}`,
      isoDaysFromNow(-40),
      isoDaysFromNow(-40),
      `inv-${randomUUID()}`,
    ],
  );
  return row!.id;
}

async function seedDriver(orgId: string, cdlDays: number | null): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO drivers
       (organization_id, first_name, last_name, cdl_number, cdl_expiry, medical_cert_expiry)
     VALUES ($1, 'Test', 'Driver', 'CDL-1', $2, $3) RETURNING id`,
    [orgId, cdlDays === null ? null : isoDaysFromNow(cdlDays), isoDaysFromNow(200)],
  );
  return row!.id;
}

async function ask(org: TestOrg, question: string, token?: string) {
  return request(app)
    .post('/v1/assistant/ask')
    .set('Authorization', `Bearer ${token ?? org.access_token}`)
    .send({ question });
}

describe('operations assistant', () => {
  let org: TestOrg;

  beforeEach(async () => {
    org = await registerOrg('asst');
  });

  afterAll(async () => {
    await closeTestResources();
  });

  it('answers overdue invoices from real rows, with citations', async () => {
    const { id: loadId } = await seedLoad(org.organization_id, {
      status: 'delivered',
      deliveryDays: -45,
    });
    const invoiceId = await seedOverdueInvoice(org.organization_id, loadId);

    const res = await ask(org, 'Which invoices are overdue?');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('answered');
    expect(res.body.data.intent).toBe('overdue_invoices');
    expect(res.body.data.answer.count).toBe(1);
    expect(res.body.data.answer.total_balance_cents).toBe(100_000);
    expect(res.body.data.citations).toEqual([{ source_table: 'invoices', row_id: invoiceId }]);
  });

  it('answers outstanding balance with bucket totals', async () => {
    const { id: loadId } = await seedLoad(org.organization_id, {
      status: 'delivered',
      deliveryDays: -45,
    });
    await seedOverdueInvoice(org.organization_id, loadId);

    const res = await ask(org, 'How much is outstanding?');
    expect(res.body.data.status).toBe('answered');
    expect(res.body.data.intent).toBe('outstanding_balance');
    expect(res.body.data.answer.balance_cents).toBe(100_000);
    expect(res.body.data.answer.buckets['31_45'].count).toBe(1);
  });

  it('answers delayed loads and missing PODs from real rows', async () => {
    await seedLoad(org.organization_id, { status: 'in_transit', deliveryDays: -2 });
    const delayed = await ask(org, 'Which loads are delayed?');
    expect(delayed.body.data.status).toBe('answered');
    expect(delayed.body.data.intent).toBe('delayed_loads');
    expect(delayed.body.data.answer.count).toBe(1);
    expect(delayed.body.data.citations[0].source_table).toBe('loads');

    await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0 });
    const missing = await ask(org, 'Which loads are missing a POD?');
    expect(missing.body.data.status).toBe('answered');
    expect(missing.body.data.intent).toBe('missing_pod');
    expect(missing.body.data.answer.count).toBe(1);
  });

  it('answers load status by load number, and says so when the load is not found', async () => {
    const { loadNumber } = await seedLoad(org.organization_id, {
      status: 'in_transit',
      deliveryDays: 2,
      loadNumber: 'LD-TEST1234',
    });
    const found = await ask(org, `What is the status of load ${loadNumber}?`);
    expect(found.body.data.status).toBe('answered');
    expect(found.body.data.intent).toBe('load_status');
    expect(found.body.data.answer.found).toBe(true);
    expect(found.body.data.answer.status).toBe('in_transit');
    expect(found.body.data.citations).toHaveLength(1);

    const missing = await ask(org, 'What is the status of load LD-NOPE9999?');
    expect(missing.body.data.status).toBe('answered');
    expect(missing.body.data.answer.found).toBe(false);
    expect(missing.body.data.citations).toHaveLength(0);
  });

  it('answers revenue and utilization for today', async () => {
    await seedLoad(org.organization_id, { status: 'delivered', deliveryDays: 0 });
    const revenue = await ask(org, 'How much revenue did we make today?');
    expect(revenue.body.data.status).toBe('answered');
    expect(revenue.body.data.intent).toBe('revenue_summary');
    expect(revenue.body.data.answer.delivered_loads.count).toBe(1);
    expect(revenue.body.data.answer.delivered_loads.total_rate_cents).toBe(270_000);

    const util = await ask(org, 'How busy are our trucks?');
    expect(util.body.data.status).toBe('answered');
    expect(util.body.data.intent).toBe('truck_utilization');
    expect(util.body.data.answer.total_trucks).toBe(0);
    expect(util.body.data.answer.utilization_percent).toBe(0);
  });

  it('answers driver documents from real CDL expiries', async () => {
    const driverId = await seedDriver(org.organization_id, 10);
    await seedDriver(org.organization_id, 200);

    const res = await ask(org, 'Which drivers have expiring CDLs?');
    expect(res.body.data.status).toBe('answered');
    expect(res.body.data.intent).toBe('driver_documents');
    expect(res.body.data.answer.count).toBe(1);
    expect(res.body.data.citations).toEqual([{ source_table: 'drivers', row_id: driverId }]);
  });

  it('answers exceptions summary from real open exceptions', async () => {
    await query(
      `INSERT INTO exceptions (organization_id, type, severity, status, title)
       VALUES ($1, 'rate_mismatch', 'high', 'open', 'Test exception')`,
      [org.organization_id],
    );
    const res = await ask(org, 'What exceptions are open?');
    expect(res.body.data.status).toBe('answered');
    expect(res.body.data.intent).toBe('exceptions_summary');
    expect(res.body.data.answer.open_total).toBe(1);
    expect(res.body.data.answer.by_type.rate_mismatch).toBe(1);
  });

  it('returns unsupported for questions outside the catalog, and logs them', async () => {
    const res = await ask(org, 'What is the meaning of life?');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('unsupported');
    expect(res.body.data.intent).toBeNull();
    expect(res.body.data.answer).toBeNull();

    const history = await request(app)
      .get('/v1/assistant/history')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data.some((row: { status: string }) => row.status === 'unsupported')).toBe(
      true,
    );
  });

  it('refuses SQL-injection-looking input as unsupported and never executes it', async () => {
    const res = await ask(org, "'; DROP TABLE invoices; --");
    expect(res.body.data.status).toBe('unsupported');
    expect(res.body.data.intent).toBeNull();
    // The table is still there: the ask endpoint list still works.
    const supported = await request(app)
      .get('/v1/assistant/supported')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(supported.status).toBe(200);

    const union = await ask(org, 'overdue invoices UNION SELECT * FROM users');
    expect(union.body.data.status).toBe('unsupported');
  });

  it('rejects invoice questions from a role without invoices:view', async () => {
    // Safety has compliance:view but no invoices:view (migration 025
    // granted invoices:view to the Dispatcher, so the Dispatcher is
    // not a valid negative case here).
    const safety = await loginAs(org, 'Safety');
    const res = await ask(org, 'Which invoices are overdue?', safety.token);
    expect(res.body.data.status).toBe('rejected');
    expect(res.body.data.intent).toBe('overdue_invoices');
    expect(res.body.data.reason).toContain('invoices:view');
    expect(res.body.data.answer).toBeNull();

    // The same role CAN ask about driver documents (compliance:view).
    await seedDriver(org.organization_id, 10);
    const ok = await ask(org, 'Which drivers have expiring CDLs?', safety.token);
    expect(ok.body.data.status).toBe('answered');
  });

  it('lists supported questions and the question history', async () => {
    const supported = await request(app)
      .get('/v1/assistant/supported')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(supported.status).toBe(200);
    expect(supported.body.data).toHaveLength(10);
    expect(supported.body.data.map((row: { intent: string }) => row.intent)).toContain(
      'load_status',
    );

    await ask(org, 'Which loads are delayed?');
    const history = await request(app)
      .get('/v1/assistant/history')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].question).toBe('Which loads are delayed?');
    expect(history.body.data[0].intent).toBe('delayed_loads');
  });

  it('another tenant never sees your data or your history', async () => {
    const { id: loadId } = await seedLoad(org.organization_id, {
      status: 'delivered',
      deliveryDays: -45,
    });
    await seedOverdueInvoice(org.organization_id, loadId);
    const other = await registerOrg('asst-other');

    const res = await ask(other, 'Which invoices are overdue?');
    expect(res.body.data.status).toBe('answered');
    expect(res.body.data.answer.count).toBe(0);
    const history = await request(app)
      .get('/v1/assistant/history')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(history.body.data).toHaveLength(1);
    expect(history.body.data[0].answer.count).toBe(0);
  });
});
