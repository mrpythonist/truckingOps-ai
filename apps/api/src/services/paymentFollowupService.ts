import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { sendEmail } from './emailService';
import { transitionInvoice } from './invoiceService';

/**
 * Payment Follow-up Agent (v0.8.0, Agent I): invoice aging,
 * outstanding-payment tracking, overdue identification, payment-reminder
 * preparation, follow-up scheduling, dispute escalation, AR reporting.
 *
 * Rules (mirrored in apps/agents/payment_followup/aging.py):
 * - Aging is computed from real data only: invoice due_date, total_cents,
 *   and received payments. Balance due = total minus received payments.
 *   An invoice with no due date is reported as `unaged`, never placed in
 *   an overdue bucket. An invoice with zero balance due is never overdue.
 * - Aging buckets (days overdue): 0-30, 31-45, 46-60, and 60+ (more than
 *   60 days overdue). Invoices not yet due are `not_due`, never inside an
 *   overdue bucket.
 * - A follow-up is a DRAFT until a human approves it in the Approval
 *   Center (subject_type 'payment_followup', MFA step-up). Approval
 *   executes the send through the log-mode mailer; nothing is actually
 *   sent. `edited` decisions are refused: the draft is text the platform
 *   generated from invoice facts, and an edit stored on the approval
 *   would never reach the follow-up.
 * - A follow-up is built only from invoice facts. No due date, no
 *   balance due, or no billing email on file is a 409 — the draft must
 *   never invent a date, an amount, or a recipient.
 * - One open follow-up per invoice and kind: preparing the same reminder
 *   twice is refused (409) instead of creating a duplicate.
 * - Dispute escalation moves the invoice to 'disputed' (via the invoice
 *   status machine) and opens a 'payment_dispute' exception linked to
 *   the invoice. The follow-up itself becomes 'escalated'.
 */

export type FollowupKind = 'reminder' | 'second_notice' | 'final_notice' | 'dispute_notice';

export type FollowupStatus =
  'draft' | 'pending_approval' | 'approved' | 'logged' | 'rejected' | 'cancelled' | 'escalated';

export interface PaymentFollowupRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  load_id: string | null;
  kind: FollowupKind;
  status: FollowupStatus;
  recipient: string;
  subject: string;
  body_text: string;
  scheduled_for: string | null;
  approval_id: string | null;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: string | null;
  logged_at: string | null;
  created_at: string;
  updated_at: string;
}

const FOLLOWUP_COLUMNS = `id, organization_id, invoice_id, load_id, kind, status,
  recipient, subject, body_text, scheduled_for, approval_id, requested_by,
  decided_by, decided_at, logged_at, created_at, updated_at`;

export function serializeFollowup(row: PaymentFollowupRow): Record<string, unknown> {
  return { ...row };
}

/** Aging bucket for a days-overdue count. Mirrors aging.py bucketize(). */
export function agingBucket(daysOverdue: number): '0_30' | '31_45' | '46_60' | '61_plus' {
  if (daysOverdue <= 30) return '0_30';
  if (daysOverdue <= 45) return '31_45';
  if (daysOverdue <= 60) return '46_60';
  return '61_plus';
}

export const AGING_BUCKET_LABELS: Record<string, string> = {
  not_due: 'Not yet due',
  '0_30': '0-30 days overdue',
  '31_45': '31-45 days overdue',
  '46_60': '46-60 days overdue',
  '61_plus': '60+ days overdue',
};

export interface AgedInvoiceRow {
  invoice_id: string;
  invoice_number: string;
  load_id: string;
  load_number: string | null;
  customer_name: string | null;
  broker_name: string | null;
  status: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  days_overdue: number | null;
  bucket: 'not_due' | '0_30' | '31_45' | '46_60' | '61_plus' | 'unaged';
}

export interface AgingReport {
  as_of: string;
  buckets: Record<string, { count: number; balance_cents: number }>;
  totals: { invoices: number; balance_cents: number };
  invoices: AgedInvoiceRow[];
}

interface InvoiceFacts {
  invoice_id: string;
  invoice_number: string;
  load_id: string;
  load_number: string | null;
  customer_name: string | null;
  broker_name: string | null;
  status: string;
  total_cents: number;
  paid_cents: number;
  balance_cents: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  billing_email: string | null;
}

