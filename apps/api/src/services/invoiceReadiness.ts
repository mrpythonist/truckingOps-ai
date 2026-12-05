import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { getLoadPaperwork } from './documentMatching';
import { getInvoice, getInvoiceItems } from './invoiceService';
import { compareInvoiceToRate, getLatestRateCheck } from './invoiceRateVerification';

/**
 * Supporting document validation (v0.6.2).
 *
 * Before an invoice moves toward submission, the packet must be
 * complete:
 * - a signed POD, or a signed BOL serving as the POD (the Phase 4
 *   rule, reused from getLoadPaperwork);
 * - a BOL;
 * - proof for every claimed accessorial charge beyond what the rate
 *   confirmation covers (reuses the v0.6.1 comparison);
 * - a rate verification that exists and has no open discrepancies;
 * - the billing information needed to send the invoice.
 *
 * A readiness run is a snapshot. Error gaps block submission; warnings
 * do not. A gap is cleared by resolving/dismissing it with a note, or
 * by fixing the packet and re-running the check.
 */

export type ReadinessGapType =
  'missing_pod' | 'missing_bol' | 'missing_receipt' | 'rate_unverified' | 'missing_information';

export interface ReadinessGapInput {
  type: ReadinessGapType;
  severity: 'error' | 'warning';
  detail: Record<string, unknown>;
}

export interface ReadinessChecks {
  pod: { satisfied: boolean; document_ids: string[] };
  bol: { satisfied: boolean; document_ids: string[] };
  receipts: {
    checked: boolean;
    unverified_charges: Array<{ description: string; amount_cents: number }>;
  };
  rate: { verified: boolean; status: string | null; open_discrepancies: number };
  billing: { has_target: boolean; has_billing_email: boolean };
}

export interface ReadinessRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  status: 'ready' | 'blocked';
  checks: ReadinessChecks;
  checked_by: string | null;
  is_current: boolean;
  created_at: string;
}

export interface ReadinessGapRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  readiness_id: string;
  type: ReadinessGapType;
  severity: 'error' | 'warning';
  status: 'open' | 'resolved' | 'dismissed';
  detail: Record<string, unknown>;
  resolution_note: string | null;
  created_by: string | null;
  resolved_by: string | null;
  created_at: string;
  resolved_at: string | null;
}

function toIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function serializeReadiness(row: ReadinessRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at) };
}

function serializeGap(row: ReadinessGapRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at), resolved_at: toIso(row.resolved_at) };
}

/** Pure evaluation: the same rules live in the Python invoice_agent mirror. */
export function evaluateReadiness(input: {
  podSatisfied: boolean;
  podDocumentIds: string[];
  bolSatisfied: boolean;
  bolDocumentIds: string[];
  rateCheckStatus: string | null;
  openRateDiscrepancies: number;
  unverifiedCharges: Array<{ description: string; amount_cents: number }>;
  receiptsChecked: boolean;
  hasBillingTarget: boolean;
  hasBillingEmail: boolean;
}): { checks: ReadinessChecks; gaps: ReadinessGapInput[]; status: 'ready' | 'blocked' } {
  const checks: ReadinessChecks = {
    pod: { satisfied: input.podSatisfied, document_ids: input.podDocumentIds },
    bol: { satisfied: input.bolSatisfied, document_ids: input.bolDocumentIds },
    receipts: {
      checked: input.receiptsChecked,
      unverified_charges: input.unverifiedCharges,
    },
    rate: {
      verified:
        input.rateCheckStatus === 'match' ||
        (input.rateCheckStatus === 'mismatch' && input.openRateDiscrepancies === 0),
      status: input.rateCheckStatus,
      open_discrepancies: input.openRateDiscrepancies,
    },
    billing: {
      has_target: input.hasBillingTarget,
      has_billing_email: input.hasBillingEmail,
    },
  };
  const gaps: ReadinessGapInput[] = [];
  if (!input.podSatisfied)
    gaps.push({
      type: 'missing_pod',
      severity: 'error',
      detail: { message: 'No signed POD matched to this load' },
    });
  if (!input.bolSatisfied)
    gaps.push({
      type: 'missing_bol',
      severity: 'error',
      detail: { message: 'No BOL matched to this load' },
    });
  if (!checks.rate.verified)
    gaps.push({
      type: 'rate_unverified',
      severity: 'error',
      detail: {
        message:
          input.rateCheckStatus === null
            ? 'No rate verification has been run for this invoice'
            : `Rate verification is ${input.rateCheckStatus} with ${input.openRateDiscrepancies} open discrepanc(ies)`,
        open_discrepancies: input.openRateDiscrepancies,
      },
    });
  for (const charge of input.unverifiedCharges)
    gaps.push({
      type: 'missing_receipt',
      severity: 'error',
      detail: {
        message: `No supporting document matched for "${charge.description}"`,
        description: charge.description,
        amount_cents: charge.amount_cents,
      },
    });
  if (!input.hasBillingTarget)
    gaps.push({
      type: 'missing_information',
      severity: 'error',
      detail: {
        message: 'The invoice has no broker or customer to bill',
        field: 'broker_id/customer_id',
      },
    });
  if (!input.hasBillingEmail)
    gaps.push({
      type: 'missing_information',
      severity: 'warning',
      detail: {
        message: 'The rate confirmation has no billing email; email submission will need one',
        field: 'billing_email',
      },
    });
  const status = gaps.some((g) => g.severity === 'error') ? 'blocked' : 'ready';
  return { checks, gaps, status };
}

