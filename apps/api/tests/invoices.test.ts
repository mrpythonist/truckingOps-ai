import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import {
  app,
  closeTestResources,
  decideInvoiceApproval,
  loginWithMfaOnce,
  registerOrg,
  seedMatchedDoc,
  uniqueEmail,
  type TestOrg,
} from './helpers';
import { query, queryOne } from '../src/db';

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

interface SeededLoad {
  loadId: string;
  brokerId: string;
  customerId: string;
}

/** A delivered load with a current rate confirmation, ready to invoice. */
async function seedDeliveredLoad(
  orgId: string,
  loadNumber = `LD-${randomUUID().slice(0, 8)}`,
  withRateCon = true,
): Promise<SeededLoad> {
  const broker = await queryOne<{ id: string }>(
    `INSERT INTO brokers (organization_id, name, mc_number) VALUES ($1, 'ACME Freight Brokers LLC', 'MC-123456') RETURNING id`,
    [orgId],
  );
  const customer = await queryOne<{ id: string }>(
    `INSERT INTO customers (organization_id, name) VALUES ($1, 'Acme Distribution Inc') RETURNING id`,
    [orgId],
  );
  const load = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, broker_id, customer_id, load_number, status,
        line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
        currency, payment_terms_days, idempotency_key)
     VALUES ($1, $2, $3, $4, 'delivered', 245000, 15000, 10000, 270000, 'USD', 30, $5)
     RETURNING id`,
    [orgId, broker!.id, customer!.id, loadNumber, `load-${randomUUID()}`],
  );
  if (withRateCon) {
    await query(
      `INSERT INTO rate_confirmations
         (organization_id, load_id, broker_id, rate_con_number, line_haul_cents,
          fuel_surcharge_cents, accessorial_cents, total_rate_cents, currency,
          payment_terms_days, billing_email, version, is_current)
       VALUES ($1, $2, $3, 'RC-1001', 245000, 15000, 10000, 270000, 'USD', 30,
               'billing@acme-broker.example', 1, TRUE)`,
      [orgId, load!.id, broker!.id],
    );
  }
  return { loadId: load!.id, brokerId: broker!.id, customerId: customer!.id };
}

async function createInvoice(org: TestOrg, loadId: string, body: Record<string, unknown> = {}) {
  return request(app)
    .post('/v1/invoices')
    .set('Authorization', `Bearer ${org.access_token}`)
    .send({ load_id: loadId, ...body });
}

describe('invoice management', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('creates a draft invoice from a delivered load with rate-con totals', async () => {
    const org = await registerOrg('inv-create');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const res = await createInvoice(org, loadId);
    expect(res.status).toBe(201);
    const data = res.body.data;
    expect(data.invoice_number).toBe('INV-000001');
    expect(data.status).toBe('draft');
    expect(data.line_haul_cents).toBe(245000);
    expect(data.fuel_surcharge_cents).toBe(15000);
    expect(data.accessorial_cents).toBe(10000);
    expect(data.total_cents).toBe(270000);
    expect(data.currency).toBe('USD');
    expect(data.line_items).toHaveLength(3);
    expect(data.line_items[0].category).toBe('line_haul');
    expect(data.line_items[0].amount_cents).toBe(245000);
    // Issue today, due in 30 days (payment terms from the rate confirmation).
    const issue = new Date(`${data.issue_date}T00:00:00Z`);
    const due = new Date(`${data.due_date}T00:00:00Z`);
    expect(Math.round((due.getTime() - issue.getTime()) / 86400000)).toBe(30);
    expect(data.amount_paid_cents).toBe(0);
    expect(data.balance_cents).toBe(270000);
    expect(data.history).toHaveLength(1);
    expect(data.history[0].action).toBe('created');
    // The load is now invoiced.
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('invoiced');
  });

  it('numbers invoices sequentially per organization', async () => {
    const orgA = await registerOrg('inv-seq-a');
    const orgB = await registerOrg('inv-seq-b');
    const first = await seedDeliveredLoad(orgA.organization_id);
    const second = await seedDeliveredLoad(orgA.organization_id);
    const other = await seedDeliveredLoad(orgB.organization_id);
    const r1 = await createInvoice(orgA, first.loadId);
    const r2 = await createInvoice(orgA, second.loadId);
    const r3 = await createInvoice(orgB, other.loadId);
    expect(r1.body.data.invoice_number).toBe('INV-000001');
    expect(r2.body.data.invoice_number).toBe('INV-000002');
    expect(r3.body.data.invoice_number).toBe('INV-000001');
  });

  it('rejects a second active invoice for the same load', async () => {
    const org = await registerOrg('inv-dup');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const first = await createInvoice(org, loadId);
    expect(first.status).toBe(201);
    const second = await createInvoice(org, loadId);
    expect(second.status).toBe(409);
  });

  it('rejects invoicing a load that is not delivered', async () => {
    const org = await registerOrg('inv-notdelivered');
    const load = await queryOne<{ id: string }>(
      `INSERT INTO loads (organization_id, load_number, status, idempotency_key)
       VALUES ($1, 'LD-DRAFT', 'draft', $2) RETURNING id`,
      [org.organization_id, `load-${randomUUID()}`],
    );
    const res = await createInvoice(org, load!.id);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('delivered');
  });

  it('rejects invoicing a delivered load with no current rate confirmation', async () => {
    const org = await registerOrg('inv-norc');
    const { loadId } = await seedDeliveredLoad(org.organization_id, undefined, false);
    const res = await createInvoice(org, loadId);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain('rate confirmation');
  });

  it('edits a draft invoice and recomputes totals; refuses edits after approval', async () => {
    const org = await registerOrg('inv-edit');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    const edited = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul — load', category: 'line_haul', amount_cents: 240000 },
          { description: 'Detention (2h)', category: 'detention', amount_cents: 15000 },
          { description: 'Lumper fee', category: 'lumper', amount_cents: 20000 },
          { description: 'Detention deduction', category: 'other', amount_cents: -5000 },
        ],
      });
    expect(edited.status).toBe(200);
    expect(edited.body.data.total_cents).toBe(270000);
    expect(edited.body.data.line_haul_cents).toBe(240000);
    expect(edited.body.data.accessorial_cents).toBe(30000);
    expect(edited.body.data.history).toHaveLength(2);
    // A negative total is refused.
    const bad = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul', category: 'line_haul', amount_cents: 1000 },
          { description: 'Huge deduction', category: 'other', amount_cents: -5000 },
        ],
      });
    expect(bad.status).toBe(400);
    // Restore the rate-con items so the packet verifies, then submit and
    // approve through the approval center (v0.6.3); editing is then refused.
    const restored = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({
        line_items: [
          { description: 'Line haul — load', category: 'line_haul', amount_cents: 245000 },
          { description: 'Fuel surcharge', category: 'fuel_surcharge', amount_cents: 15000 },
          { description: 'Accessorials', category: 'other', amount_cents: 10000 },
        ],
      });
    expect(restored.status).toBe(200);
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    await request(app)
      .post(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const submitted = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(submitted.status).toBe(200);
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await decideInvoiceApproval(mfaToken, id, 'approved');
    expect(decided.status).toBe(200);
    const afterApprove = await request(app)
      .patch(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ issue_date: '2026-12-01' });
    expect(afterApprove.status).toBe(409);
  });

  it('moves a draft through submit-for-approval, approval, return-to-draft and void', async () => {
    const org = await registerOrg('inv-flow');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    // A direct approve is refused: approval goes through the center.
    const early = await request(app)
      .post(`/v1/invoices/${id}/approve`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(early.status).toBe(409);
    expect(early.body.error.message).toContain('approval center');
    // Build the packet so submit-for-approval passes its gates.
    await seedMatchedDoc(org.organization_id, loadId, 'pod');
    await seedMatchedDoc(org.organization_id, loadId, 'bol');
    await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    await request(app)
      .post(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const submitted = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Ready for review' });
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.status).toBe('pending_approval');
    const returned = await request(app)
      .post(`/v1/invoices/${id}/return-to-draft`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Fix the detention line' });
    expect(returned.status).toBe(200);
    expect(returned.body.data.status).toBe('draft');
    await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await decideInvoiceApproval(mfaToken, id, 'approved');
    expect(decided.status).toBe(200);
    const approved = await request(app)
      .get(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(approved.body.data.status).toBe('approved');
    expect(approved.body.data.approved_by).toBe(org.user_id);
    // Voiding returns the load to delivered so it can be re-invoiced.
    const voided = await request(app)
      .post(`/v1/invoices/${id}/void`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Wrong broker' });
    expect(voided.status).toBe(200);
    expect(voided.body.data.status).toBe('void');
    const load = await queryOne<{ status: string }>(`SELECT status FROM loads WHERE id = $1`, [
      loadId,
    ]);
    expect(load!.status).toBe('delivered');
    const recreated = await createInvoice(org, loadId);
    expect(recreated.status).toBe(201);
    expect(recreated.body.data.invoice_number).toBe('INV-000002');
    // History is append-only at the database level.
    const history = await queryOne<{ id: string }>(
      `SELECT id FROM invoice_history WHERE invoice_id = $1 ORDER BY created_at LIMIT 1`,
      [id],
    );
    await expect(
      query(`UPDATE invoice_history SET note = 'tampered' WHERE id = $1`, [history!.id]),
    ).rejects.toThrow(/append-only/);
  });

  it('enforces invoice permissions by role and tenant isolation', async () => {
    const orgA = await registerOrg('inv-perm-a');
    const orgB = await registerOrg('inv-perm-b');
    const { loadId } = await seedDeliveredLoad(orgA.organization_id);
    const dispatcher = await loginAs(orgA, 'Dispatcher');
    const clerk = await loginAs(orgA, 'Office/AR Clerk');
    // Dispatcher cannot create.
    const denied = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ load_id: loadId });
    expect(denied.status).toBe(403);
    // Office/AR Clerk can create and approve.
    const created = await request(app)
      .post('/v1/invoices')
      .set('Authorization', `Bearer ${clerk}`)
      .send({ load_id: loadId });
    expect(created.status).toBe(201);
    const id = created.body.data.id as string;
    // Dispatcher cannot approve: the direct endpoint needs invoices:approve.
    await seedMatchedDoc(orgA.organization_id, loadId, 'pod');
    await seedMatchedDoc(orgA.organization_id, loadId, 'bol');
    await request(app)
      .post(`/v1/invoices/${id}/rate-check`)
      .set('Authorization', `Bearer ${clerk}`)
      .send({});
    await request(app)
      .post(`/v1/invoices/${id}/readiness`)
      .set('Authorization', `Bearer ${clerk}`)
      .send({});
    const submitted = await request(app)
      .post(`/v1/invoices/${id}/submit-for-approval`)
      .set('Authorization', `Bearer ${clerk}`)
      .send({});
    expect(submitted.status).toBe(200);
    const approveDenied = await request(app)
      .post(`/v1/invoices/${id}/approve`)
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({});
    expect(approveDenied.status).toBe(403);
    // A Dispatcher may view the invoice but sees no payment detail.
    const asDispatcher = await request(app)
      .get(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${dispatcher}`);
    expect(asDispatcher.status).toBe(200);
    expect(asDispatcher.body.data.payments).toEqual([]);
    expect(asDispatcher.body.data.amount_paid_cents).toBeNull();
    expect(asDispatcher.body.data.balance_cents).toBeNull();
    // Another tenant sees 404 everywhere.
    const cross = await request(app)
      .get(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(cross.status).toBe(404);
    const crossList = await request(app)
      .get('/v1/invoices')
      .set('Authorization', `Bearer ${orgB.access_token}`);
    expect(crossList.status).toBe(200);
    expect(crossList.body.data).toEqual([]);
  });

  it('records payments and marks the invoice paid in full', async () => {
    const org = await registerOrg('inv-pay');
    const { loadId } = await seedDeliveredLoad(org.organization_id);
    const created = await createInvoice(org, loadId);
    const id = created.body.data.id as string;
    // Payments are refused while the invoice is still a draft.
    const early = await request(app)
      .post(`/v1/invoices/${id}/payments`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ amount_cents: 1000 });
    expect(early.status).toBe(409);
    // Seed the state the submission step produces (v0.6.5 wires it for real).
    await query(`UPDATE invoices SET status = 'sent' WHERE id = $1`, [id]);
    const partial = await request(app)
      .post(`/v1/invoices/${id}/payments`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ amount_cents: 200000, method: 'ach', reference: 'ACH-1' });
    expect(partial.status).toBe(201);
    expect(partial.body.data.invoice.status).toBe('sent');
    const detail = await request(app)
      .get(`/v1/invoices/${id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(detail.body.data.amount_paid_cents).toBe(200000);
    expect(detail.body.data.balance_cents).toBe(70000);
    const full = await request(app)
      .post(`/v1/invoices/${id}/payments`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ amount_cents: 70000, method: 'check', reference: 'CHK-9' });
    expect(full.status).toBe(201);
    expect(full.body.data.invoice.status).toBe('paid');
    const history = await request(app)
      .get(`/v1/invoices/${id}/history`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(history.body.data.some((h: { to_status: string }) => h.to_status === 'paid')).toBe(true);
  });

  it('sweeps sent invoices to due and overdue by due date', async () => {
    const org = await registerOrg('inv-sweep');
    const first = await seedDeliveredLoad(org.organization_id);
    const second = await seedDeliveredLoad(org.organization_id);
    const r1 = await createInvoice(org, first.loadId);
    const r2 = await createInvoice(org, second.loadId);
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    await query(`UPDATE invoices SET status = 'sent', due_date = $2 WHERE id = $1`, [
      r1.body.data.id,
      today,
    ]);
    await query(`UPDATE invoices SET status = 'sent', due_date = $2 WHERE id = $1`, [
      r2.body.data.id,
      yesterday,
    ]);
    const swept = await request(app)
      .post('/v1/invoices/sweep-overdue')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(swept.status).toBe(200);
    expect(swept.body.data).toEqual({ moved_to_due: 1, moved_to_overdue: 1 });
    const d1 = await request(app)
      .get(`/v1/invoices/${r1.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(d1.body.data.status).toBe('due');
    const d2 = await request(app)
      .get(`/v1/invoices/${r2.body.data.id}`)
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(d2.body.data.status).toBe('overdue');
    expect(d2.body.data.is_overdue).toBe(true);
  });
});
