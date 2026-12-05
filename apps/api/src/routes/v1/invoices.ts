import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  createInvoiceFromLoad,
  editInvoiceDraft,
  getInvoice,
  getInvoiceDetail,
  getInvoiceHistory,
  recordPayment,
  serializeHistory,
  serializeInvoice,
  serializePayment,
  sweepOverdue,
  transitionInvoice,
  type InvoiceLineItemInput,
} from '../../services/invoiceService';
import {
  decideRateDiscrepancy,
  getLatestRateCheck,
  getRateDiscrepancies,
  listRateChecks,
  serializeRateCheck,
  serializeRateDiscrepancy,
  verifyInvoiceRate,
} from '../../services/invoiceRateVerification';
import {
  checkInvoiceReadiness,
  decideReadinessGap,
  getLatestReadiness,
  getReadinessGaps,
  listReadiness,
  serializeInvoiceReadiness,
  serializeReadinessGap,
} from '../../services/invoiceReadiness';
import {
  createTemplate,
  generateInvoicePdf,
  getTemplate,
  listTemplates,
  serializeTemplate,
  submitInvoiceForApproval,
} from '../../services/invoiceGeneration';
import {
  cancelSubmission,
  getSubmission,
  getSubmissionAttempts,
  listSubmissions,
  markInvoiceSent,
  requestSubmission,
  retrySubmission,
  serializeSubmission,
  serializeSubmissionAttempt,
  SUBMISSION_CHANNELS,
} from '../../services/invoiceSubmission';

/**
 * Invoice routes (v0.6.0).
 *
 * Drafts are created from delivered loads and their current rate
 * confirmation. Status moves only along the machine in
 * invoiceService.INVOICE_TRANSITIONS; approval and submission are
 * separate steps (v0.6.3, v0.6.5). Every transition is recorded in the
 * append-only invoice_history table.
 */

export const invoicesRouter = Router();

invoicesRouter.use(requireAuth, tenantContext);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

const CATEGORIES = [
  'line_haul',
  'fuel_surcharge',
  'detention',
  'lumper',
  'layover',
  'tonu',
  'extra_stop',
  'other',
] as const;

const lineItemSchema = z
  .object({
    description: z.string().min(1).max(500),
    category: z.enum(CATEGORIES),
    amount_cents: z.number().int(),
    supporting_document_id: z.string().uuid().nullable().optional(),
  })
  .strict();

const createSchema = z
  .object({
    load_id: z.string().uuid(),
    issue_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    due_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    line_items: z.array(lineItemSchema).min(1).optional(),
  })
  .strict();

const editSchema = z
  .object({
    issue_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    due_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    line_items: z.array(lineItemSchema).min(1).optional(),
  })
  .strict()
  .refine((v) => v.issue_date || v.due_date || v.line_items, {
    message: 'Nothing to update',
  });

const paymentSchema = z
  .object({
    amount_cents: z.number().int().positive(),
    currency: z.string().length(3).optional(),
    payment_date: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional(),
    method: z.enum(['ach', 'check', 'wire', 'factoring', 'quick_pay', 'other']).optional(),
    reference: z.string().max(200).optional(),
  })
  .strict();

const noteSchema = z.object({ note: z.string().max(2000).optional() }).strict();

async function loadInvoiceOr404(req: Request) {
  const invoice = await getInvoice(req.user!.organization_id, req.params.id);
  if (!invoice) throw notFound('Invoice not found');
  return invoice;
}

/** POST /v1/invoices — create a draft invoice from a delivered load. */
invoicesRouter.post(
  '/',
  requirePermission('invoices:create'),
  idempotency,
  validateBody(createSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof createSchema>;
    const items: InvoiceLineItemInput[] | undefined = body.line_items?.map((item) => ({
      description: item.description,
      category: item.category,
      amount_cents: item.amount_cents,
      supporting_document_id: item.supporting_document_id ?? null,
    }));
    const invoice = await createInvoiceFromLoad(
      req.user!.organization_id,
      req.user!.id,
      body.load_id,
      { issue_date: body.issue_date, due_date: body.due_date, line_items: items },
    );
    const detail = await getInvoiceDetail(req.user!.organization_id, invoice.id);
    res.status(201).json({ data: detail });
  },
);

