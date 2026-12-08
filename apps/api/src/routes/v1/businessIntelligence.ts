import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { notFound, validationError } from '../../errors';
import { audit } from '../../services/auditService';
import {
  BI_KINDS,
  computeCostAnalysis,
  computeCustomerKpi,
  computeExceptionTrends,
  computeRecommendations,
  computeRevenueForecast,
  computeTrends,
  generateSnapshot,
  getSnapshot,
  listSnapshots,
  type BiKind,
} from '../../services/businessIntelligenceService';

/**
 * Advanced Business Intelligence (Phase 11, v1.5.0): customer KPIs,
 * trends, revenue forecasts, cost analysis, exception trends, and
 * management recommendations — all computed from the tenant's own
 * rows. A forecast is a projection, never a guarantee; a
 * recommendation is derived from measured figures and labelled as
 * such. Snapshots freeze a computation for one kind and period.
 */
export const businessIntelligenceRouter = Router();
businessIntelligenceRouter.use(requireAuth, tenantContext, idempotency);

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function periodQuery(req: Request): { periodStart: string; periodEnd: string } {
  const periodStart = typeof req.query.period_start === 'string' ? req.query.period_start : '';
  const periodEnd = typeof req.query.period_end === 'string' ? req.query.period_end : '';
  if (!DATE_RE.test(periodStart) || !DATE_RE.test(periodEnd)) {
    throw validationError('period_start and period_end are required as YYYY-MM-DD dates');
  }
  if (periodStart > periodEnd) {
    throw validationError('period_start must not be after period_end');
  }
  return { periodStart, periodEnd };
}

function weeksQuery(req: Request): number {
  const weeks = Number(req.query.weeks ?? 8) || 8;
  return Math.min(52, Math.max(1, Math.floor(weeks)));
}

businessIntelligenceRouter.get(
  '/bi/kpi',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { periodStart, periodEnd } = periodQuery(req);
    res.status(200).json({
      data: await computeCustomerKpi(req.user!.organization_id, periodStart, periodEnd),
    });
  },
);

businessIntelligenceRouter.get(
  '/bi/trends',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({
      data: await computeTrends(req.user!.organization_id, weeksQuery(req)),
    });
  },
);

businessIntelligenceRouter.get(
  '/bi/revenue-forecast',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await computeRevenueForecast(req.user!.organization_id) });
  },
);

businessIntelligenceRouter.get(
  '/bi/cost-analysis',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { periodStart, periodEnd } = periodQuery(req);
    res.status(200).json({
      data: await computeCostAnalysis(req.user!.organization_id, periodStart, periodEnd),
    });
  },
);

businessIntelligenceRouter.get(
  '/bi/exception-trends',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({
      data: await computeExceptionTrends(req.user!.organization_id, weeksQuery(req)),
    });
  },
);

businessIntelligenceRouter.get(
  '/bi/recommendations',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { periodStart, periodEnd } = periodQuery(req);
    res.status(200).json({
      data: await computeRecommendations(req.user!.organization_id, periodStart, periodEnd),
    });
  },
);

const snapshotSchema = z.object({
  kind: z.enum(BI_KINDS as [BiKind, ...BiKind[]]),
  period_start: z.string().regex(DATE_RE),
  period_end: z.string().regex(DATE_RE),
});

businessIntelligenceRouter.post(
  '/bi/snapshots',
  requirePermission('intelligence:generate'),
  validateBody(snapshotSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof snapshotSchema>;
    if (body.period_start > body.period_end) {
      throw validationError('period_start must not be after period_end');
    }
    const snapshot = await generateSnapshot(
      req.user!.organization_id,
      req.user!.id,
      body.kind as BiKind,
      body.period_start,
      body.period_end,
    );
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'bi.snapshot.generate',
      subject_type: 'bi_snapshot',
      subject_id: snapshot.id,
      details: { kind: snapshot.kind },
      ip_address: req.ip,
    });
    res.status(201).json({ data: snapshot });
  },
);

businessIntelligenceRouter.get(
  '/bi/snapshots',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const kind =
      typeof req.query.kind === 'string' && (BI_KINDS as string[]).includes(req.query.kind)
        ? (req.query.kind as BiKind)
        : undefined;
    res.status(200).json({ data: await listSnapshots(req.user!.organization_id, kind) });
  },
);

businessIntelligenceRouter.get(
  '/bi/snapshots/:id',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const snapshot = await getSnapshot(req.user!.organization_id, req.params.id);
    if (!snapshot) throw notFound('BI snapshot not found');
    res.status(200).json({ data: snapshot });
  },
);
