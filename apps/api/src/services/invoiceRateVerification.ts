import type { PoolClient } from 'pg';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { getInvoice, getInvoiceItems, type InvoiceLineItemRow } from './invoiceService';

/**
 * Rate verification (v0.6.1).
 *
 * An invoice is compared deterministically against the load's current
 * rate confirmation. No judgement calls, no rounding: integer cents.
 * - Line haul, fuel surcharge and accessorial sums must equal the rate
 *   confirmation (mismatch = error).
 * - The invoice total must equal the rate-confirmation total plus any
 *   *verified* deductions (a proven deduction legitimately lowers what
 *   the customer owes; an unproven one does not explain a difference).
 * - Every extra charge (a positive accessorial item beyond the amount
 *   the rate confirmation itself covers) and every deduction (a negative
 *   item) needs a supporting document matched to the load; without one
 *   it is flagged unverified (warning), even when the totals happen to
 *   match — the money fact and the evidence fact are separate. The rate
 *   confirmation covers accessorials up to its agreed accessorial total.
 *
 * A verification run is a snapshot: re-running supersedes the previous
 * check (`is_current`) but never rewrites it, and resolving a
 * discrepancy never edits the check that produced it.
 */

export type RateDiscrepancyType =
  | 'line_haul_mismatch'
  | 'fuel_surcharge_mismatch'
  | 'accessorial_mismatch'
  | 'total_mismatch'
  | 'extra_charge_unverified'
  | 'deduction_unverified';

export interface RateDiscrepancyInput {
  type: RateDiscrepancyType;
  severity: 'error' | 'warning';
  field: string | null;
  expected_cents: number | null;
  actual_cents: number | null;
  detail: Record<string, unknown>;
}

export interface RateComparison {
  line_haul: { expected_cents: number; actual_cents: number };
  fuel_surcharge: { expected_cents: number; actual_cents: number };
  accessorial: { expected_cents: number; actual_cents: number };
  total: { expected_cents: number; actual_cents: number; rate_confirmation_total_cents: number };
  extra_charges: Array<{ description: string; amount_cents: number; verified: boolean }>;
  deductions: Array<{ description: string; amount_cents: number; verified: boolean }>;
}

export interface RateCheckRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  rate_confirmation_id: string;
  rate_confirmation_version: number;
  status: 'match' | 'mismatch';
  comparison: RateComparison;
  checked_by: string | null;
  is_current: boolean;
  created_at: string;
}

export interface RateDiscrepancyRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  rate_check_id: string;
  type: RateDiscrepancyType;
  severity: 'error' | 'warning';
  status: 'open' | 'resolved' | 'dismissed';
  field: string | null;
  expected_cents: number | null;
  actual_cents: number | null;
  detail: Record<string, unknown>;
  resolution_note: string | null;
  created_by: string | null;
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

export interface RateConfirmationMoney {
  id: string;
  version: number;
  line_haul_cents: number;
  fuel_surcharge_cents: number;
  accessorial_cents: number;
  total_rate_cents: number;
}

