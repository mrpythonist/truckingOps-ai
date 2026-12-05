import { config } from '../config';
import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { getConnection } from './accountingService';
import { sendEmail } from './emailService';
import { generateInvoicePdf } from './invoiceGeneration';
import { getInvoice, transitionInvoice } from './invoiceService';
import { syncInvoiceToQbo } from './accountingService';

/**
 * Invoice submission (v0.6.5).
 *
 * An approved invoice leaves the platform only through an authorized
 * channel — QuickBooks (the v0.6.4 sync), broker email, factoring, or
 * a manual record of a submission done outside the platform. Every
 * submission is requested here and approved in the approval center
 * (subject_type `invoice_submission`, MFA step-up) before it executes;
 * the approval itself never executes anything. Execution happens after
 * the approval decision commits, and its real outcome is recorded on
 * the submission — approval is not delivery.
 *
 * Honesty rules for the channels:
 * - QuickBooks: the invoice is created in QuickBooks; the invoice
 *   moves approved -> submitted with the QuickBooks id as the
 *   external reference.
 * - Email: with EMAIL_MODE=log the message is logged, never sent —
 *   the invoice still moves to 'submitted' (handed to the email
 *   channel), but the submission record is the truth about delivery:
 *   transport `log`, attempt detail `logged-not-sent`, no external
 *   reference. The office confirms actual receipt with mark-sent.
 *   The mailer has no attachment support yet, so the email carries
 *   the invoice summary, not the PDF.
 * - Factoring / manual: the office did the outside step and records
 *   its reference here; execution records the reference and moves
 *   the invoice approved -> submitted.
 */

export const SUBMISSION_CHANNELS = ['quickbooks', 'email', 'factoring', 'manual'] as const;
export type SubmissionChannel = (typeof SUBMISSION_CHANNELS)[number];

export type SubmissionStatus =
  'pending' | 'executing' | 'submitted' | 'accepted' | 'rejected' | 'failed' | 'cancelled';

export interface InvoiceSubmissionRow {
  id: string;
  organization_id: string;
  invoice_id: string;
  channel: SubmissionChannel;
  status: SubmissionStatus;
  recipient: string | null;
  external_reference: string | null;
  factor: string | null;
  transport: 'qbo' | 'log' | 'smtp' | 'manual' | null;
  approval_id: string | null;
  submitted_by: string | null;
  error: string | null;
  attempt_count: number;
  submitted_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubmissionAttemptRow {
  id: string;
  organization_id: string;
  submission_id: string;
  attempt: number;
  status: 'submitted' | 'accepted' | 'rejected' | 'failed';
  detail: Record<string, unknown>;
  error: string | null;
  created_at: string;
}

const SUBMISSION_COLUMNS = `id, organization_id, invoice_id, channel, status,
  recipient, external_reference, factor, transport, approval_id, submitted_by,
  error, attempt_count, submitted_at, created_at, updated_at`;

function toIso(value: Date | string | null): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : value;
}

export function serializeSubmission(row: InvoiceSubmissionRow): Record<string, unknown> {
  return {
    ...row,
    submitted_at: toIso(row.submitted_at),
    created_at: toIso(row.created_at),
    updated_at: toIso(row.updated_at),
  };
}

export function serializeSubmissionAttempt(row: SubmissionAttemptRow): Record<string, unknown> {
  return { ...row, created_at: toIso(row.created_at) };
}

export async function getSubmission(
  organizationId: string,
  submissionId: string,
): Promise<InvoiceSubmissionRow | null> {
  return queryOne<InvoiceSubmissionRow>(
    `SELECT ${SUBMISSION_COLUMNS} FROM invoice_submissions WHERE id = $1 AND organization_id = $2`,
    [submissionId, organizationId],
  );
}

export async function listSubmissions(
  organizationId: string,
  invoiceId: string,
): Promise<InvoiceSubmissionRow[]> {
  return query<InvoiceSubmissionRow>(
    `SELECT ${SUBMISSION_COLUMNS} FROM invoice_submissions
     WHERE organization_id = $1 AND invoice_id = $2 ORDER BY created_at DESC, id DESC`,
    [organizationId, invoiceId],
  );
}

