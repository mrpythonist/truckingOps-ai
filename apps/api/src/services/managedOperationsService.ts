import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { computeMargin, getUsageSummary } from './usageService';

/* ------------------------------------------------------------------ */
/* v1.6.0 Scalable Managed Operations                                  */
/* ------------------------------------------------------------------ */

/**
 * Supervision queues and workload routing, automated health
 * monitoring, AI cost budgets, standardized onboarding targets, and
 * the service-delivery margin view. Health checks run against the
 * real tables and record pass/warn/fail with the measured value.
 * Cost status is computed from real usage and measured rates. Nothing
 * here asserts a healthy customer — a check with no data reports
 * 'unknown' until it runs.
 */

export const EXCEPTION_TYPES = [
  'missing_field',
  'duplicate_candidate',
  'rate_mismatch',
  'missing_document',
  'document_mismatch',
  'overdue_invoice',
  'compliance_flag',
  'integration_error',
  'agent_error',
  'approval_rejected',
] as const;

export type HealthCheckKey =
  | 'pending_approvals_age'
  | 'failed_jobs'
  | 'unmeasured_costs'
  | 'open_exceptions'
  | 'stale_loads';

export const HEALTH_CHECK_KEYS: HealthCheckKey[] = [
  'pending_approvals_age',
  'failed_jobs',
  'unmeasured_costs',
  'open_exceptions',
  'stale_loads',
];

export const DEFAULT_THRESHOLDS: Record<HealthCheckKey, Record<string, number>> = {
  pending_approvals_age: { max_pending: 5, max_age_hours: 24 },
  failed_jobs: { max_failed: 5 },
  unmeasured_costs: {},
  open_exceptions: { max_high: 0, max_open: 10 },
  stale_loads: { max_stale: 3 },
};

