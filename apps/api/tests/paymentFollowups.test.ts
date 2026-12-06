import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app, closeTestResources } from './helpers';
import {
  loginWithMfaOnce,
  makeReadyInvoice,
  registerOrg,
  seedDeliveredLoad,
  uniqueEmail,
  type TestOrg,
} from './helpers';
import { query, queryOne } from '../src/db';

/**
 * Payment follow-up tests (v0.8.0).
 *
 * Aging is computed from real due dates and received payments on the
 * test database; nothing here is a mock of the aging math. Dates are
 * relative to today so the buckets are stable whenever the suite runs.
 */

function isoDaysAgo(days: number): string {
  const d = new Date();
  d.setDate(d.getDate() - days);
  return d.toISOString().slice(0, 10);
}

/**
 * A sent invoice whose due date is `daysOverdue` days in the past
 * (negative = not yet due), with an optional received payment.
 * Total is 270000 (from seedDeliveredLoad); billing email is
 * billing@acme-broker.example (from the rate confirmation).
 */
async function seedSentInvoice(
  org: TestOrg,
  daysOverdue: number | null,
  paidCents = 0,
): Promise<string> {
  const { loadId } = await seedDeliveredLoad(org.organization_id);
  const invoiceId = await makeReadyInvoice(org, loadId);
  await query(
    `UPDATE invoices
     SET status = 'sent', issue_date = CURRENT_DATE - 40, due_date = $2
     WHERE id = $1`,
    [invoiceId, daysOverdue === null ? null : isoDaysAgo(daysOverdue)],
  );
  if (paidCents > 0) {
    await query(
      `INSERT INTO payments (organization_id, invoice_id, amount_cents, currency,
          payment_date, method, status)
       VALUES ($1, $2, $3, 'USD', CURRENT_DATE, 'ach', 'received')`,
      [org.organization_id, invoiceId, paidCents],
    );
  }
  return invoiceId;
}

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