export async function getSubmissionAttempts(
  organizationId: string,
  submissionId: string,
): Promise<SubmissionAttemptRow[]> {
  return query<SubmissionAttemptRow>(
    `SELECT id, organization_id, submission_id, attempt, status, detail, error, created_at
     FROM invoice_submission_attempts
     WHERE organization_id = $1 AND submission_id = $2 ORDER BY attempt`,
    [organizationId, submissionId],
  );
}

/** Billing email: rate confirmation first, then broker, then customer. */
export async function resolveBillingEmail(
  organizationId: string,
  invoice: { id: string; broker_id: string | null; customer_id: string | null },
): Promise<string | null> {
  const rateCon = await queryOne<{ billing_email: string | null }>(
    `SELECT billing_email FROM rate_confirmations
     WHERE load_id = (SELECT load_id FROM invoices WHERE id = $1)
       AND organization_id = $2 AND is_current = TRUE`,
    [invoice.id, organizationId],
  );
  if (rateCon?.billing_email) return rateCon.billing_email;
  if (invoice.broker_id) {
    const broker = await queryOne<{ billing_email: string | null; email: string | null }>(
      `SELECT billing_email, email FROM brokers WHERE id = $1 AND organization_id = $2`,
      [invoice.broker_id, organizationId],
    );
    if (broker?.billing_email) return broker.billing_email;
    if (broker?.email) return broker.email;
  }
  if (invoice.customer_id) {
    const customer = await queryOne<{ billing_email: string | null; email: string | null }>(
      `SELECT billing_email, email FROM customers WHERE id = $1 AND organization_id = $2`,
      [invoice.customer_id, organizationId],
    );
    if (customer?.billing_email) return customer.billing_email;
    if (customer?.email) return customer.email;
  }
  return null;
}

export interface RequestSubmissionInput {
  channel: SubmissionChannel;
  recipient?: string;
  external_reference?: string;
  factor?: string;
  note?: string;
}

export interface RequestSubmissionResult {
  submission: Record<string, unknown>;
  approval_id: string;
}

/**
 * Request a submission: validate the channel, create the submission
 * (pending) and its approval-center row in one transaction. The
 * invoice stays approved until the approval is decided and the
 * submission executes.
 */
export async function requestSubmission(
  organizationId: string,
  userId: string,
  userEmail: string,
  invoiceId: string,
  input: RequestSubmissionInput,
): Promise<RequestSubmissionResult> {
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Invoice not found');
  if (invoice.status !== 'approved')
    throw conflict(`Only an approved invoice can be submitted (invoice is '${invoice.status}')`);

  let recipient: string | null = input.recipient ?? null;
  let externalReference: string | null = input.external_reference ?? null;
  if (input.channel === 'quickbooks') {
    const connection = await getConnection(organizationId);
    if (!connection || connection.status !== 'connected')
      throw conflict(
        'Connect QuickBooks first: no connected QuickBooks connection exists for this organization.',
      );
  } else if (input.channel === 'email') {
    recipient = recipient ?? (await resolveBillingEmail(organizationId, invoice));
    if (!recipient)
      throw conflict(
        'No billing email for this invoice: set one on the rate confirmation, broker, or customer first.',
      );
  } else if (input.channel === 'factoring') {
    if (!input.factor) throw validationError('A factoring submission needs the factor name.');
    if (!externalReference)
      throw validationError(
        'A factoring submission needs the external reference from the factor (confirmation or submission number).',
      );
  } else if (input.channel === 'manual') {
    if (!externalReference)
      throw validationError(
        'A manual submission needs the external reference for what was done outside the platform.',
      );
  }

  const live = await queryOne<{ id: string; status: string }>(
    `SELECT id, status FROM invoice_submissions
     WHERE organization_id = $1 AND invoice_id = $2 AND channel = $3
       AND status IN ('pending', 'executing', 'submitted')`,
    [organizationId, invoiceId, input.channel],
  );
  if (live)
    throw conflict(
      `A ${input.channel} submission for this invoice is already ${live.status} — resolve it before requesting another.`,
    );

  const result = await withTransaction(async (client) => {
    const submission = await client.query<InvoiceSubmissionRow>(
      `INSERT INTO invoice_submissions
         (organization_id, invoice_id, channel, status, recipient,
          external_reference, factor, submitted_by)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7)
       RETURNING ${SUBMISSION_COLUMNS}`,
      [
        organizationId,
        invoiceId,
        input.channel,
        recipient,
        externalReference,
        input.factor ?? null,
        userId,
      ],
    );
    const submissionRow = submission.rows[0];
    const approval = await client.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'invoice_submission', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        invoiceId,
        userEmail,
        JSON.stringify({
          submission_id: submissionRow.id,
          channel: input.channel,
          recipient,
          external_reference: externalReference,
          factor: input.factor ?? null,
          invoice_number: invoice.invoice_number,
          total_cents: invoice.total_cents,
          currency: invoice.currency,
          note: input.note ?? null,
        }),
      ],
    );
    await client.query(
      `UPDATE invoice_submissions SET approval_id = $2, updated_at = now() WHERE id = $1`,
      [submissionRow.id, approval.rows[0].id],
    );
    await audit(
      {
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.submission_requested',
        subject_type: 'invoice',
        subject_id: invoiceId,
        details: {
          submission_id: submissionRow.id,
          channel: input.channel,
          approval_id: approval.rows[0].id,
        },
      },
      client,
    );
    return { submission: submissionRow, approvalId: approval.rows[0].id };
  });
  const fresh = await getSubmission(organizationId, result.submission.id);
  return { submission: serializeSubmission(fresh!), approval_id: result.approvalId };
}