/** One query for everything a follow-up needs: invoice, balance, parties, billing email. */
async function getInvoiceFacts(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceFacts | null> {
  const row = await queryOne<InvoiceFacts>(
    `SELECT i.id AS invoice_id, i.invoice_number, i.load_id, l.load_number,
            c.name AS customer_name, b.name AS broker_name, i.status,
            i.total_cents,
            COALESCE(SUM(p.amount_cents) FILTER (WHERE p.status = 'received'), 0)::int AS paid_cents,
            (i.total_cents - COALESCE(SUM(p.amount_cents) FILTER (WHERE p.status = 'received'), 0))::int AS balance_cents,
            i.currency, i.issue_date::text AS issue_date, i.due_date::text AS due_date,
            COALESCE(rc.billing_email, b.email) AS billing_email
     FROM invoices i
     LEFT JOIN loads l ON l.id = i.load_id
     LEFT JOIN customers c ON c.id = i.customer_id
     LEFT JOIN brokers b ON b.id = i.broker_id
     LEFT JOIN rate_confirmations rc ON rc.id = i.rate_confirmation_id
     LEFT JOIN payments p ON p.invoice_id = i.id
     WHERE i.id = $1 AND i.organization_id = $2 AND i.deleted_at IS NULL
     GROUP BY i.id, l.load_number, c.name, b.name, rc.billing_email, b.email`,
    [invoiceId, organizationId],
  );
  return row;
}

function daysBetween(fromDate: string, toDate: string): number {
  const from = new Date(`${fromDate}T00:00:00Z`).getTime();
  const to = new Date(`${toDate}T00:00:00Z`).getTime();
  return Math.floor((to - from) / 86_400_000);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function money(cents: number, currency: string): string {
  return `${currency} ${(cents / 100).toFixed(2)}`;
}

/** AR aging from real due dates and received payments. */
export async function computeAging(
  organizationId: string,
  asOf: string = todayUtc(),
): Promise<AgingReport> {
  const rows = await query<AgedInvoiceRow>(
    `SELECT i.id AS invoice_id, i.invoice_number, i.load_id, l.load_number,
            c.name AS customer_name, b.name AS broker_name, i.status,
            i.total_cents,
            COALESCE(SUM(p.amount_cents) FILTER (WHERE p.status = 'received'), 0)::int AS paid_cents,
            (i.total_cents - COALESCE(SUM(p.amount_cents) FILTER (WHERE p.status = 'received'), 0))::int AS balance_cents,
            i.currency, i.issue_date::text AS issue_date, i.due_date::text AS due_date,
            CASE WHEN i.due_date IS NULL THEN NULL
                 ELSE ($2::date - i.due_date) END AS days_overdue,
            CASE WHEN i.due_date IS NULL THEN 'unaged'
                 WHEN i.due_date >= $2::date THEN 'not_due'
                 WHEN ($2::date - i.due_date) <= 30 THEN '0_30'
                 WHEN ($2::date - i.due_date) <= 45 THEN '31_45'
                 WHEN ($2::date - i.due_date) <= 60 THEN '46_60'
                 ELSE '61_plus' END AS bucket
     FROM invoices i
     LEFT JOIN loads l ON l.id = i.load_id
     LEFT JOIN customers c ON c.id = i.customer_id
     LEFT JOIN brokers b ON b.id = i.broker_id
     LEFT JOIN payments p ON p.invoice_id = i.id
     WHERE i.organization_id = $1 AND i.deleted_at IS NULL
       AND i.status IN ('sent', 'due', 'overdue', 'disputed')
       AND (i.total_cents - COALESCE(
             (SELECT SUM(amount_cents) FROM payments
              WHERE invoice_id = i.id AND status = 'received'), 0)) > 0
     GROUP BY i.id, l.load_number, c.name, b.name
     ORDER BY i.due_date ASC NULLS LAST, i.invoice_number ASC`,
    [organizationId, asOf],
  );
  const buckets: AgingReport['buckets'] = {
    not_due: { count: 0, balance_cents: 0 },
    '0_30': { count: 0, balance_cents: 0 },
    '31_45': { count: 0, balance_cents: 0 },
    '46_60': { count: 0, balance_cents: 0 },
    '61_plus': { count: 0, balance_cents: 0 },
    unaged: { count: 0, balance_cents: 0 },
  };
  let totalBalance = 0;
  for (const row of rows) {
    buckets[row.bucket].count += 1;
    buckets[row.bucket].balance_cents += row.balance_cents;
    totalBalance += row.balance_cents;
  }
  return {
    as_of: asOf,
    buckets,
    totals: { invoices: rows.length, balance_cents: totalBalance },
    invoices: rows,
  };
}

/** Invoices past their due date with a balance due, most overdue first. */
export async function listOverdue(
  organizationId: string,
  asOf: string = todayUtc(),
): Promise<AgedInvoiceRow[]> {
  const aging = await computeAging(organizationId, asOf);
  return aging.invoices.filter(
    (row) =>
      row.bucket === '0_30' ||
      row.bucket === '31_45' ||
      row.bucket === '46_60' ||
      row.bucket === '61_plus',
  );
}

const KIND_LABELS: Record<FollowupKind, string> = {
  reminder: 'Payment reminder',
  second_notice: 'Second payment notice',
  final_notice: 'Final payment notice',
  dispute_notice: 'Payment dispute notice',
};

function buildFollowupText(
  kind: FollowupKind,
  facts: InvoiceFacts,
  daysOverdue: number,
): {
  subject: string;
  body: string;
} {
  const label = KIND_LABELS[kind];
  const subject = `${label}: Invoice ${facts.invoice_number} — ${money(facts.balance_cents, facts.currency)} due (${daysOverdue} day${daysOverdue === 1 ? '' : 's'} overdue)`;
  const lines = [
    `Hello ${facts.broker_name ?? facts.customer_name ?? 'there'},`,
    '',
    `This is a ${label.toLowerCase()} for invoice ${facts.invoice_number}${facts.load_number ? ` for load ${facts.load_number}` : ''}.`,
    `Total invoiced: ${money(facts.total_cents, facts.currency)}.`,
    `Paid to date: ${money(facts.paid_cents, facts.currency)}.`,
    `Balance due: ${money(facts.balance_cents, facts.currency)}.`,
    `Due date: ${facts.due_date} (${daysOverdue} day${daysOverdue === 1 ? '' : 's'} overdue).`,
    '',
    'Please arrange payment or contact us if you believe this invoice is incorrect.',
    '',
    'Thank you,',
  ];
  return { subject, body: lines.join('\n') };
}

/** Prepare a draft follow-up from real invoice facts. Never invents. */
export async function prepareFollowup(
  organizationId: string,
  userId: string,
  invoiceId: string,
  kind: FollowupKind,
  scheduledFor: string | null,
): Promise<PaymentFollowupRow> {
  const facts = await getInvoiceFacts(organizationId, invoiceId);
  if (!facts) throw notFound('Invoice not found');
  if (!['sent', 'due', 'overdue', 'disputed'].includes(facts.status)) {
    throw conflict(
      `Invoice is '${facts.status}'. Follow-ups can only be prepared for sent, due, overdue or disputed invoices.`,
    );
  }
  if (!facts.due_date) {
    throw conflict('This invoice has no due date, so overdue days cannot be computed.');
  }
  if (facts.balance_cents <= 0) {
    throw conflict('This invoice has no balance due.');
  }
  if (!facts.billing_email) {
    throw conflict('No billing email on file for this invoice (rate confirmation or broker).');
  }
  const daysOverdue = daysBetween(facts.due_date, todayUtc());
  if (daysOverdue < 0) {
    throw conflict('This invoice is not yet due.');
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM payment_followups
     WHERE organization_id = $1 AND invoice_id = $2 AND kind = $3
       AND status IN ('draft', 'pending_approval', 'approved')`,
    [organizationId, invoiceId, kind],
  );
  if (existing) {
    throw conflict(`An open ${KIND_LABELS[kind].toLowerCase()} already exists for this invoice.`);
  }
  const { subject, body } = buildFollowupText(kind, facts, daysOverdue);
  const created = await queryOne<PaymentFollowupRow>(
    `INSERT INTO payment_followups
       (organization_id, invoice_id, load_id, kind, status, recipient, subject,
        body_text, scheduled_for, requested_by)
     VALUES ($1, $2, $3, $4, 'draft', $5, $6, $7, $8, $9)
     RETURNING ${FOLLOWUP_COLUMNS}`,
    [
      organizationId,
      invoiceId,
      facts.load_id,
      kind,
      facts.billing_email,
      subject,
      body,
      scheduledFor,
      userId,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'payment_followup.prepare',
    subject_type: 'payment_followup',
    subject_id: created!.id,
    details: { invoice_id: invoiceId, kind, days_overdue: daysOverdue },
  });
  return created!;
}

export async function getFollowup(
  organizationId: string,
  followupId: string,
): Promise<PaymentFollowupRow | null> {
  return queryOne<PaymentFollowupRow>(
    `SELECT ${FOLLOWUP_COLUMNS} FROM payment_followups
     WHERE id = $1 AND organization_id = $2`,
    [followupId, organizationId],
  );
}

export async function listFollowups(
  organizationId: string,
  filters: { invoice_id?: string; status?: string } = {},
): Promise<PaymentFollowupRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.invoice_id) {
    conditions.push(`invoice_id = $${params.length + 1}`);
    params.push(filters.invoice_id);
  }
  if (filters.status) {
    conditions.push(`status = $${params.length + 1}`);
    params.push(filters.status);
  }
  return query<PaymentFollowupRow>(
    `SELECT ${FOLLOWUP_COLUMNS} FROM payment_followups
     WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params,
  );
}

/** Follow-ups scheduled for today or earlier that are still drafts. */
export async function listDueFollowups(
  organizationId: string,
  asOf: string = todayUtc(),
): Promise<PaymentFollowupRow[]> {
  return query<PaymentFollowupRow>(
    `SELECT ${FOLLOWUP_COLUMNS} FROM payment_followups
     WHERE organization_id = $1 AND status = 'draft'
       AND scheduled_for IS NOT NULL AND scheduled_for <= $2::date
     ORDER BY scheduled_for ASC, created_at ASC`,
    [organizationId, asOf],
  );
}

/** Send a draft for approval in the Approval Center. */
export async function requestFollowupApproval(
  organizationId: string,
  userId: string,
  userEmail: string,
  followupId: string,
): Promise<{ followup: PaymentFollowupRow; approval_id: string }> {
  const followup = await getFollowup(organizationId, followupId);
  if (!followup) throw notFound('Follow-up not found');
  if (followup.status !== 'draft') {
    throw conflict(`Follow-up is '${followup.status}'. Only a draft can be sent for approval.`);
  }
  if (followup.approval_id) {
    const pending = await queryOne<{ status: string }>(
      `SELECT status FROM approvals WHERE id = $1 AND organization_id = $2`,
      [followup.approval_id, organizationId],
    );
    if (pending?.status === 'pending') {
      throw conflict('This follow-up already has a pending approval.');
    }
  }
  const result = await withTransaction(async (tx) => {
    const approval = await tx.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'payment_followup', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        followupId,
        userEmail,
        JSON.stringify({
          followup_id: followupId,
          invoice_id: followup.invoice_id,
          kind: followup.kind,
          subject: followup.subject,
          recipient: followup.recipient,
        }),
      ],
    );
    const updated = await tx.query<PaymentFollowupRow>(
      `UPDATE payment_followups
       SET status = 'pending_approval', approval_id = $1, requested_by = $2, updated_at = now()
       WHERE id = $3 AND organization_id = $4 RETURNING ${FOLLOWUP_COLUMNS}`,
      [approval.rows[0].id, userId, followupId, organizationId],
    );
    return { followup: updated.rows[0], approval_id: approval.rows[0].id };
  });
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'payment_followup.request_approval',
    subject_type: 'payment_followup',
    subject_id: followupId,
    details: { approval_id: result.approval_id },
  });
  return result;
}