export interface SupervisionQueueRow {
  id: string;
  organization_id: string;
  name: string;
  description: string | null;
  exception_types: string[];
  assigned_to: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkloadRouteRow {
  id: string;
  organization_id: string;
  exception_type: string;
  queue_id: string;
  queue_name: string;
  priority: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface HealthMonitorRow {
  id: string;
  organization_id: string;
  check_key: HealthCheckKey;
  thresholds: Record<string, number>;
  last_run_at: string | null;
  last_status: 'pass' | 'warn' | 'fail' | null;
  last_value: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
}

export interface CostBudgetRow {
  id: string;
  organization_id: string;
  scope: string;
  monthly_budget_cents: number;
  alert_at_percent: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const QUEUE_COLUMNS =
  'id, organization_id, name, description, exception_types, assigned_to, created_by, created_at, updated_at';
const MONITOR_COLUMNS =
  'id, organization_id, check_key, thresholds, last_run_at, last_status, last_value, created_at, updated_at';
const BUDGET_COLUMNS =
  'id, organization_id, scope, monthly_budget_cents, alert_at_percent, created_by, created_at, updated_at';

/* Supervision queues --------------------------------------------------- */

export async function createQueue(
  organizationId: string,
  userId: string,
  input: { name: string; description?: string | null; exception_types?: string[]; assigned_to?: string | null },
): Promise<SupervisionQueueRow> {
  if (input.name.trim().length === 0 || input.name.length > 200) {
    throw validationError('name is required and at most 200 characters');
  }
  const types = input.exception_types ?? [];
  for (const t of types) {
    if (!(EXCEPTION_TYPES as readonly string[]).includes(t)) {
      throw validationError(`Unknown exception type: ${t}`);
    }
  }
  if (input.assigned_to) {
    const user = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2`,
      [input.assigned_to, organizationId],
    );
    if (!user) throw notFound('Assigned user not found in this organization');
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM supervision_queues WHERE organization_id = $1 AND name = $2`,
    [organizationId, input.name.trim()],
  );
  if (existing) throw conflict(`A queue named '${input.name.trim()}' already exists`);
  return (await queryOne<SupervisionQueueRow>(
    `INSERT INTO supervision_queues (organization_id, name, description, exception_types, assigned_to, created_by)
     VALUES ($1, $2, $3, $4::jsonb, $5, $6) RETURNING ${QUEUE_COLUMNS}`,
    [
      organizationId,
      input.name.trim(),
      input.description ?? null,
      JSON.stringify(types),
      input.assigned_to ?? null,
      userId,
    ],
  )) as SupervisionQueueRow;
}

export async function listQueues(organizationId: string): Promise<SupervisionQueueRow[]> {
  return query<SupervisionQueueRow>(
    `SELECT ${QUEUE_COLUMNS} FROM supervision_queues WHERE organization_id = $1 ORDER BY name`,
    [organizationId],
  );
}

export async function getQueue(
  organizationId: string,
  queueId: string,
): Promise<SupervisionQueueRow | null> {
  return queryOne<SupervisionQueueRow>(
    `SELECT ${QUEUE_COLUMNS} FROM supervision_queues WHERE id = $1 AND organization_id = $2`,
    [queueId, organizationId],
  );
}

export async function updateQueue(
  organizationId: string,
  queueId: string,
  input: { description?: string | null; exception_types?: string[]; assigned_to?: string | null },
): Promise<SupervisionQueueRow> {
  const existing = await getQueue(organizationId, queueId);
  if (!existing) throw notFound('Supervision queue not found');
  if (input.exception_types) {
    for (const t of input.exception_types) {
      if (!(EXCEPTION_TYPES as readonly string[]).includes(t)) {
        throw validationError(`Unknown exception type: ${t}`);
      }
    }
  }
  if (input.assigned_to) {
    const user = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2`,
      [input.assigned_to, organizationId],
    );
    if (!user) throw notFound('Assigned user not found in this organization');
  }
  return (await queryOne<SupervisionQueueRow>(
    `UPDATE supervision_queues
     SET description = COALESCE($3, description),
         exception_types = COALESCE($4::jsonb, exception_types),
         assigned_to = COALESCE($5, assigned_to),
         updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING ${QUEUE_COLUMNS}`,
    [
      queueId,
      organizationId,
      input.description ?? null,
      input.exception_types ? JSON.stringify(input.exception_types) : null,
      input.assigned_to ?? null,
    ],
  )) as SupervisionQueueRow;
}

export async function deleteQueue(organizationId: string, queueId: string): Promise<void> {
  const existing = await getQueue(organizationId, queueId);
  if (!existing) throw notFound('Supervision queue not found');
  await query(`DELETE FROM supervision_queues WHERE id = $1 AND organization_id = $2`, [
    queueId,
    organizationId,
  ]);
}

/* Workload routing ------------------------------------------------------ */

export async function createRoute(
  organizationId: string,
  userId: string,
  input: { exception_type: string; queue_id: string; priority?: number },
): Promise<WorkloadRouteRow> {
  if (!(EXCEPTION_TYPES as readonly string[]).includes(input.exception_type)) {
    throw validationError(`Unknown exception type: ${input.exception_type}`);
  }
  const queue = await getQueue(organizationId, input.queue_id);
  if (!queue) throw notFound('Supervision queue not found');
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM workload_routes WHERE organization_id = $1 AND exception_type = $2`,
    [organizationId, input.exception_type],
  );
  if (existing) {
    throw conflict(`A route for exception type '${input.exception_type}' already exists`);
  }
  const row = await queryOne<{ id: string }>(
    `INSERT INTO workload_routes (organization_id, exception_type, queue_id, priority, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [organizationId, input.exception_type, input.queue_id, input.priority ?? 0, userId],
  );
  return (await getRoute(organizationId, row!.id)) as WorkloadRouteRow;
}

export async function getRoute(
  organizationId: string,
  routeId: string,
): Promise<WorkloadRouteRow | null> {
  return queryOne<WorkloadRouteRow>(
    `SELECT r.id, r.organization_id, r.exception_type, r.queue_id, q.name AS queue_name,
            r.priority, r.created_by, r.created_at, r.updated_at
     FROM workload_routes r JOIN supervision_queues q ON q.id = r.queue_id
     WHERE r.id = $1 AND r.organization_id = $2`,
    [routeId, organizationId],
  );
}

export async function listRoutes(organizationId: string): Promise<WorkloadRouteRow[]> {
  return query<WorkloadRouteRow>(
    `SELECT r.id, r.organization_id, r.exception_type, r.queue_id, q.name AS queue_name,
            r.priority, r.created_by, r.created_at, r.updated_at
     FROM workload_routes r JOIN supervision_queues q ON q.id = r.queue_id
     WHERE r.organization_id = $1 ORDER BY r.priority DESC, r.exception_type`,
    [organizationId],
  );
}

export async function deleteRoute(organizationId: string, routeId: string): Promise<void> {
  const existing = await getRoute(organizationId, routeId);
  if (!existing) throw notFound('Workload route not found');
  await query(`DELETE FROM workload_routes WHERE id = $1 AND organization_id = $2`, [
    routeId,
    organizationId,
  ]);
}

/** Send one exception to its routed queue (assigns the queue's user when set). */
export async function routeException(
  organizationId: string,
  exceptionId: string,
): Promise<{ exception_id: string; queue: SupervisionQueueRow; assigned_to: string | null }> {
  const exception = await queryOne<{ id: string; type: string; status: string }>(
    `SELECT id, type, status FROM exceptions WHERE id = $1 AND organization_id = $2`,
    [exceptionId, organizationId],
  );
  if (!exception) throw notFound('Exception not found');
  const route = await queryOne<{ queue_id: string }>(
    `SELECT queue_id FROM workload_routes WHERE organization_id = $1 AND exception_type = $2`,
    [organizationId, exception.type],
  );
  if (!route) {
    throw notFound(`No workload route exists for exception type '${exception.type}'`);
  }
  const queue = (await getQueue(organizationId, route.queue_id)) as SupervisionQueueRow;
  await query(
    `UPDATE exceptions SET assigned_to = $3, updated_at = now() WHERE id = $1 AND organization_id = $2`,
    [exceptionId, organizationId, queue.assigned_to],
  );
  return { exception_id: exceptionId, queue, assigned_to: queue.assigned_to };
}

/* Health monitors -------------------------------------------------------- */

export async function ensureMonitor(
  organizationId: string,
  checkKey: HealthCheckKey,
  thresholds?: Record<string, number>,
): Promise<HealthMonitorRow> {
  const merged = { ...DEFAULT_THRESHOLDS[checkKey], ...(thresholds ?? {}) };
  return (await queryOne<HealthMonitorRow>(
    `INSERT INTO health_monitors (organization_id, check_key, thresholds)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (organization_id, check_key)
     DO UPDATE SET thresholds = EXCLUDED.thresholds, updated_at = now()
     RETURNING ${MONITOR_COLUMNS}`,
    [organizationId, checkKey, JSON.stringify(merged)],
  )) as HealthMonitorRow;
}

export async function listMonitors(organizationId: string): Promise<HealthMonitorRow[]> {
  return query<HealthMonitorRow>(
    `SELECT ${MONITOR_COLUMNS} FROM health_monitors WHERE organization_id = $1 ORDER BY check_key`,
    [organizationId],
  );
}

export async function getMonitor(
  organizationId: string,
  checkKey: HealthCheckKey,
): Promise<HealthMonitorRow | null> {
  return queryOne<HealthMonitorRow>(
    `SELECT ${MONITOR_COLUMNS} FROM health_monitors WHERE organization_id = $1 AND check_key = $2`,
    [organizationId, checkKey],
  );
}

async function runCheck(
  organizationId: string,
  checkKey: HealthCheckKey,
  thresholds: Record<string, number>,
): Promise<{ status: 'pass' | 'warn' | 'fail'; value: Record<string, unknown> }> {
  if (checkKey === 'pending_approvals_age') {
    const row = await queryOne<{ pending: string; oldest_hours: string | null }>(
      `SELECT COUNT(*) AS pending,
              MAX(EXTRACT(EPOCH FROM (now() - created_at)) / 3600) AS oldest_hours
       FROM approvals WHERE organization_id = $1 AND status = 'pending'`,
      [organizationId],
    );
    const pending = Number(row!.pending);
    const oldest = row!.oldest_hours === null ? null : Number(row!.oldest_hours);
    const maxPending = thresholds.max_pending ?? DEFAULT_THRESHOLDS.pending_approvals_age.max_pending;
    const maxAge = thresholds.max_age_hours ?? DEFAULT_THRESHOLDS.pending_approvals_age.max_age_hours;
    const status =
      pending > maxPending || (oldest !== null && oldest > maxAge)
        ? 'fail'
        : pending > 0
          ? 'warn'
          : 'pass';
    return { status, value: { pending_count: pending, oldest_age_hours: oldest, max_pending: maxPending, max_age_hours: maxAge } };
  }
  if (checkKey === 'failed_jobs') {
    // Tenant-scoped only: dead-letter jobs with a NULL organization_id
    // are platform-wide, not this tenant's, and must not fail a
    // tenant's health check.
    const row = await queryOne<{ failed: string }>(
      `SELECT COUNT(*) AS failed FROM dead_letter_jobs
       WHERE organization_id = $1
         AND status = 'pending' AND failed_at >= now() - INTERVAL '24 hours'`,
      [organizationId],
    );
    const failed = Number(row!.failed);
    const maxFailed = thresholds.max_failed ?? DEFAULT_THRESHOLDS.failed_jobs.max_failed;
    return {
      status: failed > maxFailed ? 'fail' : failed > 0 ? 'warn' : 'pass',
      value: { failed_jobs_24h: failed, max_failed: maxFailed },
    };
  }
  if (checkKey === 'unmeasured_costs') {
    const start = new Date();
    const periodStart = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-01`;
    const periodEnd = new Date(start.getFullYear(), start.getMonth() + 1, 0)
      .toISOString()
      .slice(0, 10);
    const summary = await getUsageSummary(organizationId, periodStart, periodEnd);
    return {
      status: summary.cost_known ? 'pass' : 'fail',
      value: {
        cost_known: summary.cost_known,
        unpriced_metrics: summary.unpriced_metrics,
        period_start: periodStart,
        period_end: periodEnd,
      },
    };
  }
  if (checkKey === 'open_exceptions') {
    const row = await queryOne<{ open: string; high: string }>(
      `SELECT COUNT(*) FILTER (WHERE status IN ('open', 'in_review')) AS open,
              COUNT(*) FILTER (WHERE status IN ('open', 'in_review') AND severity = 'high') AS high
       FROM exceptions WHERE organization_id = $1`,
      [organizationId],
    );
    const openCount = Number(row!.open);
    const high = Number(row!.high);
    const maxHigh = thresholds.max_high ?? DEFAULT_THRESHOLDS.open_exceptions.max_high;
    const maxOpen = thresholds.max_open ?? DEFAULT_THRESHOLDS.open_exceptions.max_open;
    return {
      status: high > maxHigh ? 'fail' : openCount > maxOpen ? 'warn' : 'pass',
      value: { open_count: openCount, high_severity_open: high, max_high: maxHigh, max_open: maxOpen },
    };
  }
  // stale_loads
  const row = await queryOne<{ stale: string }>(
    `SELECT COUNT(*) AS stale FROM loads
     WHERE organization_id = $1 AND deleted_at IS NULL
       AND delivery_date < CURRENT_DATE
       AND status NOT IN ('delivered', 'invoiced', 'paid', 'cancelled')`,
    [organizationId],
  );
  const stale = Number(row!.stale);
  const maxStale = thresholds.max_stale ?? DEFAULT_THRESHOLDS.stale_loads.max_stale;
  return {
    status: stale > maxStale ? 'fail' : stale > 0 ? 'warn' : 'pass',
    value: { stale_loads: stale, max_stale: maxStale },
  };
}

export async function runHealthCheck(
  organizationId: string,
  checkKey: HealthCheckKey,
): Promise<HealthMonitorRow> {
  // Create with defaults only when the monitor does not exist yet.
  // Never overwrite thresholds a user configured: ensureMonitor with
  // no thresholds would reset them to the defaults on every run.
  let monitor = await getMonitor(organizationId, checkKey);
  if (!monitor) {
    monitor = await ensureMonitor(organizationId, checkKey);
  }
  const result = await runCheck(organizationId, checkKey, monitor.thresholds);
  return (await queryOne<HealthMonitorRow>(
    `UPDATE health_monitors
     SET last_run_at = now(), last_status = $3, last_value = $4::jsonb, updated_at = now()
     WHERE organization_id = $1 AND check_key = $2 RETURNING ${MONITOR_COLUMNS}`,
    [organizationId, checkKey, result.status, JSON.stringify(result.value)],
  )) as HealthMonitorRow;
}

export async function runAllHealthChecks(organizationId: string): Promise<HealthMonitorRow[]> {
  const results: HealthMonitorRow[] = [];
  for (const key of HEALTH_CHECK_KEYS) {
    results.push(await runHealthCheck(organizationId, key));
  }
  return results;
}

/* Cost budgets ------------------------------------------------------------ */

export async function createBudget(
  organizationId: string,
  userId: string,
  input: { scope: string; monthly_budget_cents: number; alert_at_percent?: number },
): Promise<CostBudgetRow> {
  const scopes = ['all', 'agent_execution', 'document_processed', 'llm_tokens', 'api_request', 'storage_gb', 'human_review_minutes'];
  if (!scopes.includes(input.scope)) {
    throw validationError(`scope must be one of: ${scopes.join(', ')}`);
  }
  if (!Number.isInteger(input.monthly_budget_cents) || input.monthly_budget_cents <= 0) {
    throw validationError('monthly_budget_cents must be a positive integer');
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM cost_budgets WHERE organization_id = $1 AND scope = $2`,
    [organizationId, input.scope],
  );
  if (existing) throw conflict(`A cost budget for scope '${input.scope}' already exists`);
  return (await queryOne<CostBudgetRow>(
    `INSERT INTO cost_budgets (organization_id, scope, monthly_budget_cents, alert_at_percent, created_by)
     VALUES ($1, $2, $3, $4, $5) RETURNING ${BUDGET_COLUMNS}`,
    [
      organizationId,
      input.scope,
      input.monthly_budget_cents,
      input.alert_at_percent ?? 80,
      userId,
    ],
  )) as CostBudgetRow;
}

export async function listBudgets(organizationId: string): Promise<CostBudgetRow[]> {
  return query<CostBudgetRow>(
    `SELECT ${BUDGET_COLUMNS} FROM cost_budgets WHERE organization_id = $1 ORDER BY scope`,
    [organizationId],
  );
}

export async function deleteBudget(organizationId: string, budgetId: string): Promise<void> {
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM cost_budgets WHERE id = $1 AND organization_id = $2`,
    [budgetId, organizationId],
  );
  if (!existing) throw notFound('Cost budget not found');
  await query(`DELETE FROM cost_budgets WHERE id = $1 AND organization_id = $2`, [
    budgetId,
    organizationId,
  ]);
}

export interface BudgetStatus {
  budget: CostBudgetRow;
  month: string;
  cost_cents: number | null;
  percent_used: number | null;
  alert: boolean;
  over_budget: boolean;
  status: 'ok' | 'alert' | 'over' | 'unknown';
}

export async function getBudgetStatus(organizationId: string): Promise<BudgetStatus[]> {
  const budgets = await listBudgets(organizationId);
  const now = new Date();
  const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
  const summary = await getUsageSummary(organizationId, periodStart, periodEnd);
  const month = periodStart.slice(0, 7);
  return budgets.map((budget) => {
    let cost: number | null;
    if (budget.scope === 'all') {
      cost = summary.total_cost_cents;
    } else {
      const metric = summary.metrics.find((m) => m.metric === budget.scope);
      cost = metric ? metric.cost_cents : null;
    }
    const percent = cost === null ? null : (cost / budget.monthly_budget_cents) * 100;
    const alert = percent !== null && percent >= budget.alert_at_percent;
    const over = percent !== null && percent >= 100;
    return {
      budget,
      month,
      cost_cents: cost,
      percent_used: percent === null ? null : Math.round(percent * 100) / 100,
      alert,
      over_budget: over,
      status: cost === null ? 'unknown' : over ? 'over' : alert ? 'alert' : 'ok',
    };
  });
}

/* Onboarding targets ------------------------------------------------------- */

export async function setOnboardingTarget(
  organizationId: string,
  userId: string,
  slaDays: number,
): Promise<{ organization_id: string; sla_days: number }> {
  if (!Number.isInteger(slaDays) || slaDays < 1 || slaDays > 90) {
    throw validationError('sla_days must be an integer between 1 and 90');
  }
  const row = await queryOne<{ organization_id: string; sla_days: number }>(
    `INSERT INTO onboarding_targets (organization_id, sla_days, created_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (organization_id)
     DO UPDATE SET sla_days = EXCLUDED.sla_days, updated_at = now()
     RETURNING organization_id, sla_days`,
    [organizationId, slaDays, userId],
  );
  return row!;
}

export async function getOnboardingReport(
  organizationId: string,
): Promise<{
  organization_id: string;
  checklist: { status: string; started_at: string | null; steps_done: number; steps_total: number } | null;
  sla_days: number;
  target_date: string | null;
  days_elapsed: number | null;
  on_track: boolean | null;
}> {
  const target = await queryOne<{ sla_days: number }>(
    `SELECT sla_days FROM onboarding_targets WHERE organization_id = $1`,
    [organizationId],
  );
  const slaDays = target?.sla_days ?? 14;
  const checklist = await queryOne<{
    id: string;
    status: string;
    started_at: string;
  }>(
    `SELECT id, status, started_at FROM onboarding_checklists WHERE organization_id = $1`,
    [organizationId],
  );
  if (!checklist) {
    return {
      organization_id: organizationId,
      checklist: null,
      sla_days: slaDays,
      target_date: null,
      days_elapsed: null,
      on_track: null,
    };
  }
  const steps = await queryOne<{ done: string; total: string }>(
    `SELECT COUNT(*) FILTER (WHERE status IN ('complete', 'skipped')) AS done,
            COUNT(*) AS total
     FROM onboarding_checklist_items WHERE checklist_id = $1`,
    [checklist.id],
  );
  const started = new Date(checklist.started_at);
  const daysElapsed = Math.floor((Date.now() - started.getTime()) / (24 * 3600 * 1000));
  const targetDate = new Date(started.getTime() + slaDays * 24 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);
  const onTrack =
    checklist.status === 'complete' ? true : daysElapsed <= slaDays;
  return {
    organization_id: organizationId,
    checklist: {
      status: checklist.status,
      started_at: checklist.started_at,
      steps_done: Number(steps!.done),
      steps_total: Number(steps!.total),
    },
    sla_days: slaDays,
    target_date: targetDate,
    days_elapsed: daysElapsed,
    on_track: onTrack,
  };
}

/* Overview ------------------------------------------------------------------ */

export async function getManagedOverview(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<{
  organization_id: string;
  period_start: string;
  period_end: string;
  health: HealthMonitorRow[];
  budgets: BudgetStatus[];
  margin: {
    revenue_cents: number;
    cost_cents: number | null;
    margin_cents: number | null;
    margin_percent: number | null;
    margin_known: boolean;
    unpriced_metrics: string[];
  };
  onboarding: Awaited<ReturnType<typeof getOnboardingReport>>;
}> {
  const margin = await computeMargin(organizationId, periodStart, periodEnd);
  return {
    organization_id: organizationId,
    period_start: periodStart,
    period_end: periodEnd,
    health: await listMonitors(organizationId),
    budgets: await getBudgetStatus(organizationId),
    margin: {
      revenue_cents: margin.revenue_cents,
      cost_cents: margin.cost_cents,
      margin_cents: margin.margin_cents,
      margin_percent: margin.margin_percent,
      margin_known: margin.margin_known,
      unpriced_metrics: margin.unpriced_metrics,
    },
    onboarding: await getOnboardingReport(organizationId),
  };
}