async function recordAttempt(
  organizationId: string,
  submissionId: string,
  attempt: number,
  status: SubmissionAttemptRow['status'],
  detail: Record<string, unknown>,
  error?: string | null,
): Promise<void> {
  await query(
    `INSERT INTO invoice_submission_attempts
       (organization_id, submission_id, attempt, status, detail, error)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [organizationId, submissionId, attempt, status, JSON.stringify(detail), error ?? null],
  );
}

async function finishSubmission(
  organizationId: string,
  submission: InvoiceSubmissionRow,
  status: SubmissionStatus,
  patch: Record<string, unknown>,
): Promise<InvoiceSubmissionRow> {
  const sets: string[] = [`status = $1`, `updated_at = now()`];
  const params: unknown[] = [status];
  for (const [key, value] of Object.entries(patch)) {
    params.push(value);
    sets.push(`${key} = $${params.length}`);
  }
  params.push(submission.id, organizationId);
  const updated = await queryOne<InvoiceSubmissionRow>(
    `UPDATE invoice_submissions SET ${sets.join(', ')}
     WHERE id = $${params.length - 1} AND organization_id = $${params.length}
     RETURNING ${SUBMISSION_COLUMNS}`,
    params,
  );
  return updated!;
}

export interface ExecutionOutcome {
  status: SubmissionStatus;
  external_reference: string | null;
  transport: string | null;
  error: string | null;
}

/**
 * Execute an approved submission. Called from the approval center
 * after the `invoice_submission` decision commits, and from the retry
 * endpoint. The submission is claimed (pending -> executing) so a
 * concurrent execution cannot run twice; a failure is recorded on
 * the submission with its error and the invoice is left approved.
 */
export async function executeSubmission(
  organizationId: string,
  userId: string,
  submissionId: string,
): Promise<ExecutionOutcome> {
  const claimed = await queryOne<InvoiceSubmissionRow>(
    `UPDATE invoice_submissions
     SET status = 'executing', attempt_count = attempt_count + 1, updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND status = 'pending'
     RETURNING ${SUBMISSION_COLUMNS}`,
    [submissionId, organizationId],
  );
  if (!claimed)
    throw conflict('This submission is not pending execution (it may already have run).');
  const submission = claimed;
  const invoice = await getInvoice(organizationId, submission.invoice_id);
  if (!invoice) throw notFound('Invoice not found');
  if (invoice.status !== 'approved') {
    const finished = await finishSubmission(organizationId, submission, 'failed', {
      error: `Invoice is '${invoice.status}', not approved`,
    });
    await recordAttempt(
      organizationId,
      submission.id,
      submission.attempt_count,
      'failed',
      { channel: submission.channel },
      finished.error,
    );
    throw conflict(`Invoice is '${invoice.status}', not approved`);
  }

  try {
    if (submission.channel === 'quickbooks') {
      const sync = await syncInvoiceToQbo(organizationId, userId, invoice.id);
      await transitionInvoice(organizationId, userId, invoice.id, 'submitted', {
        note: `Submitted to QuickBooks (invoice ${sync.external_invoice_id})`,
        submittedVia: 'quickbooks',
      });
      const finished = await finishSubmission(organizationId, submission, 'submitted', {
        external_reference: sync.external_invoice_id,
        transport: 'qbo',
        submitted_at: new Date().toISOString(),
        error: null,
      });
      await recordAttempt(organizationId, submission.id, submission.attempt_count, 'submitted', {
        channel: 'quickbooks',
        external_invoice_id: sync.external_invoice_id,
        duplicate_sync: sync.duplicate,
      });
      await audit({
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.submission_executed',
        subject_type: 'invoice',
        subject_id: invoice.id,
        details: {
          submission_id: submission.id,
          channel: 'quickbooks',
          external_invoice_id: sync.external_invoice_id,
        },
      });
      return {
        status: finished.status,
        external_reference: finished.external_reference,
        transport: finished.transport,
        error: null,
      };
    }

    if (submission.channel === 'email') {
      const pdf = await generateInvoicePdf(organizationId, invoice.id);
      const loadNumber = await queryOne<{ load_number: string | null }>(
        `SELECT load_number FROM loads WHERE id = $1 AND organization_id = $2`,
        [invoice.load_id, organizationId],
      );
      await sendEmail({
        to: submission.recipient!,
        subject: `Invoice ${invoice.invoice_number} — load ${loadNumber?.load_number ?? invoice.load_id}`,
        body: [
          `Invoice ${invoice.invoice_number} for load ${loadNumber?.load_number ?? ''}`.trim(),
          `Total: ${invoice.currency} ${(invoice.total_cents / 100).toFixed(2)}`,
          `Due: ${invoice.due_date ?? '—'}`,
          '',
          'The printable PDF is available in TruckingOps AI (invoice detail page).',
          'This email carries the invoice summary; PDF attachment support is not built yet.',
        ].join('\n'),
      });
      // EMAIL_MODE=log only logs the message: it was NOT sent. The
      // invoice still moves to 'submitted' (handed to the email
      // channel), but the submission record is the truth about
      // delivery: transport 'log' and attempt detail
      // 'logged-not-sent'. The office confirms actual receipt with
      // mark-sent; until then the invoice is submitted, not sent.
      const transport = config.EMAIL_MODE === 'log' ? 'log' : 'smtp';
      await transitionInvoice(organizationId, userId, invoice.id, 'submitted', {
        note:
          transport === 'log'
            ? 'Email logged only (EMAIL_MODE=log); not actually sent'
            : `Invoice emailed to ${submission.recipient}`,
        submittedVia: 'email',
      });
      const finished = await finishSubmission(organizationId, submission, 'submitted', {
        transport,
        submitted_at: new Date().toISOString(),
        error: null,
      });
      await recordAttempt(organizationId, submission.id, submission.attempt_count, 'submitted', {
        channel: 'email',
        recipient: submission.recipient,
        transport,
        pdf_pages: pdf.pages,
        delivery: transport === 'log' ? 'logged-not-sent' : 'sent',
      });
      await audit({
        organization_id: organizationId,
        user_id: userId,
        actor_type: 'user',
        actor_id: userId,
        action: 'invoice.submission_executed',
        subject_type: 'invoice',
        subject_id: invoice.id,
        details: {
          submission_id: submission.id,
          channel: 'email',
          transport,
          delivery: transport === 'log' ? 'logged-not-sent' : 'sent',
        },
      });
      return {
        status: finished.status,
        external_reference: finished.external_reference,
        transport: finished.transport,
        error: null,
      };
    }

    // factoring / manual: the outside step already happened; execution
    // records the reference and moves the invoice to submitted.
    const via = submission.channel === 'factoring' ? 'factoring' : 'manual';
    await transitionInvoice(organizationId, userId, invoice.id, 'submitted', {
      note:
        submission.channel === 'factoring'
          ? `Submitted to factor ${submission.factor ?? ''} (ref ${submission.external_reference ?? ''})`.trim()
          : `Submitted manually (ref ${submission.external_reference ?? ''})`.trim(),
      submittedVia: via,
      factorId: submission.factor ?? undefined,
    });
    const finished = await finishSubmission(organizationId, submission, 'submitted', {
      transport: 'manual',
      submitted_at: new Date().toISOString(),
      error: null,
    });
    await recordAttempt(organizationId, submission.id, submission.attempt_count, 'submitted', {
      channel: submission.channel,
      external_reference: submission.external_reference,
      factor: submission.factor,
    });
    await audit({
      organization_id: organizationId,
      user_id: userId,
      actor_type: 'user',
      actor_id: userId,
      action: 'invoice.submission_executed',
      subject_type: 'invoice',
      subject_id: invoice.id,
      details: {
        submission_id: submission.id,
        channel: submission.channel,
        external_reference: submission.external_reference,
      },
    });
    return {
      status: finished.status,
      external_reference: finished.external_reference,
      transport: finished.transport,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unknown submission error';
    await finishSubmission(organizationId, submission, 'failed', {
      error: message,
    });
    await recordAttempt(
      organizationId,
      submission.id,
      submission.attempt_count,
      'failed',
      { channel: submission.channel },
      message,
    );
    await audit({
      organization_id: organizationId,
      user_id: userId,
      actor_type: 'user',
      actor_id: userId,
      action: 'invoice.submission_failed',
      subject_type: 'invoice',
      subject_id: invoice.id,
      details: { submission_id: submission.id, channel: submission.channel, error: message },
    });
    throw err;
  }
}

/** Re-attempt a failed submission (the approval already happened). */
export async function retrySubmission(
  organizationId: string,
  userId: string,
  submissionId: string,
): Promise<ExecutionOutcome> {
  const submission = await getSubmission(organizationId, submissionId);
  if (!submission) throw notFound('Submission not found');
  if (submission.status !== 'failed')
    throw conflict(
      `Only a failed submission can be retried (submission is '${submission.status}')`,
    );
  await query(
    `UPDATE invoice_submissions SET status = 'pending', error = NULL, updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [submissionId, organizationId],
  );
  return executeSubmission(organizationId, userId, submissionId);
}