/** Pure comparison: the same rules live in the Python invoice_agent mirror. */
export function compareInvoiceToRate(
  items: Array<
    Pick<InvoiceLineItemRow, 'description' | 'category' | 'amount_cents' | 'supporting_document_id'>
  >,
  rateCon: RateConfirmationMoney,
  verifiedDocumentIds: Set<string>,
): { comparison: RateComparison; discrepancies: RateDiscrepancyInput[] } {
  const lineHaul = items
    .filter((i) => i.category === 'line_haul')
    .reduce((s, i) => s + i.amount_cents, 0);
  const fuel = items
    .filter((i) => i.category === 'fuel_surcharge')
    .reduce((s, i) => s + i.amount_cents, 0);
  const positives = items.filter(
    (i) => i.category !== 'line_haul' && i.category !== 'fuel_surcharge' && i.amount_cents >= 0,
  );
  const accessorial = positives.reduce((s, i) => s + i.amount_cents, 0);
  const deductions = items.filter((i) => i.amount_cents < 0);
  const total = items.reduce((s, i) => s + i.amount_cents, 0);

  // The rate confirmation itself covers accessorials up to its agreed
  // accessorial total: an item is verified when it has a supporting
  // document matched to the load, or when the running accessorial total
  // including it stays within the agreed amount. Only the excess needs
  // proof. A deduction is never covered by the rate confirmation.
  let runningAccessorial = 0;
  const extraCharges = positives.map((i) => {
    runningAccessorial += i.amount_cents;
    const verified =
      (!!i.supporting_document_id && verifiedDocumentIds.has(i.supporting_document_id)) ||
      runningAccessorial <= rateCon.accessorial_cents;
    return { description: i.description, amount_cents: i.amount_cents, verified };
  });
  const deductionRows = deductions.map((i) => ({
    description: i.description,
    amount_cents: i.amount_cents,
    verified: !!i.supporting_document_id && verifiedDocumentIds.has(i.supporting_document_id),
  }));
  const verifiedDeductions = deductionRows
    .filter((d) => d.verified)
    .reduce((s, d) => s + d.amount_cents, 0);
  const expectedTotal = rateCon.total_rate_cents + verifiedDeductions;

  const comparison: RateComparison = {
    line_haul: { expected_cents: rateCon.line_haul_cents, actual_cents: lineHaul },
    fuel_surcharge: { expected_cents: rateCon.fuel_surcharge_cents, actual_cents: fuel },
    accessorial: { expected_cents: rateCon.accessorial_cents, actual_cents: accessorial },
    total: {
      expected_cents: expectedTotal,
      actual_cents: total,
      rate_confirmation_total_cents: rateCon.total_rate_cents,
    },
    extra_charges: extraCharges,
    deductions: deductionRows,
  };

  const discrepancies: RateDiscrepancyInput[] = [];
  if (lineHaul !== rateCon.line_haul_cents)
    discrepancies.push({
      type: 'line_haul_mismatch',
      severity: 'error',
      field: 'line_haul_cents',
      expected_cents: rateCon.line_haul_cents,
      actual_cents: lineHaul,
      detail: {},
    });
  if (fuel !== rateCon.fuel_surcharge_cents)
    discrepancies.push({
      type: 'fuel_surcharge_mismatch',
      severity: 'error',
      field: 'fuel_surcharge_cents',
      expected_cents: rateCon.fuel_surcharge_cents,
      actual_cents: fuel,
      detail: {},
    });
  if (accessorial !== rateCon.accessorial_cents)
    discrepancies.push({
      type: 'accessorial_mismatch',
      severity: 'error',
      field: 'accessorial_cents',
      expected_cents: rateCon.accessorial_cents,
      actual_cents: accessorial,
      detail: {},
    });
  if (total !== expectedTotal)
    discrepancies.push({
      type: 'total_mismatch',
      severity: 'error',
      field: 'total_cents',
      expected_cents: expectedTotal,
      actual_cents: total,
      detail: { rate_confirmation_total_cents: rateCon.total_rate_cents },
    });
  for (const charge of extraCharges) {
    if (!charge.verified)
      discrepancies.push({
        type: 'extra_charge_unverified',
        severity: 'warning',
        field: null,
        expected_cents: null,
        actual_cents: charge.amount_cents,
        detail: { description: charge.description },
      });
  }
  for (const deduction of deductionRows) {
    if (!deduction.verified)
      discrepancies.push({
        type: 'deduction_unverified',
        severity: 'warning',
        field: null,
        expected_cents: null,
        actual_cents: deduction.amount_cents,
        detail: { description: deduction.description },
      });
  }
  return { comparison, discrepancies };
}

function toIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function serializeCheck(row: RateCheckRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at) };
}

function serializeDiscrepancy(row: RateDiscrepancyRow): Record<string, unknown> {
  return {
    ...row,
    created_at: toIso(row.created_at),
    resolved_at: toIso(row.resolved_at),
  };
}

