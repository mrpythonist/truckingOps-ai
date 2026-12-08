import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound } from '../errors';
import { audit } from './auditService';
import { buildInvoicePdf, type InvoicePdfInput } from './invoicePdf';
import { isInvoiceReady } from './invoiceReadiness';
import { getLatestRateCheck, hasOpenRateDiscrepancies } from './invoiceRateVerification';
import { getInvoice, getInvoiceDetail, getInvoiceItems, transitionInvoice } from './invoiceService';

/**
 * Invoice generation (v0.6.3).
 *
 * Drafts are generated from the load and its rate confirmation (the
 * v0.6.0 create endpoint); this version adds the printable PDF, the
 * customer-specific templates that word it, and the human-approval gate:
 * an invoice reaches the approval center only when its rate is verified
 * and its packet is ready. Approval itself happens in the approval
 * center with MFA step-up — never through a direct endpoint.
 */

export interface InvoiceTemplateRow {
  id: string;
  organization_id: string;
  customer_id: string | null;
  name: string;
  is_default: boolean;
  header_text: string | null;
  footer_text: string | null;
  payment_instructions: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const BUILT_IN_TEMPLATE = {
  name: 'Default',
  header_text: null as string | null,
  footer_text: 'Thank you for your business.',
  payment_instructions:
    'Payment due within the terms shown. Please reference the invoice number on your payment.',
  notes: null as string | null,
};

function toDateString(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) {
    // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
    // and shifts the day back in timezones east of UTC. Format from local
    // parts so the calendar date round-trips in any timezone.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(value).slice(0, 10);
}

function toIso(value: unknown): string | null {
  if (value == null) return null;
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

export function serializeTemplate(row: InvoiceTemplateRow): Record<string, unknown> {
  return {
    ...row,
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

/** Customer template first, then the organization default, then built-in. */
export async function selectTemplate(
  organizationId: string,
  customerId: string | null,
): Promise<InvoiceTemplateRow | null> {
  if (customerId) {
    const byCustomer = await queryOne<InvoiceTemplateRow>(
      `SELECT id, organization_id, customer_id, name, is_default, header_text,
              footer_text, payment_instructions, notes, created_by, created_at, updated_at
       FROM invoice_templates WHERE organization_id = $1 AND customer_id = $2`,
      [organizationId, customerId],
    );
    if (byCustomer) return byCustomer;
  }
  return queryOne<InvoiceTemplateRow>(
    `SELECT id, organization_id, customer_id, name, is_default, header_text,
            footer_text, payment_instructions, notes, created_by, created_at, updated_at
     FROM invoice_templates
     WHERE organization_id = $1 AND customer_id IS NULL AND is_default = TRUE`,
    [organizationId],
  );
}

export interface CreateTemplateInput {
  customer_id?: string | null;
  name: string;
  is_default?: boolean;
  header_text?: string | null;
  footer_text?: string | null;
  payment_instructions?: string | null;
  notes?: string | null;
}

export async function createTemplate(
  organizationId: string,
  userId: string,
  input: CreateTemplateInput,
): Promise<InvoiceTemplateRow> {
  return withTransaction(async (client) => {
    if (input.customer_id) {
      const customer = await client.query(
        `SELECT id FROM customers WHERE id = $1 AND organization_id = $2`,
        [input.customer_id, organizationId],
      );
      if (customer.rows.length === 0) throw notFound('Customer not found');
      const existing = await client.query(
        `SELECT id FROM invoice_templates
         WHERE organization_id = $1 AND customer_id = $2`,
        [organizationId, input.customer_id],
      );
      if (existing.rows.length > 0) throw conflict('This customer already has a template');
    }
    if (input.is_default && !input.customer_id) {
      await client.query(
        `UPDATE invoice_templates SET is_default = FALSE, updated_at = now()
         WHERE organization_id = $1 AND customer_id IS NULL AND is_default = TRUE`,
        [organizationId],
      );
    }
    const inserted = await client.query<InvoiceTemplateRow>(
      `INSERT INTO invoice_templates
         (organization_id, customer_id, name, is_default, header_text,
          footer_text, payment_instructions, notes, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       RETURNING id, organization_id, customer_id, name, is_default, header_text,
                 footer_text, payment_instructions, notes, created_by, created_at, updated_at`,
      [
        organizationId,
        input.customer_id ?? null,
        input.name,
        input.is_default ?? false,
        input.header_text ?? null,
        input.footer_text ?? null,
        input.payment_instructions ?? null,
        input.notes ?? null,
        userId,
      ],
    );
    return inserted.rows[0];
  });
}

export async function listTemplates(organizationId: string): Promise<InvoiceTemplateRow[]> {
  return query<InvoiceTemplateRow>(
    `SELECT id, organization_id, customer_id, name, is_default, header_text,
            footer_text, payment_instructions, notes, created_by, created_at, updated_at
     FROM invoice_templates WHERE organization_id = $1 ORDER BY created_at, id`,
    [organizationId],
  );
}

export async function getTemplate(
  organizationId: string,
  templateId: string,
): Promise<InvoiceTemplateRow | null> {
  return queryOne<InvoiceTemplateRow>(
    `SELECT id, organization_id, customer_id, name, is_default, header_text,
            footer_text, payment_instructions, notes, created_by, created_at, updated_at
     FROM invoice_templates WHERE id = $1 AND organization_id = $2`,
    [templateId, organizationId],
  );
}

/** Generate the printable PDF for an invoice (on demand, never stored). */
export async function generateInvoicePdf(
  organizationId: string,
  invoiceId: string,
): Promise<{ pdf: Buffer; pages: number; templateName: string; invoiceNumber: string }> {
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Invoice not found');
  if (invoice.status === 'void') throw conflict('A void invoice has no printable PDF');
  const items = await getInvoiceItems(organizationId, invoiceId);
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE id = $1`, [
    organizationId,
  ]);
  const parties = await queryOne<{
    broker_name: string | null;
    customer_name: string | null;
    load_number: string | null;
    rate_con_number: string | null;
  }>(
    `SELECT b.name AS broker_name, c.name AS customer_name, l.load_number,
            rc.rate_con_number
     FROM invoices i
     LEFT JOIN brokers b ON b.id = i.broker_id
     LEFT JOIN customers c ON c.id = i.customer_id
     LEFT JOIN loads l ON l.id = i.load_id
     LEFT JOIN rate_confirmations rc ON rc.id = i.rate_confirmation_id
     WHERE i.id = $1 AND i.organization_id = $2`,
    [invoiceId, organizationId],
  );
  const template = await selectTemplate(organizationId, invoice.customer_id);
  const wording = template ?? BUILT_IN_TEMPLATE;
  const input: InvoicePdfInput = {
    organizationName: org?.name ?? 'TruckingOps Carrier',
    invoiceNumber: invoice.invoice_number,
    status: invoice.status,
    loadNumber: parties?.load_number ?? null,
    rateConfirmationNumber: parties?.rate_con_number ?? null,
    billToName: parties?.customer_name ?? parties?.broker_name ?? null,
    issueDate: toDateString(invoice.issue_date),
    dueDate: toDateString(invoice.due_date),
    currency: invoice.currency,
    lineItems: items.map((item) => ({
      description: item.description,
      category: item.category,
      amountCents: item.amount_cents,
    })),
    lineHaulCents: invoice.line_haul_cents,
    fuelSurchargeCents: invoice.fuel_surcharge_cents,
    accessorialCents: invoice.accessorial_cents,
    totalCents: invoice.total_cents,
    headerText: wording.header_text,
    footerText: wording.footer_text,
    paymentInstructions: wording.payment_instructions,
    notes: wording.notes,
    templateName: wording.name,
  };
  // Totals printed are the invoice totals: the writer never computes money.
  const { pdf, pages } = buildInvoicePdf(input);
  return { pdf, pages, templateName: wording.name, invoiceNumber: invoice.invoice_number };
}

export interface SubmitForApprovalResult {
  invoice: Record<string, unknown>;
  approvalId: string;
}

/**
 * Submit a draft for human approval. The gates are the point of this
 * version: the rate must be verified with no open discrepancies, and
 * the packet must be ready. The approval is created in the approval
 * center (subject_type `invoice_draft`) with the rate comparison and
 * readiness summary in its payload, so the approver sees the draft,
 * the rate comparison and every line item with its supporting document.
 * The invoice moves to pending_approval; the approval center decides
 * it (MFA step-up), never a direct endpoint.
 */
export async function submitInvoiceForApproval(
  organizationId: string,
  userId: string,
  userEmail: string,
  invoiceId: string,
  note?: string,
): Promise<SubmitForApprovalResult> {
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Invoice not found');
  if (invoice.status !== 'draft')
    throw conflict(
      `Only a draft invoice can be submitted for approval (invoice is '${invoice.status}')`,
    );

  const rateCheck = await getLatestRateCheck(organizationId, invoiceId);
  if (!rateCheck)
    throw conflict('Run a rate verification before submitting this invoice for approval');
  if (await hasOpenRateDiscrepancies(organizationId, invoiceId)) {
    const open = await query<{ type: string }>(
      `SELECT d.type FROM invoice_rate_discrepancies d
       JOIN invoice_rate_checks c ON c.id = d.rate_check_id
       WHERE d.invoice_id = $1 AND d.organization_id = $2 AND d.status = 'open'
         AND c.is_current = TRUE ORDER BY d.created_at`,
      [invoiceId, organizationId],
    );
    throw conflict(`Open rate discrepancies block approval: ${open.map((r) => r.type).join(', ')}`);
  }
  if (!(await isInvoiceReady(organizationId, invoiceId))) {
    const gaps = await query<{ type: string }>(
      `SELECT g.type FROM invoice_readiness_gaps g
       JOIN invoice_readiness r ON r.id = g.readiness_id
       WHERE g.invoice_id = $1 AND g.organization_id = $2 AND g.status = 'open'
         AND g.severity = 'error' AND r.is_current = TRUE
       ORDER BY g.created_at`,
      [invoiceId, organizationId],
    );
    const names = gaps.map((r) => r.type);
    throw conflict(
      names.length > 0
        ? `The invoice packet is not ready: ${names.join(', ')}. Run a readiness check for detail.`
        : 'The invoice packet is not ready. Run a readiness check first.',
    );
  }

  const items = await getInvoiceItems(organizationId, invoiceId);
  const readiness = await queryOne<{ status: string; checks: Record<string, unknown> }>(
    `SELECT status, checks FROM invoice_readiness
     WHERE invoice_id = $1 AND organization_id = $2 AND is_current = TRUE`,
    [invoiceId, organizationId],
  );

  const approvalId = await withTransaction(async (client) => {
    const approval = await client.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'invoice_draft', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        invoiceId,
        userEmail,
        JSON.stringify({
          invoice_number: invoice.invoice_number,
          total_cents: invoice.total_cents,
          currency: invoice.currency,
          rate_check: {
            status: rateCheck.status,
            rate_confirmation_version: rateCheck.rate_confirmation_version,
            comparison: rateCheck.comparison,
          },
          readiness: readiness ? { status: readiness.status, checks: readiness.checks } : null,
          line_items: items.map((item) => ({
            description: item.description,
            category: item.category,
            amount_cents: item.amount_cents,
            supporting_document_id: item.supporting_document_id,
          })),
          note: note ?? null,
        }),
      ],
    );
    await transitionInvoice(organizationId, userId, invoiceId, 'pending_approval', {
      note: note ?? `Submitted for approval (${approval.rows[0].id})`,
      client,
    });
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.approval_requested',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: { approval_id: approval.rows[0].id },
      },
      client,
    );
    return approval.rows[0].id;
  });
  // Read the detail after commit: the transition above is only visible then.
  const detail = await getInvoiceDetail(organizationId, invoiceId);
  return { invoice: detail!, approvalId };
}