/**
 * Cancel a pending submission. Its approval row is closed as rejected
 * (there is no 'cancelled' approval status) so the approval center
 * never decides a submission that no longer exists.
 */
export async function cancelSubmission(
  organizationId: string,
  userId: string,
  submissionId: string,
): Promise<InvoiceSubmissionRow> {
  const submission = await getSubmission(organizationId, submissionId);
  if (!submission) throw notFound('Submission not found');
  if (submission.status !== 'pending')
    throw conflict(
      `Only a pending submission can be cancelled (submission is '${submission.status}')`,
    );
  const cancelled = await finishSubmission(organizationId, submission, 'cancelled', {});
  if (submission.approval_id) {
    await query(
      `UPDATE approvals SET status = 'rejected', decision = 'rejected', decided_by = $2,
           decided_at = now(), updated_at = now()
       WHERE id = $1 AND organization_id = $3 AND status = 'pending'`,
      [submission.approval_id, userId, organizationId],
    );
  }
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'invoice.submission_cancelled',
    subject_type: 'invoice',
    subject_id: submission.invoice_id,
    details: { submission_id: submission.id, channel: submission.channel },
  });
  return cancelled;
}

/** Called when the approval center rejects an invoice_submission approval. */
export async function markSubmissionRejected(
  organizationId: string,
  submissionId: string,
): Promise<void> {
  await query(
    `UPDATE invoice_submissions SET status = 'rejected', updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND status = 'pending'`,
    [submissionId, organizationId],
  );
}

/**
 * Confirm the broker/factor actually received a submitted invoice:
 * submitted -> sent, and any live submission for the invoice is
 * accepted. This is the office's confirmation step, not an automatic
 * one — nothing here claims receipt on its own.
 */
export async function markInvoiceSent(
  organizationId: string,
  userId: string,
  invoiceId: string,
  note?: string,
): Promise<Record<string, unknown>> {
  const invoice = await getInvoice(organizationId, invoiceId);
  if (!invoice) throw notFound('Invoice not found');
  const updated = await transitionInvoice(organizationId, userId, invoiceId, 'sent', {
    note: note ?? 'Receipt confirmed by the office',
  });
  await query(
    `UPDATE invoice_submissions SET status = 'accepted', updated_at = now()
     WHERE organization_id = $1 AND invoice_id = $2 AND status = 'submitted'`,
    [organizationId, invoiceId],
  );
  return updated as unknown as Record<string, unknown>;
}