/** GET /v1/invoices — list invoices, filterable by status and load. */
invoicesRouter.get('/', requirePermission('invoices:view'), async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const orgId = req.user!.organization_id;
  const conditions = ['organization_id = $1', 'deleted_at IS NULL'];
  const params: unknown[] = [orgId];
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const loadId = typeof req.query.load_id === 'string' ? req.query.load_id : null;
  if (loadId) {
    params.push(loadId);
    conditions.push(`load_id = $${params.length}`);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const total = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM invoices ${where}`,
    params,
  );
  const rows = await query(
    `SELECT id, organization_id, load_id, rate_confirmation_id, broker_id,
              customer_id, invoice_number, status, line_haul_cents, fuel_surcharge_cents,
              accessorial_cents, total_cents, currency, issue_date, due_date, submitted_at,
              submitted_via, external_invoice_id, factor_id, idempotency_key, created_by,
              approved_by, approved_at, created_at, updated_at, deleted_at
       FROM invoices ${where} ORDER BY created_at DESC, id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalCount = Number(total[0].count);
  res.status(200).json({
    data: rows.map((row) =>
      serializeInvoice(row as unknown as Parameters<typeof serializeInvoice>[0]),
    ),
    pagination: {
      page,
      per_page: perPage,
      total: totalCount,
      total_pages: Math.max(1, Math.ceil(totalCount / perPage)),
    },
  });
});

const templateSchema = z
  .object({
    customer_id: z.string().uuid().nullable().optional(),
    name: z.string().min(1).max(200),
    is_default: z.boolean().optional(),
    header_text: z.string().max(2000).nullable().optional(),
    footer_text: z.string().max(2000).nullable().optional(),
    payment_instructions: z.string().max(2000).nullable().optional(),
    notes: z.string().max(2000).nullable().optional(),
  })
  .strict();

/** POST /v1/invoices/templates — create a customer or default template. */
invoicesRouter.post(
  '/templates',
  requirePermission('invoices:edit'),
  validateBody(templateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof templateSchema>;
    const template = await createTemplate(req.user!.organization_id, req.user!.id, body);
    res.status(201).json({ data: serializeTemplate(template) });
  },
);

/** GET /v1/invoices/templates — list templates. */
invoicesRouter.get(
  '/templates',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    const templates = await listTemplates(req.user!.organization_id);
    res.status(200).json({ data: templates.map(serializeTemplate) });
  },
);

/** GET /v1/invoices/templates/:id — one template. */
invoicesRouter.get(
  '/templates/:id',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    const template = await getTemplate(req.user!.organization_id, req.params.id);
    if (!template) throw notFound('Invoice template not found');
    res.status(200).json({ data: serializeTemplate(template) });
  },
);

/** POST /v1/invoices/sweep-overdue — move sent/due invoices past due. */
invoicesRouter.post(
  '/sweep-overdue',
  requirePermission('invoices:edit'),
  async (req: Request, res: Response) => {
    const result = await sweepOverdue(req.user!.organization_id, req.user!.id);
    res.status(200).json({ data: result });
  },
);

/** GET /v1/invoices/:id — invoice with line items, payments, history. */
invoicesRouter.get(
  '/:id',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    const detail = await getInvoiceDetail(req.user!.organization_id, req.params.id, {
      includePayments: req.user!.permissions.includes('invoices:edit'),
    });
    if (!detail) throw notFound('Invoice not found');
    res.status(200).json({ data: detail });
  },
);

/** PATCH /v1/invoices/:id — edit a draft invoice. */
invoicesRouter.patch(
  '/:id',
  requirePermission('invoices:edit'),
  validateBody(editSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof editSchema>;
    const items: InvoiceLineItemInput[] | undefined = body.line_items?.map((item) => ({
      description: item.description,
      category: item.category,
      amount_cents: item.amount_cents,
      supporting_document_id: item.supporting_document_id ?? null,
    }));
    const updated = await editInvoiceDraft(req.user!.organization_id, req.user!.id, req.params.id, {
      issue_date: body.issue_date,
      due_date: body.due_date,
      line_items: items,
    });
    const detail = await getInvoiceDetail(req.user!.organization_id, updated.id);
    res.status(200).json({ data: detail });
  },
);

