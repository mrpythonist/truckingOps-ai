import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { notFound, validationError } from '../../errors';
import { audit } from '../../services/auditService';
import {
  addProspectInteraction,
  createProspect,
  getCustomerHealth,
  getLaunchReadiness,
  getPipelineSummary,
  getProspect,
  getRetentionReport,
  getUnitEconomics,
  listPilotMeasurements,
  listPricingDecisions,
  listProspectInteractions,
  listProspects,
  recordLaunchDecision,
  recordPilotMeasurement,
  recordPricingDecision,
  setProspectStage,
  type LaunchConditionStatus,
  type ProspectStage,
} from '../../services/commercialService';

/**
 * Commercial launch surfaces (Phase 10, v1.0.0–v1.0.5). Platform Admin
 * only. Every write is audited; every figure is computed from real
 * records, and reports say when the data does not exist instead of
 * reporting a zero that looks like a measurement.
 */
export const commercialRouter = Router();

commercialRouter.use(requireAuth, tenantContext, idempotency);

async function commercialAudit(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: null,
    user_id: req.user!.id,
    actor_type: 'admin',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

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

/* v1.0.0 — launch readiness -------------------------------------- */

commercialRouter.get(
  '/commercial/launch-readiness',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const readiness = await getLaunchReadiness();
    await commercialAudit(req, 'admin.launch_readiness.view', 'launch_readiness', 'list');
    res.status(200).json({ data: readiness });
  },
);

const launchDecisionSchema = z.object({
  status: z.enum(['open', 'met', 'waived', 'blocked']),
  note: z.string().max(2000).optional().nullable(),
  evidence: z.string().max(2000).optional().nullable(),
});

commercialRouter.post(
  '/commercial/launch-conditions/:key/decision',
  requirePlatformAdmin,
  validateBody(launchDecisionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof launchDecisionSchema>;
    const row = await recordLaunchDecision(
      req.params.key,
      body.status as LaunchConditionStatus,
      body.note ?? null,
      body.evidence ?? null,
      req.user!.id,
    );
    await commercialAudit(req, 'admin.launch_conditions.decision', 'launch_condition', row.id, {
      key: row.key,
      status: row.status,
    });
    res.status(200).json({ data: row });
  },
);

/* v1.0.1 — prospects and pipeline --------------------------------- */

const prospectSchema = z.object({
  company_name: z.string().trim().min(1).max(200),
  contact_name: z.string().trim().max(200).optional().nullable(),
  contact_email: z.string().trim().email().max(200).optional().nullable(),
  contact_role: z.enum(['owner', 'operations_manager', 'dispatcher', 'other']).optional().nullable(),
  fleet_size: z.number().int().positive().optional().nullable(),
  fleet_size_source: z.enum(['stated', 'estimated', 'unknown']).optional(),
  source: z.string().trim().max(200).optional().nullable(),
  notes: z.string().max(5000).optional().nullable(),
});

commercialRouter.get(
  '/commercial/prospects',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const { page, perPage } = pagination(req);
    const stage = typeof req.query.stage === 'string' ? req.query.stage : null;
    const { rows, total } = await listProspects(stage, page, perPage);
    await commercialAudit(req, 'admin.prospects.view', 'prospect', 'list');
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

commercialRouter.post(
  '/commercial/prospects',
  requirePlatformAdmin,
  validateBody(prospectSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof prospectSchema>;
    const row = await createProspect(body, req.user!.id);
    await commercialAudit(req, 'admin.prospects.create', 'prospect', row.id, {
      company_name: row.company_name,
    });
    res.status(201).json({ data: row });
  },
);

commercialRouter.get(
  '/commercial/prospects/:id',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const row = await getProspect(req.params.id);
    if (!row) throw notFound(`Unknown prospect: ${req.params.id}`);
    res.status(200).json({ data: row });
  },
);

const stageSchema = z.object({
  stage: z.enum([
    'identified',
    'contacted',
    'demoed',
    'pilot_offered',
    'pilot_signed',
    'onboarded',
    'declined',
    'lost',
  ]),
});

commercialRouter.patch(
  '/commercial/prospects/:id/stage',
  requirePlatformAdmin,
  validateBody(stageSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof stageSchema>;
    const before = await getProspect(req.params.id);
    if (!before) throw notFound(`Unknown prospect: ${req.params.id}`);
    const row = await setProspectStage(req.params.id, body.stage as ProspectStage);
    await commercialAudit(req, 'admin.prospects.stage', 'prospect', req.params.id, {
      from: before.stage,
      to: body.stage,
    });
    res.status(200).json({ data: row });
  },
);

const interactionSchema = z.object({
  kind: z.enum(['email', 'call', 'demo', 'meeting', 'note']),
  summary: z.string().trim().min(1).max(5000),
  outcome: z.string().trim().max(2000).optional().nullable(),
});

