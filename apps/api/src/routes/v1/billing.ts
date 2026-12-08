import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  cancelSubscription,
  changePlan,
  createSubscription,
  generateBillingInvoice,
  getBillingInvoice,
  getSubscription,
  listBillingInvoices,
  listPlans,
  recordPayment,
} from '../../services/billingService';

/**
 * Subscription and billing (v0.9.2): pricing plans (prices are
 * hypotheses, stored as such), subscription management, mock-Stripe billing
 * invoices, payment recording, cancellation, and billing history.
 * No live provider is ever called — see services/stripeAdapter.ts.
 */
export const billingRouter = Router();

billingRouter.use(requireAuth, tenantContext, idempotency);

billingRouter.get(
  '/billing/plans',
  requirePermission('billing:view'),
  async (_req, res: Response) => {
    res.status(200).json({ data: await listPlans() });
  },
);

billingRouter.get(
  '/billing/subscription',
  requirePermission('billing:view'),
  async (req: Request, res: Response) => {
    const subscription = await getSubscription(req.user!.organization_id);
    res.status(200).json({ data: subscription });
  },
);

const subscriptionSchema = z.object({
  plan: z.enum(['starter', 'growth', 'professional', 'enterprise']),
});

billingRouter.post(
  '/billing/subscription',
  requirePermission('billing:manage'),
  validateBody(subscriptionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof subscriptionSchema>;
    const subscription = await createSubscription(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      body.plan,
    );
    res.status(201).json({ data: subscription });
  },
);

billingRouter.post(
  '/billing/subscription/change-plan',
  requirePermission('billing:manage'),
  validateBody(subscriptionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof subscriptionSchema>;
    const subscription = await changePlan(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      body.plan,
    );
    res.status(200).json({ data: subscription });
  },
);

const cancelSchema = z.object({ immediate: z.boolean().optional() });

billingRouter.post(
  '/billing/subscription/cancel',
  requirePermission('billing:manage'),
  validateBody(cancelSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof cancelSchema>;
    const subscription = await cancelSubscription(
      req.user!.organization_id,
      req.user!.id,
      body.immediate ?? false,
    );
    res.status(200).json({ data: subscription });
  },
);

const generateSchema = z.object({
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

billingRouter.post(
  '/billing/invoices/generate',
  requirePermission('billing:manage'),
  validateBody(generateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof generateSchema>;
    if (body.period_end < body.period_start)
      throw validationError('period_end is before period_start');
    const invoice = await generateBillingInvoice(
      req.user!.organization_id,
      req.user!.id,
      body.period_start,
      body.period_end,
    );
    res.status(201).json({ data: invoice });
  },
);

billingRouter.get(
  '/billing/invoices',
  requirePermission('billing:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await listBillingInvoices(req.user!.organization_id) });
  },
);

billingRouter.get(
  '/billing/invoices/:id',
  requirePermission('billing:view'),
  async (req: Request, res: Response) => {
    const invoice = await getBillingInvoice(req.user!.organization_id, req.params.id);
    if (!invoice) throw notFound('Billing invoice not found');
    res.status(200).json({ data: invoice });
  },
);

const paymentSchema = z.object({
  succeed: z.boolean(),
  failure_reason: z.string().max(500).optional(),
});

billingRouter.post(
  '/billing/invoices/:id/record-payment',
  requirePermission('billing:manage'),
  validateBody(paymentSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof paymentSchema>;
    const invoice = await recordPayment(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body.succeed,
      body.failure_reason,
    );
    res.status(200).json({ data: invoice });
  },
);
