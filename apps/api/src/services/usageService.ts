/**
 * Usage and Cost Management (v0.9.3).
 *
 * Metering reads usage_records (migration 009); costing reads
 * cost_rates (migration 044). A NULL rate means "not yet measured":
 * no cost or margin is ever computed from an invented number — the
 * summary reports cost_known=false and names the unpriced metrics,
 * and the margin reports margin_known=false. Rates are set by a
 * Platform Admin only when measured pilot costs exist.
 *
 * Gross margin is a platform-internal number: revenue is the sum of
 * the customer's paid billing invoices in the period; cost is usage
 * times rates. Only a Platform Admin sees it — a customer sees
 * usage, costs, limits, and alerts, never the platform's margin.
 *
 * Limits are reporting thresholds, not hard blocks: reaching a limit
 * flags limit_exceeded in the summary; no agent is stopped
 * mid-flight by a limit row.
 */
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

export const USAGE_METRICS = [
  'agent_execution',
  'document_processed',
  'llm_tokens',
  'api_request',
  'storage_gb',
  'human_review_minutes',
] as const;
export type UsageMetric = (typeof USAGE_METRICS)[number];

function isMetric(value: string): value is UsageMetric {
  return (USAGE_METRICS as readonly string[]).includes(value);
}

export interface CostRateRow {
  metric: UsageMetric;
  unit_cost_cents: number | null;
  currency: string;
  effective_from: string;
  set_by: string | null;
}

export interface UsageRecordRow {
  id: string;
  organization_id: string;
  metric: UsageMetric;
  quantity: string;
  unit_cost_cents: number | null;
  agent_execution_id: string | null;
  recorded_at: string;
}

export interface UsageLimitRow {
  id: string;
  organization_id: string;
  metric: UsageMetric;
  limit_quantity: string;
  period: string;
  alert_at_percent: number;
}

export interface CostAlertRow {
  id: string;
  organization_id: string;
  metric: UsageMetric;
  threshold_cents: number;
  usage_cents: number;
  status: 'active' | 'triggered' | 'acknowledged';
  triggered_at: string | null;
  acknowledged_by: string | null;
  acknowledged_at: string | null;
}

export interface MetricSummary {
  metric: UsageMetric;
  quantity: number;
  unit_cost_cents: number | null;
  cost_cents: number | null;
  limit_quantity: number | null;
  alert_at_percent: number | null;
  limit_exceeded: boolean;
  approaching_limit: boolean;
}

export interface UsageSummary {
  organization_id: string;
  period_start: string;
  period_end: string;
  metrics: MetricSummary[];
  total_cost_cents: number | null;
  cost_known: boolean;
  unpriced_metrics: UsageMetric[];
}

export interface MarginReport {
  organization_id: string;
  period_start: string;
  period_end: string;
  revenue_cents: number;
  cost_cents: number | null;
  margin_cents: number | null;
  margin_percent: number | null;
  margin_known: boolean;
  unpriced_metrics: UsageMetric[];
  paid_invoices: number;
}

export async function getCostRates(): Promise<CostRateRow[]> {
  const rows = await query<CostRateRow>(
    `SELECT metric, unit_cost_cents, currency,
            to_char(effective_from, 'YYYY-MM-DD') AS effective_from, set_by
     FROM cost_rates ORDER BY metric`,
  );
  return rows;
}

export async function getCostRate(metric: UsageMetric): Promise<number | null> {
  const row = await queryOne<{ unit_cost_cents: number | null }>(
    `SELECT unit_cost_cents FROM cost_rates WHERE metric = $1`,
    [metric],
  );
  return row?.unit_cost_cents ?? null;
}

export async function setCostRate(
  metric: string,
  unitCostCents: number | null,
  userId: string,
): Promise<CostRateRow> {
  if (!isMetric(metric)) throw validationError(`Unknown usage metric: ${metric}`);
  if (unitCostCents !== null && unitCostCents < 0)
    throw validationError('unit_cost_cents must be zero or positive');
  const row = await queryOne<CostRateRow>(
    `INSERT INTO cost_rates (metric, unit_cost_cents, set_by)
     VALUES ($1, $2, $3)
     ON CONFLICT (metric) DO UPDATE
       SET unit_cost_cents = EXCLUDED.unit_cost_cents, set_by = EXCLUDED.set_by,
           effective_from = CURRENT_DATE, updated_at = now()
     RETURNING metric, unit_cost_cents, currency,
               to_char(effective_from, 'YYYY-MM-DD') AS effective_from, set_by`,
    [metric, unitCostCents, userId],
  );
  return row!;
}

export async function recordUsage(
  organizationId: string,
  userId: string,
  metric: string,
  quantity: number,
  agentExecutionId?: string,
): Promise<UsageRecordRow> {
  if (!isMetric(metric)) throw validationError(`Unknown usage metric: ${metric}`);
  if (!Number.isFinite(quantity) || quantity <= 0)
    throw validationError('quantity must be a positive number');
  const unitCost = await getCostRate(metric);
  const row = await queryOne<UsageRecordRow>(
    `INSERT INTO usage_records
       (organization_id, metric, quantity, unit_cost_cents, agent_execution_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, organization_id, metric, quantity, unit_cost_cents,
               agent_execution_id, recorded_at`,
    [organizationId, metric, quantity, unitCost, agentExecutionId ?? null],
  );
  await evaluateCostAlerts(organizationId, metric);
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'usage.record',
    subject_type: 'usage_record',
    subject_id: row!.id,
    details: { metric, quantity },
  });
  return row!;
}