/** Run a readiness check against the live packet. */
export async function checkInvoiceReadiness(
  organizationId: string,
  userId: string,
  invoiceId: string,
): Promise<{ readiness: Record<string, unknown>; gaps: Record<string, unknown>[] }> {
  return withTransaction(async (client) => {
    const invoice = await getInvoice(organizationId, invoiceId);
    if (!invoice) throw notFound('Invoice not found');
    const paperwork = await getLoadPaperwork(organizationId, invoice.load_id);
    const podItem = paperwork.items.find((i) => i.type === 'pod');
    const bolItem = paperwork.items.find((i) => i.type === 'bol');

    const rateCheck = await getLatestRateCheck(organizationId, invoiceId);
    const openRateDiscrepancies = rateCheck
      ? await countOpenRateDiscrepancies(organizationId, invoiceId)
      : 0;

    // Receipts can only be evaluated once a rate check exists: the
    // comparison is what separates covered accessorials from excess
    // charges that need proof.
    let unverifiedCharges: Array<{ description: string; amount_cents: number }> = [];
    let receiptsChecked = false;
    if (rateCheck) {
      const items = await getInvoiceItems(organizationId, invoiceId);
      const rcRow = await client.query<{
        line_haul_cents: number;
        fuel_surcharge_cents: number;
        accessorial_cents: number;
        total_rate_cents: number;
      }>(
        `SELECT line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents
         FROM rate_confirmations WHERE id = $1 AND organization_id = $2`,
        [rateCheck.rate_confirmation_id, organizationId],
      );
      if (rcRow.rows.length > 0) {
        const rc = rcRow.rows[0];
        const verifiedDocs = new Set<string>();
        for (const item of items) {
          if (!item.supporting_document_id) continue;
          const matched = await client.query(
            `SELECT 1 FROM document_matches
             WHERE organization_id = $1 AND document_id = $2 AND load_id = $3`,
            [organizationId, item.supporting_document_id, invoice.load_id],
          );
          if (matched.rows.length > 0) verifiedDocs.add(item.supporting_document_id);
        }
        const { comparison } = compareInvoiceToRate(
          items,
          {
            ...rc,
            id: rateCheck.rate_confirmation_id,
            version: rateCheck.rate_confirmation_version,
          },
          verifiedDocs,
        );
        unverifiedCharges = comparison.extra_charges
          .filter((c) => !c.verified)
          .map((c) => ({ description: c.description, amount_cents: c.amount_cents }));
        receiptsChecked = true;
      }
    }

    const rcBilling = await client.query<{ billing_email: string | null }>(
      `SELECT billing_email FROM rate_confirmations
       WHERE load_id = $1 AND organization_id = $2 AND is_current = TRUE`,
      [invoice.load_id, organizationId],
    );
    const { checks, gaps, status } = evaluateReadiness({
      podSatisfied: podItem?.satisfied ?? false,
      podDocumentIds: podItem?.document_ids ?? [],
      bolSatisfied: bolItem?.satisfied ?? false,
      bolDocumentIds: bolItem?.document_ids ?? [],
      rateCheckStatus: rateCheck?.status ?? null,
      openRateDiscrepancies,
      unverifiedCharges,
      receiptsChecked,
      hasBillingTarget: invoice.broker_id !== null || invoice.customer_id !== null,
      hasBillingEmail: !!rcBilling.rows[0]?.billing_email,
    });

    await client.query(
      `UPDATE invoice_readiness SET is_current = FALSE
       WHERE invoice_id = $1 AND organization_id = $2 AND is_current = TRUE`,
      [invoiceId, organizationId],
    );
    const inserted = await client.query<ReadinessRow>(
      `INSERT INTO invoice_readiness
         (organization_id, invoice_id, status, checks, checked_by, is_current)
       VALUES ($1, $2, $3, $4, $5, TRUE)
       RETURNING id, organization_id, invoice_id, status, checks, checked_by,
                 is_current, created_at`,
      [organizationId, invoiceId, status, JSON.stringify(checks), userId],
    );
    const readiness = inserted.rows[0];
    const gapRows: ReadinessGapRow[] = [];
    for (const gap of gaps) {
      const row = await client.query<ReadinessGapRow>(
        `INSERT INTO invoice_readiness_gaps
           (organization_id, invoice_id, readiness_id, type, severity, status, detail, created_by)
         VALUES ($1, $2, $3, $4, $5, 'open', $6, $7)
         RETURNING id, organization_id, invoice_id, readiness_id, type, severity,
                   status, detail, resolution_note, created_by, resolved_by,
                   created_at, resolved_at`,
        [
          organizationId,
          invoiceId,
          readiness.id,
          gap.type,
          gap.severity,
          JSON.stringify(gap.detail),
          userId,
        ],
      );
      gapRows.push(row.rows[0]);
    }
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.readiness_checked',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: { status, gap_count: gaps.length },
      },
      client,
    );
    return {
      readiness: serializeReadiness(readiness),
      gaps: gapRows.map(serializeGap),
    };
  });
}

