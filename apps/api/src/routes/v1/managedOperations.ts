import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  createBudget,
  createQueue,
  createRoute,
  deleteBudget,
  deleteQueue,
  deleteRoute,
  ensureMonitor,
  getBudgetStatus,
  getManagedOverview,
  getMonitor,
  getOnboardingReport,
  getQueue,
  getRoute,
  HEALTH_CHECK_KEYS,
  listBudgets,
  listMonitors,
  listQueues,
  listRoutes,
  routeException,
  runAllHealthChecks,
  runHealthCheck,
  setOnboardingTarget,
  updateQueue,
  type HealthCheckKey,
} from '../../services/managedOperationsService';
import { audit } from '../../services/auditService';
import { notFound } from '../../errors';

/**
 * v1.6.0 Scalable Managed Operations.
 *
 * Tenant-scoped: supervision queues and workload routing, automated
 * health monitoring, AI cost budgets, standardized onboarding targets,
 * and the service-delivery margin overview. Reads use `service:view`;
 * writes use `organization:manage` (Owner-only in practice).
 * All state is tenant-scoped and audited on write.
 */

const router = Router();

router.use(requireAuth);
router.use(tenantContext);
router.use(requirePermission('service:view'));

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const queueSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  exception_types: z.array(z.string()).optional(),
  assigned_to: z.string().regex(UUID_RE).nullable().optional(),
});

const queueUpdateSchema = z.object({
  description: z.string().max(2000).nullable().optional(),
  exception_types: z.array(z.string()).optional(),
  assigned_to: z.string().regex(UUID_RE).nullable().optional(),
});

const routeSchema = z.object({
  exception_type: z.string().min(1),
  queue_id: z.string().regex(UUID_RE),
  priority: z.number().int().optional(),
});

const monitorSchema = z.object({
  check_key: z.enum(HEALTH_CHECK_KEYS as [HealthCheckKey, ...HealthCheckKey[]]),
  thresholds: z.record(z.string(), z.number()).optional(),
});

const budgetSchema = z.object({
  scope: z.string().min(1),
  monthly_budget_cents: z.number().int().positive(),
  alert_at_percent: z.number().int().min(1).max(100).optional(),
});

const onboardingTargetSchema = z.object({
  sla_days: z.number().int().min(1).max(90),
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

/* Supervision queues ---------------------------------------------------- */

router.post('/queues', requirePermission('organization:manage'), validateBody(queueSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof queueSchema>;
  const queue = await createQueue(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'managed.queue.created', 'supervision_queue', queue.id, { name: queue.name });
  res.status(201).json({ queue });
});

router.get('/queues', async (req: Request, res: Response) => {
  res.json({ queues: await listQueues(req.user!.organization_id) });
});

router.get('/queues/:queueId', async (req: Request, res: Response) => {
  const queue = await getQueue(req.user!.organization_id, req.params.queueId);
  if (!queue) throw notFound('Supervision queue not found');
  res.json({ queue });
});

router.patch('/queues/:queueId', requirePermission('organization:manage'), validateBody(queueUpdateSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof queueUpdateSchema>;
  const queue = await updateQueue(req.user!.organization_id, req.params.queueId, input);
  await auditManaged(req, 'managed.queue.updated', 'supervision_queue', queue.id, { name: queue.name });
  res.json({ queue });
});

router.delete('/queues/:queueId', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  await deleteQueue(req.user!.organization_id, req.params.queueId);
  await auditManaged(req, 'managed.queue.deleted', 'supervision_queue', req.params.queueId);
  res.status(204).send();
});

/* Workload routes -------------------------------------------------------- */

router.post('/routes', requirePermission('organization:manage'), validateBody(routeSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof routeSchema>;
  const route = await createRoute(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'managed.route.created', 'workload_route', route.id, {
    exception_type: route.exception_type,
    queue_name: route.queue_name,
  });
  res.status(201).json({ route });
});

router.get('/routes', async (req: Request, res: Response) => {
  res.json({ routes: await listRoutes(req.user!.organization_id) });
});

router.get('/routes/:routeId', async (req: Request, res: Response) => {
  const route = await getRoute(req.user!.organization_id, req.params.routeId);
  if (!route) throw notFound('Workload route not found');
  res.json({ route });
});

router.delete('/routes/:routeId', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  await deleteRoute(req.user!.organization_id, req.params.routeId);
  await auditManaged(req, 'managed.route.deleted', 'workload_route', req.params.routeId);
  res.status(204).send();
});