describe('payment follow-ups', () => {
  afterAll(async () => {
    await closeTestResources();
  });

  it('AR aging puts invoices in the right buckets from real due dates and payments', async () => {
    const org = await registerOrg('pay-aging');
    await seedSentInvoice(org, 10, 70000); // 0-30, balance 200000
    await seedSentInvoice(org, 40); // 31-45, balance 270000
    await seedSentInvoice(org, 50); // 46-60, balance 270000
    await seedSentInvoice(org, 70); // 60+, balance 270000
    await seedSentInvoice(org, -5); // not yet due
    await seedSentInvoice(org, null); // no due date: unaged
    const paidInFull = await seedSentInvoice(org, 20, 270000); // balance 0: excluded
    void paidInFull;

    const res = await request(app)
      .get('/v1/payments/ar-aging')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    const report = res.body.data;
    expect(report.buckets['0_30']).toEqual({ count: 1, balance_cents: 200000 });
    expect(report.buckets['31_45']).toEqual({ count: 1, balance_cents: 270000 });
    expect(report.buckets['46_60']).toEqual({ count: 1, balance_cents: 270000 });
    expect(report.buckets['61_plus']).toEqual({ count: 1, balance_cents: 270000 });
    expect(report.buckets.not_due).toEqual({ count: 1, balance_cents: 270000 });
    expect(report.buckets.unaged).toEqual({ count: 1, balance_cents: 270000 });
    expect(report.totals).toEqual({ invoices: 6, balance_cents: 1550000 });
    // The fully paid invoice is not in the report at all.
    expect(report.invoices.some((r: { invoice_id: string }) => r.invoice_id === paidInFull)).toBe(
      false,
    );
  });

  it('the overdue list is most overdue first and excludes not-due and paid invoices', async () => {
    const org = await registerOrg('pay-overdue');
    const oldest = await seedSentInvoice(org, 70);
    await seedSentInvoice(org, 10);
    await seedSentInvoice(org, -5);
    const res = await request(app)
      .get('/v1/payments/overdue')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.data[0].invoice_id).toBe(oldest);
    expect(res.body.data[0].days_overdue).toBe(70);
    expect(res.body.data[0].bucket).toBe('61_plus');
  });

  it('a draft is built from real invoice facts and never invents them', async () => {
    const org = await registerOrg('pay-draft');
    const invoiceId = await seedSentInvoice(org, 10, 70000);
    const res = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder', scheduled_for: isoDaysAgo(0) });
    expect(res.status).toBe(201);
    const draft = res.body.data;
    expect(draft.status).toBe('draft');
    expect(draft.recipient).toBe('billing@acme-broker.example');
    expect(draft.subject).toContain('USD 2000.00');
    expect(draft.subject).toContain('10 days overdue');
    expect(draft.body_text).toContain('Balance due: USD 2000.00');
    expect(draft.body_text).toContain('Paid to date: USD 700.00');
    expect(draft.body_text).toContain(`Due date: ${isoDaysAgo(10)}`);
    expect(draft.body_text).toContain('load LD-');
  });

  it('a second open follow-up of the same kind is refused', async () => {
    const org = await registerOrg('pay-dupe');
    const invoiceId = await seedSentInvoice(org, 10);
    const first = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    expect(first.status).toBe(201);
    const second = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    expect(second.status).toBe(409);
    // A different kind for the same invoice is fine.
    const other = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'second_notice' });
    expect(other.status).toBe(201);
  });

  it('a draft is refused without a due date, without a balance, or without a billing email', async () => {
    const org = await registerOrg('pay-refusals');
    const noDue = await seedSentInvoice(org, null);
    const resNoDue = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: noDue, kind: 'reminder' });
    expect(resNoDue.status).toBe(409);
    const noBalance = await seedSentInvoice(org, 10, 270000);
    const resNoBalance = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: noBalance, kind: 'reminder' });
    expect(resNoBalance.status).toBe(409);
    const noEmail = await seedSentInvoice(org, 10);
    await query(
      `UPDATE rate_confirmations SET billing_email = NULL
       WHERE load_id IN (SELECT load_id FROM invoices WHERE id = $1)`,
      [noEmail],
    );
    const resNoEmail = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: noEmail, kind: 'reminder' });
    expect(resNoEmail.status).toBe(409);
  });

  it('a draft is refused for an invoice that is not yet due', async () => {
    const org = await registerOrg('pay-notdue');
    const invoiceId = await seedSentInvoice(org, -5);
    const res = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    expect(res.status).toBe(409);
  });

  it('approval logs the follow-up through the log-mode mailer; rejection rejects it', async () => {
    const org = await registerOrg('pay-approve');
    const invoiceId = await seedSentInvoice(org, 10);
    const draft = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    const requested = await request(app)
      .post(`/v1/payments/followups/${draft.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(requested.status).toBe(200);
    expect(requested.body.data.status).toBe('pending_approval');
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const decided = await request(app)
      .post(`/v1/approvals/${requested.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'approved' });
    expect(decided.status).toBe(200);
    expect(decided.body.data.followup_execution.status).toBe('logged');
    expect(decided.body.data.followup_execution.transport).toBe('log');
    expect(decided.body.data.followup_execution.recipient).toBe('billing@acme-broker.example');
    const row = await queryOne<{ status: string }>(
      `SELECT status FROM payment_followups WHERE id = $1`,
      [draft.body.data.id],
    );
    expect(row!.status).toBe('logged');

    // A second follow-up, rejected in the center.
    const draft2 = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'second_notice' });
    const requested2 = await request(app)
      .post(`/v1/payments/followups/${draft2.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const rejected = await request(app)
      .post(`/v1/approvals/${requested2.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'rejected', note: 'Wrong amount.' });
    expect(rejected.status).toBe(200);
    const row2 = await queryOne<{ status: string }>(
      `SELECT status FROM payment_followups WHERE id = $1`,
      [draft2.body.data.id],
    );
    expect(row2!.status).toBe('rejected');
    const exception = await queryOne<{ id: string }>(
      `SELECT id FROM exceptions WHERE organization_id = $1 AND invoice_id = $2 AND type = 'approval_rejected'`,
      [org.organization_id, invoiceId],
    );
    expect(exception).not.toBeNull();
  });

  it('an edited decision on a follow-up approval is refused', async () => {
    const org = await registerOrg('pay-edited');
    const invoiceId = await seedSentInvoice(org, 10);
    const draft = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    const requested = await request(app)
      .post(`/v1/payments/followups/${draft.body.data.id}/request-approval`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    const mfaToken = await loginWithMfaOnce(org.access_token, org.email, org.password);
    const res = await request(app)
      .post(`/v1/approvals/${requested.body.data.approval_id}/decide`)
      .set('Authorization', `Bearer ${mfaToken}`)
      .send({ decision: 'edited', edits: { subject: 'Changed' } });
    expect(res.status).toBe(400);
  });

  it('dispute escalation moves the invoice to disputed and opens a payment_dispute exception', async () => {
    const org = await registerOrg('pay-dispute');
    const invoiceId = await seedSentInvoice(org, 45);
    const draft = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    const res = await request(app)
      .post(`/v1/payments/followups/${draft.body.data.id}/escalate-dispute`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ note: 'Broker claims the rate was 240000, not 270000.' });
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('escalated');
    expect(res.body.data.exception_id).toBeTruthy();
    const invoice = await queryOne<{ status: string }>(
      `SELECT status FROM invoices WHERE id = $1`,
      [invoiceId],
    );
    expect(invoice!.status).toBe('disputed');
    const exception = await queryOne<{ type: string; severity: string }>(
      `SELECT type, severity FROM exceptions WHERE id = $1`,
      [res.body.data.exception_id],
    );
    expect(exception).toEqual({ type: 'payment_dispute', severity: 'high' });
  });

  it('scheduled drafts appear in the due list until cancelled', async () => {
    const org = await registerOrg('pay-due');
    const invoiceId = await seedSentInvoice(org, 10);
    const draft = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({ invoice_id: invoiceId, kind: 'reminder', scheduled_for: isoDaysAgo(0) });
    const due = await request(app)
      .get('/v1/payments/followups/due')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(due.body.data.some((f: { id: string }) => f.id === draft.body.data.id)).toBe(true);
    const cancelled = await request(app)
      .post(`/v1/payments/followups/${draft.body.data.id}/cancel`)
      .set('Authorization', `Bearer ${org.access_token}`)
      .send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.data.status).toBe('cancelled');
    const dueAfter = await request(app)
      .get('/v1/payments/followups/due')
      .set('Authorization', `Bearer ${org.access_token}`);
    expect(dueAfter.body.data.some((f: { id: string }) => f.id === draft.body.data.id)).toBe(false);
  });

  it('a Dispatcher cannot prepare follow-ups and another tenant sees nothing', async () => {
    const org = await registerOrg('pay-perms');
    const invoiceId = await seedSentInvoice(org, 10);
    const dispatcher = await loginAs(org, 'Dispatcher');
    const forbidden = await request(app)
      .post('/v1/payments/followups')
      .set('Authorization', `Bearer ${dispatcher}`)
      .send({ invoice_id: invoiceId, kind: 'reminder' });
    expect(forbidden.status).toBe(403);
    // A Dispatcher has no payment detail (migration 001): the aging
    // report is refused too.
    const view = await request(app)
      .get('/v1/payments/ar-aging')
      .set('Authorization', `Bearer ${dispatcher}`);
    expect(view.status).toBe(403);
    // Another tenant gets 404 on the follow-up and the invoice.
    const other = await registerOrg('pay-other');
    const cross = await request(app)
      .get(`/v1/payments/followups?invoice_id=${invoiceId}`)
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(cross.status).toBe(200);
    expect(cross.body.data).toHaveLength(0);
    const crossAging = await request(app)
      .get('/v1/payments/ar-aging')
      .set('Authorization', `Bearer ${other.access_token}`);
    expect(crossAging.body.data.totals.invoices).toBe(0);
  });
});