async function documentIsMatchedToLoad(
  client: PoolClient,
  organizationId: string,
  documentId: string,
  loadId: string,
): Promise<boolean> {
  const found = await client.query(
    `SELECT 1 FROM document_matches
     WHERE organization_id = $1 AND document_id = $2 AND load_id = $3`,
    [organizationId, documentId, loadId],
  );
  return found.rows.length > 0;
}

/** Run a verification against the current rate confirmation. */
export async function verifyInvoiceRate(
  organizationId: string,
  userId: string,
  invoiceId: string,
): Promise<{ check: Record<string, unknown>; discrepancies: Record<string, unknown>[] }> {
  return withTransaction(async (client) => {
    const invoice = await getInvoice(organizationId, invoiceId);
    if (!invoice) throw notFound('Invoice not found');
    const items = await getInvoiceItems(organizationId, invoiceId);
    const rateCon = await client.query<RateConfirmationMoney>(
      `SELECT id, version, line_haul_cents, fuel_surcharge_cents, accessorial_cents,
              total_rate_cents
       FROM rate_confirmations
       WHERE load_id = $1 AND organization_id = $2 AND is_current = TRUE`,
      [invoice.load_id, organizationId],
    );
    if (rateCon.rows.length === 0)
      throw conflict('This load has no current rate confirmation to verify against');
    const rc = rateCon.rows[0];

    const verified = new Set<string>();
    for (const item of items) {
      if (!item.supporting_document_id) continue;
      if (
        await documentIsMatchedToLoad(
          client,
          organizationId,
          item.supporting_document_id,
          invoice.load_id,
        )
      )
        verified.add(item.supporting_document_id);
    }
    const { comparison, discrepancies } = compareInvoiceToRate(items, rc, verified);

    await client.query(
      `UPDATE invoice_rate_checks SET is_current = FALSE
       WHERE invoice_id = $1 AND organization_id = $2 AND is_current = TRUE`,
      [invoiceId, organizationId],
    );
    const check = await client.query<RateCheckRow>(
      `INSERT INTO invoice_rate_checks
         (organization_id, invoice_id, rate_confirmation_id, rate_confirmation_version,
          status, comparison, checked_by, is_current)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE)
       RETURNING id, organization_id, invoice_id, rate_confirmation_id,
                 rate_confirmation_version, status, comparison, checked_by,
                 is_current, created_at`,
      [
        organizationId,
        invoiceId,
        rc.id,
        rc.version,
        discrepancies.length === 0 ? 'match' : 'mismatch',
        JSON.stringify(comparison),
        userId,
      ],
    );
    const checkRow = check.rows[0];
    const inserted: RateDiscrepancyRow[] = [];
    for (const d of discrepancies) {
      const row = await client.query<RateDiscrepancyRow>(
        `INSERT INTO invoice_rate_discrepancies
           (organization_id, invoice_id, rate_check_id, type, severity, status,
            field, expected_cents, actual_cents, detail, created_by)
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7, $8, $9, $10)
         RETURNING id, organization_id, invoice_id, rate_check_id, type, severity,
                   status, field, expected_cents, actual_cents, detail,
                   resolution_note, created_by, resolved_by, created_at, resolved_at`,
        [
          organizationId,
          invoiceId,
          checkRow.id,
          d.type,
          d.severity,
          d.field,
          d.expected_cents,
          d.actual_cents,
          JSON.stringify(d.detail),
          userId,
        ],
      );
      inserted.push(row.rows[0]);
    }
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.rate_verified',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: {
          status: checkRow.status,
          discrepancy_count: discrepancies.length,
          rate_confirmation_version: rc.version,
        },
      },
      client,
    );
    return {
      check: serializeCheck(checkRow),
      discrepancies: inserted.map(serializeDiscrepancy),
    };
  });
}

export async function getLatestRateCheck(
  organizationId: string,
  invoiceId: string,
): Promise<RateCheckRow | null> {
  return queryOne<RateCheckRow>(
    `SELECT id, organization_id, invoice_id, rate_confirmation_id,
            rate_confirmation_version, status, comparison, checked_by,
            is_current, created_at
     FROM invoice_rate_checks
     WHERE invoice_id = $1 AND organization_id = $2 AND is_current = TRUE`,
    [invoiceId, organizationId],
  );
}

