import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  auditSummary,
  getOnboardingPlan,
  getSecurityPosture,
  getSettings,
  listAuditLogs,
  updateMilestone,
  upsertOnboardingPlan,
  upsertSettings,
} from '../../services/enterpriseService';
import { notFound } from '../../errors';

/**
 * v1.7.0 Enterprise Readiness.
 *
 * Tenant-scoped: enterprise settings, audit log query, security
 * posture, and enterprise onboarding plans. Reads use
 * `enterprise:view`; writes use `enterprise:manage` (Owner only).
 * All writes are audited.
 */

const router = Router();

router.use(requireAuth);
router.use(tenantContext);
router.use(requirePermission('enterprise:view'));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const settingsSchema = z.object({
  data_retention_days: z.number().int().nullable().optional(),
  session_timeout_minutes: z.number().int().nullable().optional(),
  require_mfa_for_roles: z.array(z.string()).optional(),
  allowed_ip_ranges: z.array(z.string()).optional(),
  custom_branding: z.record(z.string(), z.unknown()).optional(),
});

const planSchema = z.object({
  plan: z.enum(['standard', 'enterprise']).optional(),
  assigned_success_manager: z.string().regex(UUID_RE).nullable().optional(),
  kickoff_date: z.string().regex(DATE_RE).nullable().optional(),
  target_go_live_date: z.string().regex(DATE_RE).nullable().optional(),
});

const milestoneSchema = z.object({
  status: z.enum(['pending', 'in_progress', 'complete']).optional(),
  due_date: z.string().regex(DATE_RE).nullable().optional(),
});

async function auditManaged(req: Request, action: string, resourceType: string, resourceId: string | null, details?: Record<string, unknown>): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: resourceType,
    subject_id: resourceId,
    details: details ?? null,
  });
}

/* Enterprise settings ---------------------------------------------------- */

router.get('/settings', async (req: Request, res: Response) => {
  const settings = await getSettings(req.user!.organization_id);
  res.json({ settings });
});

router.put('/settings', requirePermission('enterprise:manage'), validateBody(settingsSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof settingsSchema>;
  const settings = await upsertSettings(req.user!.organization_id, input);
  await auditManaged(req, 'enterprise.settings.updated', 'enterprise_settings', settings.id, {
    data_retention_days: settings.data_retention_days,
    session_timeout_minutes: settings.session_timeout_minutes,
  });
  res.json({ settings });
});

/* Audit logs --------------------------------------------------------------- */

router.get('/audit-logs', async (req: Request, res: Response) => {
  const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : undefined;
  const logs = await listAuditLogs(req.user!.organization_id, {
    action: typeof req.query.action === 'string' ? req.query.action : undefined,
    actor_id: typeof req.query.actor_id === 'string' ? req.query.actor_id : undefined,
    subject_type: typeof req.query.subject_type === 'string' ? req.query.subject_type : undefined,
    from: typeof req.query.from === 'string' ? req.query.from : undefined,
    to: typeof req.query.to === 'string' ? req.query.to : undefined,
    limit: Number.isFinite(limit) ? limit : undefined,
  });
  res.json({ audit_logs: logs });
});

router.get('/audit-logs/summary', async (req: Request, res: Response) => {
  const days = typeof req.query.days === 'string' ? Number(req.query.days) : 30;
  const summary = await auditSummary(
    req.user!.organization_id,
    Number.isFinite(days) && days > 0 ? Math.min(days, 365) : 30,
  );
  res.json({ summary });
});

/* Security posture ---------------------------------------------------------- */

router.get('/security-posture', async (req: Request, res: Response) => {
  res.json(await getSecurityPosture(req.user!.organization_id));
});

/* Enterprise onboarding ------------------------------------------------------ */

router.get('/onboarding-plan', async (req: Request, res: Response) => {
  const plan = await getOnboardingPlan(req.user!.organization_id);
  res.json({ plan });
});

router.put('/onboarding-plan', requirePermission('enterprise:manage'), validateBody(planSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof planSchema>;
  const plan = await upsertOnboardingPlan(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'enterprise.onboarding_plan.updated', 'enterprise_onboarding_plan', plan.id, {
    plan: plan.plan,
    target_go_live_date: plan.target_go_live_date,
  });
  res.json({ plan });
});

router.patch('/onboarding-plan/milestones/:key', requirePermission('enterprise:manage'), validateBody(milestoneSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof milestoneSchema>;
  const plan = await updateMilestone(req.user!.organization_id, req.params.key, input);
  await auditManaged(req, 'enterprise.onboarding_milestone.updated', 'enterprise_onboarding_plan', plan.id, {
    milestone: req.params.key,
    status: input.status,
  });
  res.json({ plan });
});

export const enterpriseRouter = router;
export default router;