/** Execute an approved follow-up: log-mode email only, never actually sent. */
export async function executeFollowup(
  organizationId: string,
  userId: string,
  followupId: string,
): Promise<{ status: string; recipient: string; transport: string }> {
  const followup = await getFollowup(organizationId, followupId);
  if (!followup) throw notFound('Follow-up not found');
  if (followup.status !== 'approved' && followup.status !== 'pending_approval') {
    throw conflict(`Follow-up is '${followup.status}'. Only an approved follow-up can be sent.`);
  }
  await sendEmail({
    to: followup.recipient,
    subject: followup.subject,
    body: followup.body_text,
  });
  await query(
    `UPDATE payment_followups
     SET status = 'logged', decided_by = $1, decided_at = now(), logged_at = now(), updated_at = now()
     WHERE id = $2 AND organization_id = $3`,
    [userId, followupId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'payment_followup.execute',
    subject_type: 'payment_followup',
    subject_id: followupId,
    details: { recipient: followup.recipient, transport: 'log' },
  });
  return { status: 'logged', recipient: followup.recipient, transport: 'log' };
}

export async function markFollowupRejected(
  organizationId: string,
  userId: string,
  followupId: string,
): Promise<void> {
  await query(
    `UPDATE payment_followups
     SET status = 'rejected', decided_by = $1, decided_at = now(), updated_at = now()
     WHERE id = $2 AND organization_id = $3 AND status = 'pending_approval'`,
    [userId, followupId, organizationId],
  );
}

