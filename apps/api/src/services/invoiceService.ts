import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { dueDateFromTerms, agingBucket, type InvoiceStatus } from '@truckingops/shared';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

/**
 * Invoice management (v0.6.0).
 *
 * Money is integer cents everywhere. An invoice is built from a delivered
 * load and its current rate confirmation; totals are always the sum of
 * the line items. A load has at most one active (non-void) invoice.
 * Status changes are recorded in the append-only invoice_history table
 * and in the audit log. Deductions are negative-amount line items; the
 * invoice total must stay >= 0 and a line-haul item must be positive.
 */

export interface InvoiceRow {
  id: string;
  organization_id: string;
  load_id: string;
  rate_confirmation_id: string | null;
  broker_id: string | null;
  customer_id: string | null;
  invoice_number: string;
  status: InvoiceStatus;
  line_haul_cents: number;
  fuel_surcharge_cents: number;
  accessorial_cents: number;
  total_cents: number;
  currency: string;
  issue_date: string | null;
  due_date: string | null;
  submitted_at: string | null;
  submitted_via: string | null;
  external_invoice_id: string | null;
  factor_id: string | null;
  idempotency_key: string;
  created_by: string | null;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface InvoiceLineItemRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  description: string;
  category:
    | 'line_haul'
    | 'fuel_surcharge'
    | 'detention'
    | 'lumper'
    | 'layover'
    | 'tonu'
    | 'extra_stop'
    | 'other';
  amount_cents: number;
  supporting_document_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface PaymentRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  amount_cents: number;
  currency: string;
  payment_date: string | null;
  method: string | null;
  reference: string | null;
  status: string;
  created_at: string;
  updated_at: string;
}

export interface InvoiceHistoryRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  actor_id: string | null;
  actor_type: string;
  from_status: string | null;
  to_status: string | null;
  action: string;
  note: string | null;
  created_at: string;
}

export type InvoiceLineItemInput = {
  description: string;
  category: InvoiceLineItemRow['category'];
  amount_cents: number;
  supporting_document_id?: string | null;
};

export const INVOICE_TRANSITIONS: Record<InvoiceStatus, InvoiceStatus[]> = {
  draft: ['pending_approval', 'void'],
  pending_approval: ['approved', 'draft', 'void'],
  approved: ['submitted', 'void'],
  submitted: ['sent'],
  sent: ['due', 'overdue', 'disputed', 'paid'],
  due: ['overdue', 'disputed', 'paid'],
  overdue: ['disputed', 'paid'],
  disputed: ['sent'],
  paid: [],
  void: [],
};

const INVOICE_COLUMNS = `id, organization_id, load_id, rate_confirmation_id, broker_id,
  customer_id, invoice_number, status, line_haul_cents, fuel_surcharge_cents,
  accessorial_cents, total_cents, currency, issue_date, due_date, submitted_at,
  submitted_via, external_invoice_id, factor_id, idempotency_key, created_by,
  approved_by, approved_at, created_at, updated_at, deleted_at`;