commercialRouter.post(
  '/commercial/prospects/:id/interactions',
  requirePlatformAdmin,
  validateBody(interactionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof interactionSchema>;
    const row = await addProspectInteraction(
      req.params.id,
      body.kind,
      body.summary,
      body.outcome ?? null,
      req.user!.id,
    );
    await commercialAudit(req, 'admin.prospects.interaction', 'prospect', req.params.id, {
      kind: body.kind,
    });
    res.status(201).json({ data: row });
  },
);

commercialRouter.get(
  '/commercial/prospects/:id/interactions',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const rows = await listProspectInteractions(req.params.id);
    res.status(200).json({ data: rows });
  },
);

commercialRouter.get(
  '/commercial/pipeline',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const summary = await getPipelineSummary();
    await commercialAudit(req, 'admin.pipeline.view', 'pipeline', 'list');
    res.status(200).json({ data: summary });
  },
);

/* v1.0.1 / v1.0.2 — pilot measurements and customer health -------- */

const pilotMeasurementSchema = z.object({
  metric_key: z.enum([
    'loads_per_month',
    'invoice_cycle_days',
    'dso_days',
    'invoice_rejection_rate_pct',
    'supervision_minutes_per_load',
    'loads_invoiced_same_day_pct',
    'time_saved_minutes_per_load',
    'processing_accuracy_pct',
  ]),
  value: z.number().finite(),
  unit: z.string().trim().min(1).max(50),
  kind: z.enum(['baseline', 'actual']),
  source: z.enum(['customer_statement', 'measured']),
});

commercialRouter.post(
  // The organisation is a URL parameter, not a body field: tenantContext
  // rejects a body organization_id that differs from the admin's own
  // session organisation, and a Platform Admin records measurements
  // for customer organisations other than their own.
  '/commercial/organizations/:organizationId/pilot-measurements',
  requirePlatformAdmin,
  validateBody(pilotMeasurementSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof pilotMeasurementSchema>;
    const row = await recordPilotMeasurement(
      { ...body, organization_id: req.params.organizationId },
      req.user!.id,
    );
    await commercialAudit(req, 'admin.pilot_measurements.record', 'pilot_measurement', row.id, {
      organization_id: row.organization_id,
      metric_key: row.metric_key,
      kind: row.kind,
    });
    res.status(201).json({ data: row });
  },
);

commercialRouter.get(
  '/commercial/pilot-measurements',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const rows = await listPilotMeasurements({
      organization_id: typeof req.query.organization_id === 'string' ? req.query.organization_id : undefined,
      metric_key: typeof req.query.metric_key === 'string' ? req.query.metric_key : undefined,
      kind: typeof req.query.kind === 'string' ? req.query.kind : undefined,
    });
    res.status(200).json({ data: rows });
  },
);

commercialRouter.get(
  '/commercial/customer-health/:organizationId',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const health = await getCustomerHealth(req.params.organizationId);
    res.status(200).json({ data: health });
  },
);

/* v1.0.3 — unit economics and pricing decisions -------------------- */

commercialRouter.get(
  '/commercial/unit-economics',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const { periodStart, periodEnd } = periodQuery(req);
    const report = await getUnitEconomics(periodStart, periodEnd);
    await commercialAudit(req, 'admin.unit_economics.view', 'unit_economics', 'list', {
      period_start: periodStart,
      period_end: periodEnd,
    });
    res.status(200).json({ data: report });
  },
);

const pricingDecisionSchema = z.object({
  plan_key: z.string().trim().min(1).max(50),
  old_monthly_price_cents: z.number().int().nonnegative().optional().nullable(),
  new_monthly_price_cents: z.number().int().nonnegative().optional().nullable(),
  evidence: z.string().trim().min(1).max(5000),
});

commercialRouter.post(
  '/commercial/pricing-decisions',
  requirePlatformAdmin,
  validateBody(pricingDecisionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof pricingDecisionSchema>;
    const row = await recordPricingDecision(body, req.user!.id);
    await commercialAudit(req, 'admin.pricing_decisions.create', 'pricing_decision', row.id, {
      plan_key: row.plan_key,
    });
    res.status(201).json({ data: row });
  },
);

commercialRouter.get(
  '/commercial/pricing-decisions',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const rows = await listPricingDecisions();
    res.status(200).json({ data: rows });
  },
);

/* v1.0.5 — retention and expansion --------------------------------- */

commercialRouter.get(
  '/commercial/retention',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const { periodStart, periodEnd } = periodQuery(req);
    const report = await getRetentionReport(periodStart, periodEnd);
    await commercialAudit(req, 'admin.retention.view', 'retention', 'list', {
      period_start: periodStart,
      period_end: periodEnd,
    });
    res.status(200).json({ data: report });
  },
);
