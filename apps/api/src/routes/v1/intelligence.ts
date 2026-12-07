import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  REPORT_KINDS,
  computeDailySummary,
  computeDelayedLoads,
  computeExceptionsSummary,
  computeMissingPod,
  computeRevenue,
  computeUtilization,
  generateReport,
  getReport,
  listReports,
  type ReportKind,
} from '../../services/intelligenceService';
import { computeAging } from '../../services/paymentFollowupService';

/**
 * Operations intelligence routes (v0.8.2): daily summaries, revenue,
 * utilization, delayed loads, missing PODs, outstanding invoices,
 * exception summaries — all computed live from the tenant's own
 * database rows — plus stored report snapshots.
 *
 * NOTHING HERE IS MODEL-GENERATED. Every number is a deterministic SQL
 * computation over the tenant's data; a stored report is a frozen
 * snapshot of that computation for one kind and period.
 */

export const intelligenceRouter = Router();
intelligenceRouter.use(requireAuth, tenantContext, idempotency);

const dateString = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expected YYYY-MM-DD');

const generateSchema = z.object({
  kind: z.enum(REPORT_KINDS),
  period_start: dateString,
  period_end: dateString,
});

const periodQuery = z.object({
  start: dateString.optional(),
  end: dateString.optional(),
  date: dateString.optional(),
});

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function resolvePeriod(req: Request): { start: string; end: string } {
  const parsed = periodQuery.safeParse(req.query);
  const today = todayUtc();
  if (!parsed.success) return { start: today, end: today };
  if (parsed.data.date) return { start: parsed.data.date, end: parsed.data.date };
  return {
    start: parsed.data.start ?? today,
    end: parsed.data.end ?? parsed.data.start ?? today,
  };
}

intelligenceRouter.get(
  '/intelligence/daily-summary',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { start, end } = resolvePeriod(req);
    const summary = await computeDailySummary(req.user!.organization_id, start, end);
    res.json({ data: summary });
  },
);

intelligenceRouter.get(
  '/intelligence/revenue',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { start, end } = resolvePeriod(req);
    res.json({ data: await computeRevenue(req.user!.organization_id, start, end) });
  },
);

intelligenceRouter.get(
  '/intelligence/utilization',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { start, end } = resolvePeriod(req);
    res.json({ data: await computeUtilization(req.user!.organization_id, start, end) });
  },
);

intelligenceRouter.get(
  '/intelligence/delayed-loads',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { end } = resolvePeriod(req);
    res.json({ data: await computeDelayedLoads(req.user!.organization_id, end) });
  },
);

intelligenceRouter.get(
  '/intelligence/missing-pod',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { end } = resolvePeriod(req);
    res.json({ data: await computeMissingPod(req.user!.organization_id, end) });
  },
);

intelligenceRouter.get(
  '/intelligence/outstanding-invoices',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const { end } = resolvePeriod(req);
    res.json({ data: await computeAging(req.user!.organization_id, end) });
  },
);

intelligenceRouter.get(
  '/intelligence/exceptions-summary',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    res.json({ data: await computeExceptionsSummary(req.user!.organization_id) });
  },
);

intelligenceRouter.post(
  '/intelligence/reports',
  requirePermission('intelligence:generate'),
  validateBody(generateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as { kind: ReportKind; period_start: string; period_end: string };
    if (body.period_end < body.period_start) {
      res.status(400).json({ error: 'period_end must be on or after period_start' });
      return;
    }
    const report = await generateReport(
      req.user!.organization_id,
      req.user!.id,
      body.kind,
      body.period_start,
      body.period_end,
    );
    res.status(201).json({ data: report });
  },
);

intelligenceRouter.get(
  '/intelligence/reports',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : undefined;
    if (kind && !REPORT_KINDS.includes(kind as ReportKind)) {
      res.status(400).json({ error: `unknown report kind: ${kind}` });
      return;
    }
    res.json({ data: await listReports(req.user!.organization_id, kind) });
  },
);

intelligenceRouter.get(
  '/intelligence/reports/:id',
  requirePermission('intelligence:view'),
  async (req: Request, res: Response) => {
    const report = await getReport(req.user!.organization_id, req.params.id);
    if (!report) throw notFound('Report not found');
    res.json({ data: report });
  },
);