function toDateString(value: Date | string | null): string | null {
  if (!value) return null;
  if (typeof value === 'string') return value.slice(0, 10);
  // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
  // and shifts the day back in timezones east of UTC. Format from local
  // parts so the calendar date round-trips in any timezone.
  const y = value.getFullYear();
  const m = String(value.getMonth() + 1).padStart(2, '0');
  const d = String(value.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function serializeInvoice(row: InvoiceRow): Record<string, unknown> {
  const due = toDateString(row.due_date);
  const today = new Date().toISOString().slice(0, 10);
  const isOverdue =
    (row.status === 'sent' || row.status === 'due' || row.status === 'overdue') &&
    !!due &&
    due < today;
  return {
    ...row,
    issue_date: toDateString(row.issue_date),
    due_date: due,
    submitted_at: toIso(row.submitted_at),
    approved_at: toIso(row.approved_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
    deleted_at: toIso(row.deleted_at),
    is_overdue: isOverdue,
    aging_bucket: due ? agingBucket(new Date(`${due}T00:00:00Z`), new Date()) : 'current',
  };
}

export function serializeLineItem(row: InvoiceLineItemRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at), updated_at: toIso(row.updated_at) };
}

export function serializePayment(row: PaymentRow): Record<string, unknown> {
  return {
    ...row,
    payment_date: toDateString(row.payment_date),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export function serializeHistory(row: InvoiceHistoryRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at) };
}

/** Allocate the next per-organization invoice number (INV-000001, ...). */
export async function nextInvoiceNumber(
  client: PoolClient,
  organizationId: string,
): Promise<string> {
  const seq = await client.query<{ prefix: string; last_number: number }>(
    `INSERT INTO invoice_number_sequences (organization_id, last_number)
     VALUES ($1, 0)
     ON CONFLICT (organization_id) DO NOTHING
     RETURNING prefix, last_number`,
    [organizationId],
  );
  let prefix = 'INV';
  let last = 0;
  if (seq.rows.length > 0) {
    prefix = seq.rows[0].prefix;
    last = seq.rows[0].last_number;
  } else {
    const existing = await client.query<{ prefix: string; last_number: number }>(
      `SELECT prefix, last_number FROM invoice_number_sequences
       WHERE organization_id = $1 FOR UPDATE`,
      [organizationId],
    );
    prefix = existing.rows[0].prefix;
    last = existing.rows[0].last_number;
  }
  const next = last + 1;
  await client.query(
    `UPDATE invoice_number_sequences SET last_number = $1, updated_at = now()
     WHERE organization_id = $2`,
    [next, organizationId],
  );
  return `${prefix}-${String(next).padStart(6, '0')}`;
}

async function recordHistory(
  client: PoolClient,
  organizationId: string,
  invoiceId: string,
  actorId: string | null,
  actorType: 'user' | 'system' | 'agent',
  fromStatus: string | null,
  toStatus: string | null,
  action: string,
  note?: string | null,
): Promise<void> {
  await client.query(
    `INSERT INTO invoice_history
       (organization_id, invoice_id, actor_id, actor_type, from_status, to_status, action, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [organizationId, invoiceId, actorId, actorType, fromStatus, toStatus, action, note ?? null],
  );
}

function validateLineItems(items: InvoiceLineItemInput[]): {
  lineHaul: number;
  fuel: number;
  accessorial: number;
  total: number;
} {
  if (items.length === 0) throw validationError('An invoice needs at least one line item');
  let lineHaul = 0;
  let fuel = 0;
  let accessorial = 0;
  let total = 0;
  let hasLineHaul = false;
  for (const item of items) {
    if (!Number.isInteger(item.amount_cents))
      throw validationError('Line item amounts must be integer cents');
    if (item.category === 'line_haul') {
      hasLineHaul = true;
      if (item.amount_cents <= 0) throw validationError('The line-haul amount must be positive');
    }
    if (item.amount_cents < 0 && item.category !== 'other' && item.category !== 'detention')
      throw validationError('Only other/detention line items may be negative (deductions)');
    total += item.amount_cents;
    if (item.category === 'line_haul') lineHaul += item.amount_cents;
    else if (item.category === 'fuel_surcharge') fuel += item.amount_cents;
    else accessorial += item.amount_cents;
  }
  if (!hasLineHaul) throw validationError('An invoice needs a line-haul line item');
  if (total < 0) throw validationError('The invoice total cannot be negative');
  return { lineHaul, fuel, accessorial, total };
}

export interface CreateInvoiceInput {
  issue_date?: string;
  due_date?: string;
  line_items?: InvoiceLineItemInput[];
}

interface RateConfirmationRow {
  id: string;
  line_haul_cents: number;
  fuel_surcharge_cents: number;
  accessorial_cents: number;
  total_rate_cents: number;
  currency: string;
  payment_terms_days: number | null;
  version: number;
}

/**
 * Create a draft invoice from a delivered load. Line items default to the
 * current rate confirmation; the caller may override them. The load moves
 * delivered -> invoiced in the same transaction.
 */
export async function createInvoiceFromLoad(
  organizationId: string,
  userId: string,
  loadId: string,
  input: CreateInvoiceInput = {},
): Promise<InvoiceRow> {
  return withTransaction(async (client) => {
    const load = await client.query<{
      id: string;
      status: string;
      load_number: string | null;
      broker_id: string | null;
      customer_id: string | null;
      payment_terms_days: number | null;
    }>(
      `SELECT id, status, load_number, broker_id, customer_id, payment_terms_days
       FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [loadId, organizationId],
    );
    if (load.rows.length === 0) throw notFound('Load not found');
    const loadRow = load.rows[0];
    if (loadRow.status !== 'delivered')
      throw conflict(`Only a delivered load can be invoiced (load is '${loadRow.status}')`);
    const existing = await client.query(
      `SELECT id FROM invoices WHERE load_id = $1 AND organization_id = $2
       AND status <> 'void' AND deleted_at IS NULL`,
      [loadId, organizationId],
    );
    if (existing.rows.length > 0) throw conflict('This load already has an active invoice');

    const rateCon = await client.query<RateConfirmationRow>(
      `SELECT id, line_haul_cents, fuel_surcharge_cents, accessorial_cents,
              total_rate_cents, currency, payment_terms_days, version
       FROM rate_confirmations
       WHERE load_id = $1 AND organization_id = $2 AND is_current = TRUE`,
      [loadId, organizationId],
    );
    if (rateCon.rows.length === 0)
      throw conflict('This load has no current rate confirmation to invoice against');
    const rc = rateCon.rows[0];

    const defaultItems: InvoiceLineItemInput[] = [
      {
        description: `Line haul — load ${loadRow.load_number ?? loadId}`,
        category: 'line_haul',
        amount_cents: rc.line_haul_cents,
      },
    ];
    if (rc.fuel_surcharge_cents > 0)
      defaultItems.push({
        description: 'Fuel surcharge per rate confirmation',
        category: 'fuel_surcharge',
        amount_cents: rc.fuel_surcharge_cents,
      });
    if (rc.accessorial_cents > 0)
      defaultItems.push({
        description: 'Accessorial charges per rate confirmation',
        category: 'other',
        amount_cents: rc.accessorial_cents,
      });
    const items = input.line_items ?? defaultItems;
    const totals = validateLineItems(items);

    const issueDate = input.issue_date ?? new Date().toISOString().slice(0, 10);
    const terms = rc.payment_terms_days ?? loadRow.payment_terms_days ?? 30;
    const dueDate =
      input.due_date ??
      dueDateFromTerms(new Date(`${issueDate}T00:00:00Z`), terms)
        .toISOString()
        .slice(0, 10);
    if (dueDate < issueDate) throw validationError('The due date cannot be before the issue date');

    const invoiceNumber = await nextInvoiceNumber(client, organizationId);
    const inserted = await client.query<InvoiceRow>(
      `INSERT INTO invoices
         (organization_id, load_id, rate_confirmation_id, broker_id, customer_id,
          invoice_number, status, line_haul_cents, fuel_surcharge_cents,
          accessorial_cents, total_cents, currency, issue_date, due_date,
          idempotency_key, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'draft', $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING ${INVOICE_COLUMNS}`,
      [
        organizationId,
        loadId,
        rc.id,
        loadRow.broker_id,
        loadRow.customer_id,
        invoiceNumber,
        totals.lineHaul,
        totals.fuel,
        totals.accessorial,
        totals.total,
        rc.currency,
        issueDate,
        dueDate,
        `invoice:${loadId}:${randomUUID()}`,
        userId,
      ],
    );
    const invoice = inserted.rows[0];
    for (const [index, item] of items.entries()) {
      await client.query(
        `INSERT INTO invoice_line_items
           (organization_id, invoice_id, description, category, amount_cents, supporting_document_id, sequence)
         VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [
          organizationId,
          invoice.id,
          item.description,
          item.category,
          item.amount_cents,
          item.supporting_document_id ?? null,
          index,
        ],
      );
    }
    await client.query(
      `UPDATE loads SET status = 'invoiced', updated_at = now()
       WHERE id = $1 AND organization_id = $2`,
      [loadId, organizationId],
    );
    await recordHistory(
      client,
      organizationId,
      invoice.id,
      userId,
      'user',
      null,
      'draft',
      'created',
      `Draft ${invoiceNumber} created from rate confirmation v${rc.version}`,
    );
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.created',
        subject_type: 'invoice',
        subject_id: invoice.id,
        details: { invoice_number: invoiceNumber, load_id: loadId, total_cents: totals.total },
      },
      client,
    );
    return invoice;
  });
}

export async function getInvoice(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceRow | null> {
  return queryOne<InvoiceRow>(
    `SELECT ${INVOICE_COLUMNS} FROM invoices
     WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [invoiceId, organizationId],
  );
}

export async function getInvoiceItems(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceLineItemRow[]> {
  return query<InvoiceLineItemRow>(
    `SELECT id, organization_id, invoice_id, description, category, amount_cents,
            supporting_document_id, created_at, updated_at
     FROM invoice_line_items
     WHERE invoice_id = $1 AND organization_id = $2 ORDER BY sequence, created_at, id`,
    [invoiceId, organizationId],
  );
}

export async function getInvoicePayments(
  organizationId: string,
  invoiceId: string,
): Promise<PaymentRow[]> {
  return query<PaymentRow>(
    `SELECT id, organization_id, invoice_id, amount_cents, currency, payment_date,
            method, reference, status, created_at, updated_at
     FROM payments WHERE invoice_id = $1 AND organization_id = $2 ORDER BY created_at`,
    [invoiceId, organizationId],
  );
}

export async function getInvoiceHistory(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceHistoryRow[]> {
  return query<InvoiceHistoryRow>(
    `SELECT id, organization_id, invoice_id, actor_id, actor_type, from_status,
            to_status, action, note, created_at
     FROM invoice_history WHERE invoice_id = $1 AND organization_id = $2
     ORDER BY created_at, id`,
    [invoiceId, organizationId],
  );
}

/**
 * Full invoice detail. Callers without `invoices:edit` (notably
 * Dispatchers, whose role description forbids seeing payment detail)
 * get no payment rows and no paid/balance figures — null, not zero,
 * because zero would be a wrong number rather than a hidden one.
 */
export async function getInvoiceDetail(
  organizationId: string,
  invoiceId: string,
  options: { includePayments?: boolean } = {},
): Promise<Record<string, unknown> | null> {
  const includePayments = options.includePayments ?? true;
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) return null;
  const [items, payments, history] = await Promise.all([
    getInvoiceItems(organizationId, invoiceId),
    includePayments
      ? getInvoicePayments(organizationId, invoiceId)
      : Promise.resolve([] as PaymentRow[]),
    getInvoiceHistory(organizationId, invoiceId),
  ]);
  const amountPaid = payments
    .filter((p) => p.status === 'received')
    .reduce((sum, p) => sum + p.amount_cents, 0);
  return {
    ...serializeInvoice(invoice),
    line_items: items.map(serializeLineItem),
    payments: payments.map(serializePayment),
    history: history.map(serializeHistory),
    amount_paid_cents: includePayments ? amountPaid : null,
    balance_cents: includePayments ? invoice.total_cents - amountPaid : null,
  };
}

/** Edit a draft invoice: replace line items and/or move the dates. */
export async function editInvoiceDraft(
  organizationId: string,
  userId: string,
  invoiceId: string,
  input: { line_items?: InvoiceLineItemInput[]; issue_date?: string; due_date?: string },
): Promise<InvoiceRow> {
  return withTransaction(async (client) => {
    const found = await client.query<InvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM invoices
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [invoiceId, organizationId],
    );
    if (found.rows.length === 0) throw notFound('Invoice not found');
    const invoice = found.rows[0];
    if (invoice.status !== 'draft')
      throw conflict(`Only a draft invoice can be edited (invoice is '${invoice.status}')`);

    const issueDate = input.issue_date ?? toDateString(invoice.issue_date)!;
    const dueDate = input.due_date ?? toDateString(invoice.due_date)!;
    if (dueDate < issueDate) throw validationError('The due date cannot be before the issue date');

    let totals = {
      lineHaul: invoice.line_haul_cents,
      fuel: invoice.fuel_surcharge_cents,
      accessorial: invoice.accessorial_cents,
      total: invoice.total_cents,
    };
    if (input.line_items) {
      totals = validateLineItems(input.line_items);
      await client.query(
        `DELETE FROM invoice_line_items WHERE invoice_id = $1 AND organization_id = $2`,
        [invoiceId, organizationId],
      );
      for (const [index, item] of input.line_items.entries()) {
        await client.query(
          `INSERT INTO invoice_line_items
             (organization_id, invoice_id, description, category, amount_cents, supporting_document_id, sequence)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            organizationId,
            invoiceId,
            item.description,
            item.category,
            item.amount_cents,
            item.supporting_document_id ?? null,
            index,
          ],
        );
      }
    }
    const updated = await client.query<InvoiceRow>(
      `UPDATE invoices SET line_haul_cents = $1, fuel_surcharge_cents = $2,
           accessorial_cents = $3, total_cents = $4, issue_date = $5, due_date = $6,
           updated_at = now()
       WHERE id = $7 AND organization_id = $8 RETURNING ${INVOICE_COLUMNS}`,
      [
        totals.lineHaul,
        totals.fuel,
        totals.accessorial,
        totals.total,
        issueDate,
        dueDate,
        invoiceId,
        organizationId,
      ],
    );
    await recordHistory(
      client,
      organizationId,
      invoiceId,
      userId,
      'user',
      'draft',
      'draft',
      'edited',
      input.line_items ? 'Line items and totals updated' : 'Dates updated',
    );
    return updated.rows[0];
  });
}

/**
 * Move an invoice along the status machine. The submission service
 * (v0.6.5) is the only caller that moves approved -> submitted -> sent;
 * the approval center (v0.6.3) moves pending_approval -> approved.
 * Voiding an invoice returns its load to 'delivered' so it can be
 * re-invoiced correctly.
 */
export async function transitionInvoice(
  organizationId: string,
  userId: string | null,
  invoiceId: string,
  to: InvoiceStatus,
  options: {
    note?: string;
    actorType?: 'user' | 'system' | 'agent';
    client?: PoolClient;
    /** Record how the invoice was submitted (v0.6.5). */
    submittedVia?: 'quickbooks' | 'email' | 'factoring' | 'manual';
    /** Factor name for factoring submissions (v0.6.5). */
    factorId?: string;
  } = {},
): Promise<InvoiceRow> {
  const run = async (client: PoolClient): Promise<InvoiceRow> => {
    const found = await client.query<InvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM invoices
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [invoiceId, organizationId],
    );
    if (found.rows.length === 0) throw notFound('Invoice not found');
    const invoice = found.rows[0];
    const allowed = INVOICE_TRANSITIONS[invoice.status] ?? [];
    if (!allowed.includes(to))
      throw conflict(`Cannot move an invoice from '${invoice.status}' to '${to}'`);
    const sets: string[] = [`status = $1`, `updated_at = now()`];
    const params: unknown[] = [to];
    if (to === 'approved') {
      sets.push(`approved_by = $${params.length + 1}`, `approved_at = now()`);
      params.push(userId);
    }
    if (to === 'submitted') {
      sets.push(`submitted_at = now()`);
      if (options.submittedVia) {
        sets.push(`submitted_via = $${params.length + 1}`);
        params.push(options.submittedVia);
      }
      if (options.factorId !== undefined) {
        sets.push(`factor_id = $${params.length + 1}`);
        params.push(options.factorId);
      }
    }
    const updated = await client.query<InvoiceRow>(
      `UPDATE invoices SET ${sets.join(', ')}
       WHERE id = $${params.length + 1} AND organization_id = $${params.length + 2}
       RETURNING ${INVOICE_COLUMNS}`,
      [...params, invoiceId, organizationId],
    );
    if (to === 'void') {
      await client.query(
        `UPDATE loads SET status = 'delivered', updated_at = now()
         WHERE id = $1 AND organization_id = $2 AND status = 'invoiced'`,
        [invoice.load_id, organizationId],
      );
    }
    await recordHistory(
      client,
      organizationId,
      invoiceId,
      userId,
      options.actorType ?? 'user',
      invoice.status,
      to,
      'status_changed',
      options.note ?? null,
    );
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: options.actorType ?? 'user',
        actor_id: userId ?? 'system',
        action: 'invoice.status_changed',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: { from: invoice.status, to },
      },
      client,
    );
    return updated.rows[0];
  };
  if (options.client) return run(options.client);
  return withTransaction(run);
}

export interface RecordPaymentInput {
  amount_cents: number;
  currency?: string;
  payment_date?: string;
  method?: 'ach' | 'check' | 'wire' | 'factoring' | 'quick_pay' | 'other';
  reference?: string;
}

/** Record a payment; a fully-paid invoice moves to 'paid'. */
export async function recordPayment(
  organizationId: string,
  userId: string,
  invoiceId: string,
  input: RecordPaymentInput,
): Promise<{ payment: PaymentRow; invoice: InvoiceRow }> {
  return withTransaction(async (client) => {
    const found = await client.query<InvoiceRow>(
      `SELECT ${INVOICE_COLUMNS} FROM invoices
       WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL FOR UPDATE`,
      [invoiceId, organizationId],
    );
    if (found.rows.length === 0) throw notFound('Invoice not found');
    const invoice = found.rows[0];
    if (!['submitted', 'sent', 'due', 'overdue'].includes(invoice.status))
      throw conflict(
        `Payments can only be recorded on a submitted invoice (invoice is '${invoice.status}')`,
      );
    if (!Number.isInteger(input.amount_cents) || input.amount_cents <= 0)
      throw validationError('The payment amount must be a positive integer number of cents');
    if (input.currency && input.currency !== invoice.currency)
      throw validationError('The payment currency must match the invoice currency');
    const payment = await client.query<PaymentRow>(
      `INSERT INTO payments
         (organization_id, invoice_id, amount_cents, currency, payment_date, method, reference, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'received')
       RETURNING id, organization_id, invoice_id, amount_cents, currency, payment_date,
                 method, reference, status, created_at, updated_at`,
      [
        organizationId,
        invoiceId,
        input.amount_cents,
        invoice.currency,
        input.payment_date ?? new Date().toISOString().slice(0, 10),
        input.method ?? 'ach',
        input.reference ?? null,
      ],
    );
    const paid = await client.query<{ total: string }>(
      `SELECT COALESCE(SUM(amount_cents), 0)::text AS total FROM payments
       WHERE invoice_id = $1 AND organization_id = $2 AND status = 'received'`,
      [invoiceId, organizationId],
    );
    let updatedInvoice = invoice;
    if (Number(paid.rows[0].total) >= invoice.total_cents) {
      const moved = await client.query<InvoiceRow>(
        `UPDATE invoices SET status = 'paid', updated_at = now()
         WHERE id = $1 AND organization_id = $2 RETURNING ${INVOICE_COLUMNS}`,
        [invoiceId, organizationId],
      );
      updatedInvoice = moved.rows[0];
      await recordHistory(
        client,
        organizationId,
        invoiceId,
        userId,
        'user',
        invoice.status,
        'paid',
        'status_changed',
        'Paid in full',
      );
    }
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.payment_recorded',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: { amount_cents: input.amount_cents, method: input.method ?? 'ach' },
      },
      client,
    );
    return { payment: payment.rows[0], invoice: updatedInvoice };
  });
}

/**
 * Overdue sweep: sent invoices whose due date has arrived become 'due';
 * sent/due invoices past their due date become 'overdue'. Run by the
 * office on demand; each move is recorded in invoice history.
 */
export async function sweepOverdue(
  organizationId: string,
  userId: string,
): Promise<{ moved_to_due: number; moved_to_overdue: number }> {
  const today = new Date().toISOString().slice(0, 10);
  const due = await query<{ id: string }>(
    `SELECT id FROM invoices WHERE organization_id = $1 AND status = 'sent'
     AND due_date IS NOT NULL AND due_date <= $2 AND deleted_at IS NULL`,
    [organizationId, today],
  );
  let movedToDue = 0;
  let movedToOverdue = 0;
  for (const row of due) {
    const target = toDateString((await getInvoice(organizationId, row.id))?.due_date ?? null);
    const to: InvoiceStatus = target === today ? 'due' : 'overdue';
    await transitionInvoice(organizationId, userId, row.id, to, {
      note: 'Overdue sweep',
      actorType: 'system',
    });
    if (to === 'due') movedToDue += 1;
    else movedToOverdue += 1;
  }
  const overdue = await query<{ id: string }>(
    `SELECT id FROM invoices WHERE organization_id = $1 AND status = 'due'
     AND due_date IS NOT NULL AND due_date < $2 AND deleted_at IS NULL`,
    [organizationId, today],
  );
  for (const row of overdue) {
    await transitionInvoice(organizationId, userId, row.id, 'overdue', {
      note: 'Overdue sweep',
      actorType: 'system',
    });
    movedToOverdue += 1;
  }
  return { moved_to_due: movedToDue, moved_to_overdue: movedToOverdue };
}