async function countOpenRateDiscrepancies(
  organizationId: string,
  invoiceId: string,
): Promise<number> {
  const rows = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM invoice_rate_discrepancies
     WHERE invoice_id = $1 AND organization_id = $2 AND status = 'open'`,
    [invoiceId, organizationId],
  );
  return Number(rows[0].count);
}

export async function getLatestReadiness(
  organizationId: string,
  invoiceId: string,
): Promise<ReadinessRow | null> {
  return queryOne<ReadinessRow>(
    `SELECT id, organization_id, invoice_id, status, checks, checked_by,
            is_current, created_at
     FROM invoice_readiness
     WHERE invoice_id = $1 AND organization_id = $2 AND is_current = TRUE`,
    [invoiceId, organizationId],
  );
}

export async function listReadiness(
  organizationId: string,
  invoiceId: string,
): Promise<ReadinessRow[]> {
  return query<ReadinessRow>(
    `SELECT id, organization_id, invoice_id, status, checks, checked_by,
            is_current, created_at
     FROM invoice_readiness
     WHERE invoice_id = $1 AND organization_id = $2 ORDER BY created_at DESC, id DESC`,
    [invoiceId, organizationId],
  );
}

export async function getReadinessGaps(
  organizationId: string,
  invoiceId: string,
  status?: 'open' | 'resolved' | 'dismissed',
): Promise<ReadinessGapRow[]> {
  const params: unknown[] = [invoiceId, organizationId];
  let where = `invoice_id = $1 AND organization_id = $2`;
  if (status) {
    params.push(status);
    where += ` AND status = $${params.length}`;
  }
  return query<ReadinessGapRow>(
    `SELECT id, organization_id, invoice_id, readiness_id, type, severity,
            status, detail, resolution_note, created_by, resolved_by,
            created_at, resolved_at
     FROM invoice_readiness_gaps WHERE ${where} ORDER BY created_at, id`,
    params,
  );
}

/** Resolve or dismiss one open gap, with a mandatory note. */
export async function decideReadinessGap(
  organizationId: string,
  userId: string,
  gapId: string,
  decision: 'resolved' | 'dismissed',
  note: string,
): Promise<ReadinessGapRow> {
  if (!note.trim()) throw validationError('A resolution needs a note explaining it');
  return withTransaction(async (client) => {
    const found = await client.query<ReadinessGapRow>(
      `SELECT id, organization_id, invoice_id, readiness_id, type, severity,
              status, detail, resolution_note, created_by, resolved_by,
              created_at, resolved_at
       FROM invoice_readiness_gaps
       WHERE id = $1 AND organization_id = $2 FOR UPDATE`,
      [gapId, organizationId],
    );
    if (found.rows.length === 0) throw notFound('Readiness gap not found');
    const row = found.rows[0];
    if (row.status !== 'open') throw conflict(`This gap is already ${row.status}`);
    const updated = await client.query<ReadinessGapRow>(
      `UPDATE invoice_readiness_gaps
       SET status = $1, resolution_note = $2, resolved_by = $3, resolved_at = now()
       WHERE id = $4 AND organization_id = $5
       RETURNING id, organization_id, invoice_id, readiness_id, type, severity,
                 status, detail, resolution_note, created_by, resolved_by,
                 created_at, resolved_at`,
      [decision, note, userId, gapId, organizationId],
    );
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.readiness_gap_decided',
        subject_type: 'invoice',
        subject_id: row.invoice_id,
        details: { gap_id: gapId, type: row.type, decision },
      },
      client,
    );
    return updated.rows[0];
  });
}

/**
 * An invoice is ready to move toward approval/submission when its latest
 * readiness run is current, says ready, and no error gap from THAT run
 * is still open. Gaps from superseded runs stay in history but do not
 * block: a re-run that finds the packet complete supersedes them, just
 * as a re-run rate check supersedes its old discrepancies.
 */
export async function isInvoiceReady(organizationId: string, invoiceId: string): Promise<boolean> {
  const latest = await getLatestReadiness(organizationId, invoiceId);
  if (!latest || latest.status !== 'ready') return false;
  const openErrors = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM invoice_readiness_gaps
     WHERE invoice_id = $1 AND organization_id = $2 AND status = 'open'
       AND severity = 'error' AND readiness_id = $3`,
    [invoiceId, organizationId, latest.id],
  );
  return Number(openErrors[0].count) === 0;
}

export { serializeReadiness as serializeInvoiceReadiness, serializeGap as serializeReadinessGap };
