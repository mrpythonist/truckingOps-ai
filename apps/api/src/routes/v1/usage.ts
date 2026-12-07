import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  acknowledgeCostAlert,
  computeMargin,
  createCostAlert,
  getUsageSummary,
  listCostAlerts,
  listUsageLimits,
  recordUsage,
} from '../../services/usageService';

/**
 * Usage and cost management (v0.9.3), tenant side: record metered
 * usage, read the usage/cost summary, manage cost alerts. Cost rates
 * are set by a Platform Admin (routes/v1/admin.ts); gross margin is
 * platform-internal and lives behind requirePlatformAdmin here.
 */
export const usageRouter = Router();

usageRouter.use(requireAuth, tenantContext, idempotency);

const recordSchema = z.object({
  metric: z.string().min(1).max(100),
  quantity: z.number().positive(),
  agent_execution_id: z.string().uuid().optional(),
});

usageRouter.post(
  '/usage/records',
  requirePermission('usage:manage'),
  validateBody(recordSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof recordSchema>;
    const row = await recordUsage(
      req.user!.organization_id,
      req.user!.id,
      body.metric,
      body.quantity,
      body.agent_execution_id,
    );
    res.status(201).json({ data: row });
  },
);

const periodQuery = z.object({
  period_start: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  period_end: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

usageRouter.get(
  '/usage/summary',
  requirePermission('usage:view'),
  async (req: Request, res: Response) => {
    const parsed = periodQuery.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'period_start and period_end (YYYY-MM-DD) are required',
        },
      });
      return;
    }
    const summary = await getUsageSummary(
      req.user!.organization_id,
      parsed.data.period_start,
      parsed.data.period_end,
    );
    res.status(200).json({ data: summary });
  },
);

usageRouter.get('/usage/margin', requirePlatformAdmin, async (req: Request, res: Response) => {
  const parsed = periodQuery.safeParse(req.query);
  if (!parsed.success) {
    res.status(400).json({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'period_start and period_end (YYYY-MM-DD) are required',
      },
    });
    return;
  }
  const orgId =
    typeof req.query.organization_id === 'string'
      ? req.query.organization_id
      : req.user!.organization_id;
  const margin = await computeMargin(orgId, parsed.data.period_start, parsed.data.period_end);
  res.status(200).json({ data: margin });
});

usageRouter.get(
  '/usage/limits',
  requirePermission('usage:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await listUsageLimits(req.user!.organization_id) });
  },
);

usageRouter.get(
  '/usage/cost-alerts',
  requirePermission('usage:view'),
  async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.status(200).json({ data: await listCostAlerts(req.user!.organization_id, status) });
  },
);

const alertSchema = z.object({
  metric: z.string().min(1).max(100),
  threshold_cents: z.number().int().positive(),
});

usageRouter.post(
  '/usage/cost-alerts',
  requirePermission('usage:manage'),
  validateBody(alertSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof alertSchema>;
    const alert = await createCostAlert(
      req.user!.organization_id,
      req.user!.id,
      body.metric,
      body.threshold_cents,
    );
    res.status(201).json({ data: alert });
  },
);

usageRouter.post(
  '/usage/cost-alerts/:id/acknowledge',
  requirePermission('usage:manage'),
  async (req: Request, res: Response) => {
    const alert = await acknowledgeCostAlert(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(200).json({ data: alert });
  },
);