router.post('/exceptions/:exceptionId/route', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  const result = await routeException(req.user!.organization_id, req.params.exceptionId);
  await auditManaged(req, 'managed.exception.routed', 'exception', result.exception_id, {
    queue_id: result.queue.id,
    queue_name: result.queue.name,
    assigned_to: result.assigned_to,
  });
  res.json(result);
});

/* Health monitors --------------------------------------------------------- */

router.post('/health-monitors', requirePermission('organization:manage'), validateBody(monitorSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof monitorSchema>;
  const monitor = await ensureMonitor(req.user!.organization_id, input.check_key, input.thresholds);
  await auditManaged(req, 'managed.health_monitor.configured', 'health_monitor', monitor.id, {
    check_key: monitor.check_key,
    thresholds: monitor.thresholds,
  });
  res.status(201).json({ monitor });
});

router.get('/health-monitors', async (req: Request, res: Response) => {
  res.json({ monitors: await listMonitors(req.user!.organization_id) });
});

router.get('/health-monitors/:checkKey', async (req: Request, res: Response) => {
  const key = req.params.checkKey as HealthCheckKey;
  if (!HEALTH_CHECK_KEYS.includes(key)) throw notFound('Health check not found');
  const monitor = await getMonitor(req.user!.organization_id, key);
  if (!monitor) throw notFound('Health monitor not configured');
  res.json({ monitor });
});

router.post('/health-monitors/:checkKey/run', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  const key = req.params.checkKey as HealthCheckKey;
  if (!HEALTH_CHECK_KEYS.includes(key)) throw notFound('Health check not found');
  const monitor = await runHealthCheck(req.user!.organization_id, key);
  await auditManaged(req, 'managed.health_check.run', 'health_monitor', monitor.id, {
    check_key: key,
    status: monitor.last_status,
    value: monitor.last_value,
  });
  res.json({ monitor });
});

router.post('/health-monitors/run-all', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  const monitors = await runAllHealthChecks(req.user!.organization_id);
  await auditManaged(req, 'managed.health_checks.run_all', 'health_monitor', null, {
    results: monitors.map((m) => ({ check_key: m.check_key, status: m.last_status })),
  });
  res.json({ monitors });
});

/* Cost budgets ------------------------------------------------------------- */

router.post('/cost-budgets', requirePermission('organization:manage'), validateBody(budgetSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof budgetSchema>;
  const budget = await createBudget(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'managed.cost_budget.created', 'cost_budget', budget.id, {
    scope: budget.scope,
    monthly_budget_cents: budget.monthly_budget_cents,
  });
  res.status(201).json({ budget });
});

router.get('/cost-budgets', async (req: Request, res: Response) => {
  res.json({ budgets: await listBudgets(req.user!.organization_id) });
});

router.get('/cost-budgets/status', async (req: Request, res: Response) => {
  res.json({ budgets: await getBudgetStatus(req.user!.organization_id) });
});

router.delete('/cost-budgets/:budgetId', requirePermission('organization:manage'), async (req: Request, res: Response) => {
  await deleteBudget(req.user!.organization_id, req.params.budgetId);
  await auditManaged(req, 'managed.cost_budget.deleted', 'cost_budget', req.params.budgetId);
  res.status(204).send();
});

/* Onboarding targets ------------------------------------------------------- */

router.post('/onboarding-target', requirePermission('organization:manage'), validateBody(onboardingTargetSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof onboardingTargetSchema>;
  const target = await setOnboardingTarget(req.user!.organization_id, req.user!.id, input.sla_days);
  await auditManaged(req, 'managed.onboarding_target.set', 'onboarding_target', target.organization_id, {
    sla_days: target.sla_days,
  });
  res.status(201).json({ target });
});

router.get('/onboarding', async (req: Request, res: Response) => {
  res.json(await getOnboardingReport(req.user!.organization_id));
});

/* Overview ------------------------------------------------------------------ */

router.get('/overview', async (req: Request, res: Response) => {
  const periodStart = typeof req.query.period_start === 'string' && DATE_RE.test(req.query.period_start)
    ? req.query.period_start
    : new Date().toISOString().slice(0, 8) + '01';
  const periodEnd = typeof req.query.period_end === 'string' && DATE_RE.test(req.query.period_end)
    ? req.query.period_end
    : new Date().toISOString().slice(0, 10);
  res.json(await getManagedOverview(req.user!.organization_id, periodStart, periodEnd));
});

export const managedOperationsRouter = router;
export default router;
