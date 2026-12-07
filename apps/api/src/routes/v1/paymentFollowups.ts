import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  cancelFollowup,
  computeAging,
  escalateDispute,
  executeFollowup,
  getFollowup,
  listDueFollowups,
  listFollowups,
  listOverdue,
  prepareFollowup,
  requestFollowupApproval,
  serializeFollowup,
  type FollowupKind,
} from '../../services/paymentFollowupService';

/**
 * Payment follow-up routes (v0.8.0): AR aging, overdue invoices,
 * payment-reminder preparation, follow-up scheduling, dispute escalation.
 *
 * Follow-ups are drafts until a human approves them in the Approval
 * Center. Approval executes the send through the log-mode mailer
 * (EMAIL_MODE=log records the message, never sends it).
 */

export const paymentFollowupRouter = Router();
paymentFollowupRouter.use(requireAuth, tenantContext, idempotency);

const prepareSchema = z.object({
  invoice_id: z.string().uuid(),
  kind: z.enum(['reminder', 'second_notice', 'final_notice', 'dispute_notice']),
  scheduled_for: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
});

const noteSchema = z.object({ note: z.string().min(1).max(2000) });

/** GET /v1/payments/ar-aging?as_of=YYYY-MM-DD — AR aging from real due dates and payments. */
paymentFollowupRouter.get(
  '/payments/ar-aging',
  requirePermission('payments:view'),
  async (req: Request, res: Response) => {
    const asOf =
      typeof req.query.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.as_of)
        ? req.query.as_of
        : undefined;
    const report = await computeAging(req.user!.organization_id, asOf);
    res.status(200).json({ data: report });
  },
);

/** GET /v1/payments/overdue — invoices past due with a balance, most overdue first. */
paymentFollowupRouter.get(
  '/payments/overdue',
  requirePermission('payments:view'),
  async (req: Request, res: Response) => {
    const asOf =
      typeof req.query.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.as_of)
        ? req.query.as_of
        : undefined;
    const rows = await listOverdue(req.user!.organization_id, asOf);
    res.status(200).json({ data: rows });
  },
);

/** GET /v1/payments/followups/due — drafts scheduled for today or earlier. */
paymentFollowupRouter.get(
  '/payments/followups/due',
  requirePermission('payments:view'),
  async (req: Request, res: Response) => {
    const asOf =
      typeof req.query.as_of === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.as_of)
        ? req.query.as_of
        : undefined;
    const rows = await listDueFollowups(req.user!.organization_id, asOf);
    res.status(200).json({ data: rows.map(serializeFollowup) });
  },
);

/** POST /v1/payments/followups — prepare a draft follow-up from invoice facts. */
paymentFollowupRouter.post(
  '/payments/followups',
  requirePermission('payments:manage'),
  validateBody(prepareSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof prepareSchema>;
    const followup = await prepareFollowup(
      req.user!.organization_id,
      req.user!.id,
      body.invoice_id,
      body.kind as FollowupKind,
      body.scheduled_for ?? null,
    );
    res.status(201).json({ data: serializeFollowup(followup) });
  },
);

/** GET /v1/payments/followups — list follow-ups, optionally by invoice or status. */
paymentFollowupRouter.get(
  '/payments/followups',
  requirePermission('payments:view'),
  async (req: Request, res: Response) => {
    const rows = await listFollowups(req.user!.organization_id, {
      invoice_id: typeof req.query.invoice_id === 'string' ? req.query.invoice_id : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
    });
    res.status(200).json({ data: rows.map(serializeFollowup) });
  },
);

/** GET /v1/payments/followups/:id — one follow-up. */
paymentFollowupRouter.get(
  '/payments/followups/:id',
  requirePermission('payments:view'),
  async (req: Request, res: Response) => {
    const followup = await getFollowup(req.user!.organization_id, req.params.id);
    if (!followup) throw notFound('Follow-up not found');
    res.status(200).json({ data: serializeFollowup(followup) });
  },
);

/** POST /v1/payments/followups/:id/request-approval — send a draft to the Approval Center. */
paymentFollowupRouter.post(
  '/payments/followups/:id/request-approval',
  requirePermission('payments:manage'),
  async (req: Request, res: Response) => {
    const result = await requestFollowupApproval(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
    );
    res.status(200).json({
      data: { ...serializeFollowup(result.followup), approval_id: result.approval_id },
    });
  },
);

/** POST /v1/payments/followups/:id/escalate-dispute — invoice to disputed + exception. */
paymentFollowupRouter.post(
  '/payments/followups/:id/escalate-dispute',
  requirePermission('payments:manage'),
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof noteSchema>;
    const result = await escalateDispute(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body.note,
    );
    res.status(200).json({
      data: { ...serializeFollowup(result.followup), exception_id: result.exception_id },
    });
  },
);

/** POST /v1/payments/followups/:id/cancel — cancel a draft or pending follow-up. */
paymentFollowupRouter.post(
  '/payments/followups/:id/cancel',
  requirePermission('payments:manage'),
  async (req: Request, res: Response) => {
    const followup = await cancelFollowup(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: serializeFollowup(followup) });
  },
);