/** One agent_execution usage row per agent execution (metering hook). */
export async function recordUsageForExecution(
  organizationId: string,
  agentExecutionId: string,
): Promise<UsageRecordRow | null> {
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM usage_records WHERE agent_execution_id = $1 AND metric = 'agent_execution'`,
    [agentExecutionId],
  );
  if (existing) return null;
  const unitCost = await getCostRate('agent_execution');
  const row = await queryOne<UsageRecordRow>(
    `INSERT INTO usage_records
       (organization_id, metric, quantity, unit_cost_cents, agent_execution_id)
     VALUES ($1, 'agent_execution', 1, $2, $3)
     RETURNING id, organization_id, metric, quantity, unit_cost_cents,
               agent_execution_id, recorded_at`,
    [organizationId, unitCost, agentExecutionId],
  );
  await evaluateCostAlerts(organizationId, 'agent_execution');
  return row!;
}

async function monthCost(organizationId: string, metric: UsageMetric): Promise<number> {
  const row = await queryOne<{ cost: string }>(
    `SELECT COALESCE(SUM(quantity * unit_cost_cents), 0)::text AS cost
     FROM usage_records
     WHERE organization_id = $1 AND metric = $2
       AND date_trunc('month', recorded_at) = date_trunc('month', now())
       AND unit_cost_cents IS NOT NULL`,
    [organizationId, metric],
  );
  return Number(row?.cost ?? 0);
}

/** Re-evaluate cost alerts for one metric against this month's cost. */
export async function evaluateCostAlerts(
  organizationId: string,
  metric: UsageMetric,
): Promise<void> {
  const cost = await monthCost(organizationId, metric);
  const alerts = await query<CostAlertRow>(
    `SELECT * FROM cost_alerts WHERE organization_id = $1 AND metric = $2`,
    [organizationId, metric],
  );
  for (const alert of alerts) {
    if (cost >= alert.threshold_cents && alert.status === 'active') {
      await query(
        `UPDATE cost_alerts SET status = 'triggered', usage_cents = $2, triggered_at = now(),
                updated_at = now() WHERE id = $1`,
        [alert.id, Math.round(cost)],
      );
    } else if (cost < alert.threshold_cents && alert.status !== 'active') {
      // Cost fell back below the threshold: re-arm the rule. An
      // acknowledged alert also re-arms — the next crossing fires again.
      await query(
        `UPDATE cost_alerts SET status = 'active', usage_cents = $2, triggered_at = NULL,
                acknowledged_by = NULL, acknowledged_at = NULL, updated_at = now() WHERE id = $1`,
        [alert.id, Math.round(cost)],
      );
    } else {
      await query(`UPDATE cost_alerts SET usage_cents = $2, updated_at = now() WHERE id = $1`, [
        alert.id,
        Math.round(cost),
      ]);
    }
  }
}

export async function getUsageSummary(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<UsageSummary> {
  const rates = await getCostRates();
  const rateByMetric = new Map(rates.map((r) => [r.metric, r.unit_cost_cents]));
  const limits = await query<UsageLimitRow>(
    `SELECT * FROM usage_limits WHERE organization_id = $1`,
    [organizationId],
  );
  const limitByMetric = new Map(limits.map((l) => [l.metric, l]));
  const totals = await query<{ metric: UsageMetric; quantity: string }>(
    `SELECT metric, SUM(quantity)::text AS quantity FROM usage_records
     WHERE organization_id = $1 AND recorded_at >= $2::date
       AND recorded_at < ($3::date + INTERVAL '1 day')
     GROUP BY metric`,
    [organizationId, periodStart, periodEnd],
  );
  const quantityByMetric = new Map(totals.map((t) => [t.metric, Number(t.quantity)]));
  const metrics: MetricSummary[] = [];
  const unpriced: UsageMetric[] = [];
  let totalCost = 0;
  let costKnown = true;
  for (const metric of USAGE_METRICS) {
    const quantity = quantityByMetric.get(metric) ?? 0;
    const unitCost = rateByMetric.get(metric) ?? null;
    let cost: number | null = null;
    if (quantity > 0) {
      if (unitCost === null) {
        costKnown = false;
        unpriced.push(metric);
      } else {
        cost = quantity * unitCost;
        totalCost += cost;
      }
    }
    const limit = limitByMetric.get(metric);
    const limitQuantity = limit ? Number(limit.limit_quantity) : null;
    metrics.push({
      metric,
      quantity,
      unit_cost_cents: unitCost,
      cost_cents: cost,
      limit_quantity: limitQuantity,
      alert_at_percent: limit?.alert_at_percent ?? null,
      limit_exceeded: limitQuantity !== null && quantity >= limitQuantity,
      approaching_limit:
        limitQuantity !== null &&
        quantity >= (limitQuantity * (limit?.alert_at_percent ?? 80)) / 100 &&
        quantity < limitQuantity,
    });
  }
  return {
    organization_id: organizationId,
    period_start: periodStart,
    period_end: periodEnd,
    metrics,
    total_cost_cents: costKnown ? totalCost : null,
    cost_known: costKnown,
    unpriced_metrics: unpriced,
  };
}

export async function computeMargin(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<MarginReport> {
  const summary = await getUsageSummary(organizationId, periodStart, periodEnd);
  const revenue = await queryOne<{ total: string; count: string }>(
    `SELECT COALESCE(SUM(total_cents), 0)::text AS total, COUNT(*)::text AS count
     FROM billing_invoices
     WHERE organization_id = $1 AND status = 'paid'
       AND paid_at >= $2::date AND paid_at < ($3::date + INTERVAL '1 day')`,
    [organizationId, periodStart, periodEnd],
  );
  const revenueCents = Number(revenue?.total ?? 0);
  const marginKnown = summary.cost_known;
  const costCents = marginKnown ? summary.total_cost_cents : null;
  const marginCents = marginKnown && costCents !== null ? revenueCents - costCents : null;
  return {
    organization_id: organizationId,
    period_start: periodStart,
    period_end: periodEnd,
    revenue_cents: revenueCents,
    cost_cents: costCents,
    margin_cents: marginCents,
    margin_percent:
      marginCents !== null && revenueCents > 0
        ? Math.round((marginCents / revenueCents) * 10000) / 100
        : null,
    margin_known: marginKnown,
    unpriced_metrics: summary.unpriced_metrics,
    paid_invoices: Number(revenue?.count ?? 0),
  };
}

export async function setUsageLimit(
  organizationId: string,
  userId: string,
  metric: string,
  limitQuantity: number,
  alertAtPercent?: number,
): Promise<UsageLimitRow> {
  if (!isMetric(metric)) throw validationError(`Unknown usage metric: ${metric}`);
  if (!Number.isFinite(limitQuantity) || limitQuantity <= 0)
    throw validationError('limit_quantity must be a positive number');
  if (alertAtPercent !== undefined && (alertAtPercent <= 0 || alertAtPercent > 100))
    throw validationError('alert_at_percent must be between 1 and 100');
  const row = await queryOne<UsageLimitRow>(
    `INSERT INTO usage_limits
       (organization_id, metric, limit_quantity, period, alert_at_percent, created_by)
     VALUES ($1, $2, $3, 'month', $4, $5)
     ON CONFLICT (organization_id, metric, period) DO UPDATE
       SET limit_quantity = EXCLUDED.limit_quantity,
           alert_at_percent = EXCLUDED.alert_at_percent, updated_at = now()
     RETURNING *`,
    [organizationId, metric, limitQuantity, alertAtPercent ?? 80, userId],
  );
  return row!;
}

export async function listUsageLimits(organizationId: string): Promise<UsageLimitRow[]> {
  return query<UsageLimitRow>(
    `SELECT * FROM usage_limits WHERE organization_id = $1 ORDER BY metric`,
    [organizationId],
  );
}

export async function createCostAlert(
  organizationId: string,
  userId: string,
  metric: string,
  thresholdCents: number,
): Promise<CostAlertRow> {
  if (!isMetric(metric)) throw validationError(`Unknown usage metric: ${metric}`);
  if (!Number.isFinite(thresholdCents) || thresholdCents <= 0)
    throw validationError('threshold_cents must be a positive number');
  const row = await queryOne<CostAlertRow>(
    `INSERT INTO cost_alerts (organization_id, metric, threshold_cents)
     VALUES ($1, $2, $3) RETURNING *`,
    [organizationId, metric, thresholdCents],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'usage.cost_alert.create',
    subject_type: 'cost_alert',
    subject_id: row!.id,
    details: { metric, threshold_cents: thresholdCents },
  });
  return row!;
}

export async function listCostAlerts(
  organizationId: string | null,
  status?: string,
): Promise<CostAlertRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (organizationId) {
    params.push(organizationId);
    conditions.push(`organization_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return query<CostAlertRow>(`SELECT * FROM cost_alerts ${where} ORDER BY created_at DESC`, params);
}

export async function acknowledgeCostAlert(
  organizationId: string,
  userId: string,
  alertId: string,
): Promise<CostAlertRow> {
  const row = await queryOne<CostAlertRow>(
    `SELECT * FROM cost_alerts WHERE id = $1 AND organization_id = $2`,
    [alertId, organizationId],
  );
  if (!row) throw notFound('Cost alert not found');
  if (row.status !== 'triggered') throw conflict(`Cost alert is ${row.status}, not triggered`);
  const updated = await queryOne<CostAlertRow>(
    `UPDATE cost_alerts SET status = 'acknowledged', acknowledged_by = $2,
            acknowledged_at = now(), updated_at = now()
     WHERE id = $1 RETURNING *`,
    [alertId, userId],
  );
  return updated!;
}