/**
 * POST /v1/invoices/:id/submit-for-approval — draft -> pending_approval.
 * Gated (v0.6.3): the rate must be verified with no open discrepancies
 * and the packet must be ready. Creates the approval-center row
 * (subject_type `invoice_draft`) so a human decides it with MFA step-up.
 */
invoicesRouter.post(
  '/:id/submit-for-approval',
  requirePermission('invoices:edit'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    const result = await submitInvoiceForApproval(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
      body.note,
    );
    res.status(200).json({ data: { ...result.invoice, approval_id: result.approvalId } });
  },
);

/**
 * POST /v1/invoices/:id/approve — removed as a direct endpoint in
 * v0.6.3. Invoice drafts are approved only through the approval center
 * (POST /v1/approvals/:id/decide), with MFA step-up — the same rule as
 * load drafts. A direct approve would bypass the MFA gate.
 */
invoicesRouter.post('/:id/approve', requirePermission('invoices:approve'), () => {
  throw conflict(
    'Invoice drafts are approved only through the approval center (POST /v1/approvals/:id/decide), with MFA step-up — not through this endpoint.',
  );
});

const submissionRequestSchema = z
  .object({
    channel: z.enum(SUBMISSION_CHANNELS),
    recipient: z.string().email().max(200).optional(),
    external_reference: z.string().min(1).max(200).optional(),
    factor: z.string().min(1).max(200).optional(),
    note: z.string().max(2000).optional(),
  })
  .strict();

/**
 * POST /v1/invoices/:id/submissions — request a submission (v0.6.5).
 * The invoice must be approved. This creates the submission (pending)
 * and its approval-center row (invoice_submission); the submission
 * executes only after a human approves it there with MFA step-up.
 */
invoicesRouter.post(
  '/:id/submissions',
  requirePermission('invoices:submit'),
  validateBody(submissionRequestSchema),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const body = req.body as z.infer<typeof submissionRequestSchema>;
    const result = await requestSubmission(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
      body,
    );
    res.status(201).json({ data: result });
  },
);

/** GET /v1/invoices/:id/submissions — submission history for the invoice. */
invoicesRouter.get(
  '/:id/submissions',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const rows = await listSubmissions(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: rows.map(serializeSubmission) });
  },
);

/** GET /v1/invoices/:id/submissions/:submissionId — one submission with its attempts. */
invoicesRouter.get(
  '/:id/submissions/:submissionId',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const submission = await getSubmission(req.user!.organization_id, req.params.submissionId);
    if (!submission || submission.invoice_id !== req.params.id)
      throw notFound('Submission not found');
    const attempts = await getSubmissionAttempts(req.user!.organization_id, submission.id);
    res.status(200).json({
      data: {
        ...serializeSubmission(submission),
        attempts: attempts.map(serializeSubmissionAttempt),
      },
    });
  },
);

/**
 * POST /v1/invoices/:id/submissions/:submissionId/retry — re-attempt a
 * failed submission. The approval already happened; the retry executes
 * the same submission again (attempt count increments).
 */
invoicesRouter.post(
  '/:id/submissions/:submissionId/retry',
  requirePermission('invoices:submit'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const submission = await getSubmission(req.user!.organization_id, req.params.submissionId);
    if (!submission || submission.invoice_id !== req.params.id)
      throw notFound('Submission not found');
    const outcome = await retrySubmission(req.user!.organization_id, req.user!.id, submission.id);
    const fresh = await getSubmission(req.user!.organization_id, submission.id);
    res.status(200).json({ data: { ...serializeSubmission(fresh!), execution: outcome } });
  },
);

/** POST /v1/invoices/:id/submissions/:submissionId/cancel — cancel a pending submission. */
invoicesRouter.post(
  '/:id/submissions/:submissionId/cancel',
  requirePermission('invoices:submit'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const submission = await getSubmission(req.user!.organization_id, req.params.submissionId);
    if (!submission || submission.invoice_id !== req.params.id)
      throw notFound('Submission not found');
    const cancelled = await cancelSubmission(
      req.user!.organization_id,
      req.user!.id,
      submission.id,
    );
    res.status(200).json({ data: serializeSubmission(cancelled) });
  },
);