export async function cancelFollowup(
  organizationId: string,
  userId: string,
  followupId: string,
): Promise<PaymentFollowupRow> {
  const followup = await getFollowup(organizationId, followupId);
  if (!followup) throw notFound('Follow-up not found');
  if (!['draft', 'pending_approval'].includes(followup.status)) {
    throw conflict(`Follow-up is '${followup.status}' and cannot be cancelled.`);
  }
  const updated = await queryOne<PaymentFollowupRow>(
    `UPDATE payment_followups SET status = 'cancelled', updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING ${FOLLOWUP_COLUMNS}`,
    [followupId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'payment_followup.cancel',
    subject_type: 'payment_followup',
    subject_id: followupId,
    details: { invoice_id: followup.invoice_id, kind: followup.kind },
  });
  return updated!;
}

/**
 * Escalate a follow-up to a dispute: the invoice moves to 'disputed'
 * through the invoice status machine and a 'payment_dispute' exception
 * is opened for the AR clerk. The follow-up itself becomes 'escalated'.
 */
export async function escalateDispute(
  organizationId: string,
  userId: string,
  followupId: string,
  note: string,
): Promise<{ followup: PaymentFollowupRow; exception_id: string }> {
  const followup = await getFollowup(organizationId, followupId);
  if (!followup) throw notFound('Follow-up not found');
  if (!['draft', 'pending_approval', 'approved', 'logged'].includes(followup.status)) {
    throw conflict(`Follow-up is '${followup.status}' and cannot be escalated.`);
  }
  if (!note || note.trim().length === 0) {
    throw validationError('A dispute escalation needs a note explaining it.');
  }
  const facts = await getInvoiceFacts(organizationId, followup.invoice_id);
  if (!facts) throw notFound('Invoice not found');
  if (['sent', 'due', 'overdue'].includes(facts.status)) {
    await transitionInvoice(organizationId, userId, followup.invoice_id, 'disputed', {
      note: `Dispute escalated from payment follow-up: ${note}`,
    });
  } else if (facts.status !== 'disputed') {
    throw conflict(`Invoice is '${facts.status}' and cannot be moved to disputed.`);
  }
  const exception = await queryOne<{ id: string }>(
    `INSERT INTO exceptions (organization_id, invoice_id, load_id, type, severity,
        status, title, detail)
     VALUES ($1, $2, $3, 'payment_dispute', 'high', 'open',
       $4, $5) RETURNING id`,
    [
      organizationId,
      followup.invoice_id,
      followup.load_id,
      `Payment dispute: invoice ${facts.invoice_number}`,
      JSON.stringify({
        followup_id: followupId,
        kind: followup.kind,
        balance_cents: facts.balance_cents,
        note,
      }),
    ],
  );
  const updated = await queryOne<PaymentFollowupRow>(
    `UPDATE payment_followups SET status = 'escalated', updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING ${FOLLOWUP_COLUMNS}`,
    [followupId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'payment_followup.escalate_dispute',
    subject_type: 'payment_followup',
    subject_id: followupId,
    details: { invoice_id: followup.invoice_id, exception_id: exception!.id, note },
  });
  return { followup: updated!, exception_id: exception!.id };
}