export async function listRateChecks(
  organizationId: string,
  invoiceId: string,
): Promise<RateCheckRow[]> {
  return query<RateCheckRow>(
    `SELECT id, organization_id, invoice_id, rate_confirmation_id,
            rate_confirmation_version, status, comparison, checked_by,
            is_current, created_at
     FROM invoice_rate_checks
     WHERE invoice_id = $1 AND organization_id = $2 ORDER BY created_at DESC, id DESC`,
    [invoiceId, organizationId],
  );
}

export async function getRateDiscrepancies(
  organizationId: string,
  invoiceId: string,
  status?: 'open' | 'resolved' | 'dismissed',
): Promise<RateDiscrepancyRow[]> {
  const params: unknown[] = [invoiceId, organizationId];
  let where = `invoice_id = $1 AND organization_id = $2`;
  if (status) {
    params.push(status);
    where += ` AND status = $${params.length}`;
  }
  return query<RateDiscrepancyRow>(
    `SELECT id, organization_id, invoice_id, rate_check_id, type, severity,
            status, field, expected_cents, actual_cents, detail,
            resolution_note, created_by, resolved_by, created_at, resolved_at
     FROM invoice_rate_discrepancies WHERE ${where} ORDER BY created_at, id`,
    params,
  );
}

/** Resolve or dismiss one open discrepancy, with a mandatory note. */
export async function decideRateDiscrepancy(
  organizationId: string,
  userId: string,
  discrepancyId: string,
  decision: 'resolved' | 'dismissed',
  note: string,
): Promise<RateDiscrepancyRow> {
  if (!note.trim()) throw validationError('A resolution needs a note explaining it');
  return withTransaction(async (client) => {
    const found = await client.query<RateDiscrepancyRow>(
      `SELECT id, organization_id, invoice_id, rate_check_id, type, severity,
              status, field, expected_cents, actual_cents, detail,
              resolution_note, created_by, resolved_by, created_at, resolved_at
       FROM invoice_rate_discrepancies
       WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [discrepancyId, organizationId],
    );
    if (found.rows.length === 0) throw notFound('Rate discrepancy not found');
    const row = found.rows[0];
    if (row.status !== 'open') throw conflict(`This discrepancy is already ${row.status}`);
    const updated = await client.query<RateDiscrepancyRow>(
      `UPDATE invoice_rate_discrepancies
       SET status = $1, resolution_note = $2, resolved_by = $3, resolved_at = now()
       WHERE id = $4 AND organization_id = $5
       RETURNING id, organization_id, invoice_id, rate_check_id, type, severity,
                 status, field, expected_cents, actual_cents, detail,
                 resolution_note, created_by, resolved_by, created_at, resolved_at`,
      [decision, note, userId, discrepancyId, organizationId],
    );
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.rate_discrepancy_decided',
        subject_type: 'invoice',
        subject_id: row.invoice_id,
        details: { discrepancy_id: discrepancyId, type: row.type, decision },
      },
      client,
    );
    return updated.rows[0];
  });
}

/** Open rate discrepancies block approval/submission (used by v0.6.2/v0.6.3). */
export async function hasOpenRateDiscrepancies(
  organizationId: string,
  invoiceId: string,
): Promise<boolean> {
  // Only the current check blocks the gates: a re-run supersedes the
  // previous check's findings (they stay in history, open, as the
  // record of what that check found). Counting every run's open rows
  // would block an invoice forever after one mismatch, even after the
  // draft was corrected and re-verified as a match.
  const rows = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM invoice_rate_discrepancies d
     JOIN invoice_rate_checks c ON c.id = d.rate_check_id
     WHERE d.invoice_id = $1 AND d.organization_id = $2 AND d.status = 'open'
       AND c.is_current = TRUE`,
    [invoiceId, organizationId],
  );
  return Number(rows[0].count) > 0;
}

export { serializeCheck as serializeRateCheck, serializeDiscrepancy as serializeRateDiscrepancy };