/**
 * POST /v1/invoices/:id/mark-sent — the office confirms the broker or
 * factor actually received a submitted invoice (submitted -> sent).
 * This is a human confirmation, not an automatic claim: nothing here
 * proves receipt on its own.
 */
invoicesRouter.post(
  '/:id/mark-sent',
  requirePermission('invoices:submit'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    await markInvoiceSent(req.user!.organization_id, req.user!.id, req.params.id, body.note);
    const detail = await getInvoiceDetail(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: detail });
  },
);

/** GET /v1/invoices/:id/pdf — printable PDF for the invoice. */
invoicesRouter.get(
  '/:id/pdf',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    const result = await generateInvoicePdf(req.user!.organization_id, req.params.id);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${result.invoiceNumber}.pdf"`);
    res.setHeader('X-Invoice-Template', result.templateName);
    res.setHeader('X-Invoice-Pages', String(result.pages));
    res.status(200).send(result.pdf);
  },
);

/** POST /v1/invoices/:id/return-to-draft — pending_approval -> draft. */
invoicesRouter.post(
  '/:id/return-to-draft',
  requirePermission('invoices:edit'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    const updated = await transitionInvoice(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      'draft',
      { note: body.note ?? 'Returned for changes' },
    );
    const detail = await getInvoiceDetail(req.user!.organization_id, updated.id);
    res.status(200).json({ data: detail });
  },
);

/** POST /v1/invoices/:id/void — void a draft, pending or approved invoice. */
invoicesRouter.post(
  '/:id/void',
  requirePermission('invoices:approve'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    const updated = await transitionInvoice(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      'void',
      { note: body.note },
    );
    const detail = await getInvoiceDetail(req.user!.organization_id, updated.id);
    res.status(200).json({ data: detail });
  },
);

/** POST /v1/invoices/:id/dispute — sent/due/overdue -> disputed. */
invoicesRouter.post(
  '/:id/dispute',
  requirePermission('invoices:edit'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    if (!body.note) throw validationError('A dispute needs a note explaining it');
    const updated = await transitionInvoice(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      'disputed',
      { note: body.note },
    );
    const detail = await getInvoiceDetail(req.user!.organization_id, updated.id);
    res.status(200).json({ data: detail });
  },
);

/** POST /v1/invoices/:id/resolve-dispute — disputed -> sent. */
invoicesRouter.post(
  '/:id/resolve-dispute',
  requirePermission('invoices:edit'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    const updated = await transitionInvoice(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      'sent',
      { note: body.note ?? 'Dispute resolved' },
    );
    const detail = await getInvoiceDetail(req.user!.organization_id, updated.id);
    res.status(200).json({ data: detail });
  },
);

/** POST /v1/invoices/:id/payments — record a payment against an invoice. */
invoicesRouter.post(
  '/:id/payments',
  requirePermission('invoices:edit'),
  idempotency,
  validateBody(paymentSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof paymentSchema>;
    const { payment, invoice } = await recordPayment(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body,
    );
    res.status(201).json({
      data: {
        payment: serializePayment(payment),
        invoice: serializeInvoice(invoice),
      },
    });
  },
);

/** GET /v1/invoices/:id/history — append-only status history. */
invoicesRouter.get(
  '/:id/history',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const history = await getInvoiceHistory(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: history.map(serializeHistory) });
  },
);

/** POST /v1/invoices/:id/rate-check — verify against the current rate confirmation. */
invoicesRouter.post(
  '/:id/rate-check',
  requirePermission('invoices:edit'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const result = await verifyInvoiceRate(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(201).json({ data: result });
  },
);

/** GET /v1/invoices/:id/rate-check — latest verification and its discrepancies. */
invoicesRouter.get(
  '/:id/rate-check',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const check = await getLatestRateCheck(req.user!.organization_id, req.params.id);
    if (!check) throw notFound('This invoice has not been rate-verified yet');
    const discrepancies = await getRateDiscrepancies(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: {
        check: serializeRateCheck(check),
        discrepancies: discrepancies.map(serializeRateDiscrepancy),
      },
    });
  },
);

/** GET /v1/invoices/:id/rate-checks — verification history. */
invoicesRouter.get(
  '/:id/rate-checks',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const checks = await listRateChecks(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: checks.map(serializeRateCheck) });
  },
);

const discrepancyDecisionSchema = z.object({ note: z.string().min(1).max(2000) }).strict();

/** POST /v1/invoices/:id/readiness — check the packet is complete. */
invoicesRouter.post(
  '/:id/readiness',
  requirePermission('invoices:edit'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const result = await checkInvoiceReadiness(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(201).json({ data: result });
  },
);

/** GET /v1/invoices/:id/readiness — latest readiness run and its gaps. */
invoicesRouter.get(
  '/:id/readiness',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const readiness = await getLatestReadiness(req.user!.organization_id, req.params.id);
    if (!readiness) throw notFound('This invoice has not had a readiness check yet');
    const gaps = await getReadinessGaps(req.user!.organization_id, req.params.id);
    res.status(200).json({
      data: {
        readiness: serializeInvoiceReadiness(readiness),
        gaps: gaps.map(serializeReadinessGap),
      },
    });
  },
);

/** GET /v1/invoices/:id/readiness-checks — readiness history. */
invoicesRouter.get(
  '/:id/readiness-checks',
  requirePermission('invoices:view'),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const runs = await listReadiness(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: runs.map(serializeInvoiceReadiness) });
  },
);

/** POST /v1/invoices/:id/readiness-gaps/:gapId/resolve — resolve with a note. */
invoicesRouter.post(
  '/:id/readiness-gaps/:gapId/resolve',
  requirePermission('invoices:edit'),
  validateBody(discrepancyDecisionSchema),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const body = req.body as z.infer<typeof discrepancyDecisionSchema>;
    const updated = await decideReadinessGap(
      req.user!.organization_id,
      req.user!.id,
      req.params.gapId,
      'resolved',
      body.note,
    );
    res.status(200).json({ data: serializeReadinessGap(updated) });
  },
);

/** POST /v1/invoices/:id/readiness-gaps/:gapId/dismiss — dismiss with a note. */
invoicesRouter.post(
  '/:id/readiness-gaps/:gapId/dismiss',
  requirePermission('invoices:edit'),
  validateBody(discrepancyDecisionSchema),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const body = req.body as z.infer<typeof discrepancyDecisionSchema>;
    const updated = await decideReadinessGap(
      req.user!.organization_id,
      req.user!.id,
      req.params.gapId,
      'dismissed',
      body.note,
    );
    res.status(200).json({ data: serializeReadinessGap(updated) });
  },
);

/** POST /v1/invoices/:id/rate-discrepancies/:discrepancyId/resolve — resolve with a note. */
invoicesRouter.post(
  '/:id/rate-discrepancies/:discrepancyId/resolve',
  requirePermission('invoices:edit'),
  validateBody(discrepancyDecisionSchema),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const body = req.body as z.infer<typeof discrepancyDecisionSchema>;
    const updated = await decideRateDiscrepancy(
      req.user!.organization_id,
      req.user!.id,
      req.params.discrepancyId,
      'resolved',
      body.note,
    );
    res.status(200).json({ data: serializeRateDiscrepancy(updated) });
  },
);

/** POST /v1/invoices/:id/rate-discrepancies/:discrepancyId/dismiss — dismiss with a note. */
invoicesRouter.post(
  '/:id/rate-discrepancies/:discrepancyId/dismiss',
  requirePermission('invoices:edit'),
  validateBody(discrepancyDecisionSchema),
  async (req: Request, res: Response) => {
    await loadInvoiceOr404(req);
    const body = req.body as z.infer<typeof discrepancyDecisionSchema>;
    const updated = await decideRateDiscrepancy(
      req.user!.organization_id,
      req.user!.id,
      req.params.discrepancyId,
      'dismissed',
      body.note,
    );
    res.status(200).json({ data: serializeRateDiscrepancy(updated) });
  },
);
