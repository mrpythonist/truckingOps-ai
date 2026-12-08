import { query, queryOne } from '../db';
import { validationError } from '../errors';
import { computeMargin, getUsageSummary } from './usageService';

/* ------------------------------------------------------------------ */
/* v1.5.0 Advanced Business Intelligence                               */
/* ------------------------------------------------------------------ */

/**
 * Customer KPIs, trends, revenue forecasts, cost analysis, exception
 * trends, and management recommendations — all computed from the
 * tenant's own rows, never invented. Definitions:
 *
 * - Delayed load: delivery_date in the past, status not delivered /
 *   invoiced / paid / cancelled (the operations-intelligence
 *   definition, reused unchanged).
 * - Missing POD: a load in delivered / invoiced / paid with no `pod`
 *   document row for it.
 * - Revenue: customer invoices that transitioned to `paid` in the
 *   period (invoice_history), summed in cents. A paid invoice with
 *   no recorded transition is not counted — the report says the
 *   basis, it does not guess.
 * - Approval turnaround: mean hours from approval creation to
 *   decision, over decisions in the period; null until a decision
 *   exists.
 * - Forecast: a least-squares line fitted to weekly paid revenue
 *   over the last 8 weeks, projected 4 weeks forward. It is labelled
 *   a projection with its basis and confidence ('low' unless at
 *   least 8 weeks of data and R² ≥ 0.5); it is never a guarantee and
 *   confidence is never 'high'.
 * - Recommendations: rules over the measured figures. Each one
 *   carries the measured basis and `derived: true` — the system
 *   suggests, a human decides.
 */

export type BiKind =
  | 'customer_kpi'
  | 'trend'
  | 'revenue_forecast'
  | 'cost_analysis'
  | 'exception_trends'
  | 'recommendations';

export const BI_KINDS: BiKind[] = [
  'customer_kpi',
  'trend',
  'revenue_forecast',
  'cost_analysis',
  'exception_trends',
  'recommendations',
];

export interface BiSnapshotRow {
  id: string;
  organization_id: string;
  kind: BiKind;
  period_start: string;
  period_end: string;
  payload: Record<string, unknown>;
  generated_by: string | null;
  created_at: string;
  updated_at: string;
}

const SNAPSHOT_COLUMNS =
  'id, organization_id, kind, period_start, period_end, payload, generated_by, created_at, updated_at';

export interface CustomerKpi {
  organization_id: string;
  period_start: string;
  period_end: string;
  loads_total: number;
  loads_delivered: number;
  loads_delayed: number;
  missing_pod: number;
  missing_pod_rate: number | null;
  invoices_issued: number;
  invoices_issued_cents: number;
  invoices_paid: number;
  revenue_cents: number;
  approvals_pending: number;
  approvals_decided: number;
  approval_turnaround_hours_avg: number | null;
  exceptions_open: number;
  exceptions_high_severity_open: number;
  documents_processed: number;
}

export async function computeCustomerKpi(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<CustomerKpi> {
  const loads = await queryOne<{
    total: string;
    delivered: string;
    delayed: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE created_at >= $2::date AND created_at < ($3::date + INTERVAL '1 day')) AS total,
       COUNT(*) FILTER (WHERE status IN ('delivered', 'invoiced', 'paid')
         AND delivery_date >= $2::date AND delivery_date < ($3::date + INTERVAL '1 day')) AS delivered,
       COUNT(*) FILTER (WHERE delivery_date < CURRENT_DATE
         AND delivery_date >= $2::date AND delivery_date < ($3::date + INTERVAL '1 day')
         AND status NOT IN ('delivered', 'invoiced', 'paid', 'cancelled')) AS delayed
     FROM loads WHERE organization_id = $1 AND deleted_at IS NULL`,
    [organizationId, periodStart, periodEnd],
  );
  const pod = await queryOne<{ missing: string; delivered_total: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE NOT EXISTS (
         SELECT 1 FROM documents d
         WHERE d.organization_id = l.organization_id AND d.load_id = l.id AND d.type = 'pod'
       )) AS missing,
       COUNT(*) AS delivered_total
     FROM loads l
     WHERE l.organization_id = $1 AND l.status IN ('delivered', 'invoiced', 'paid')
       AND l.delivery_date >= $2::date AND l.delivery_date < ($3::date + INTERVAL '1 day')
       AND l.deleted_at IS NULL`,
    [organizationId, periodStart, periodEnd],
  );
  const invoices = await queryOne<{
    issued: string;
    issued_cents: string;
    paid: string;
    revenue: string;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE issue_date >= $2::date AND issue_date < ($3::date + INTERVAL '1 day')
         AND status NOT IN ('draft', 'void')) AS issued,
       COALESCE(SUM(total_cents) FILTER (WHERE issue_date >= $2::date AND issue_date < ($3::date + INTERVAL '1 day')
         AND status NOT IN ('draft', 'void')), 0) AS issued_cents,
       COUNT(*) FILTER (WHERE status = 'paid' AND EXISTS (
         SELECT 1 FROM invoice_history h
         WHERE h.invoice_id = invoices.id AND h.to_status = 'paid'
           AND h.created_at >= $2::date AND h.created_at < ($3::date + INTERVAL '1 day')
       )) AS paid,
       COALESCE(SUM(total_cents) FILTER (WHERE status = 'paid' AND EXISTS (
         SELECT 1 FROM invoice_history h
         WHERE h.invoice_id = invoices.id AND h.to_status = 'paid'
           AND h.created_at >= $2::date AND h.created_at < ($3::date + INTERVAL '1 day')
       )), 0) AS revenue
     FROM invoices WHERE organization_id = $1 AND deleted_at IS NULL`,
    [organizationId, periodStart, periodEnd],
  );
  const approvals = await queryOne<{
    pending: string;
    decided: string;
    turnaround_avg: string | null;
  }>(
    `SELECT
       COUNT(*) FILTER (WHERE status = 'pending') AS pending,
       COUNT(*) FILTER (WHERE status IN ('approved', 'edited', 'rejected')
         AND decided_at >= $2::date AND decided_at < ($3::date + INTERVAL '1 day')) AS decided,
       AVG(EXTRACT(EPOCH FROM (decided_at - created_at)) / 3600) FILTER
         (WHERE decided_at IS NOT NULL
          AND decided_at >= $2::date AND decided_at < ($3::date + INTERVAL '1 day')) AS turnaround_avg
     FROM approvals WHERE organization_id = $1`,
    [organizationId, periodStart, periodEnd],
  );
  const exceptions = await queryOne<{ open: string; high: string }>(
    `SELECT
       COUNT(*) FILTER (WHERE status IN ('open', 'in_review')) AS open,
       COUNT(*) FILTER (WHERE status IN ('open', 'in_review') AND severity = 'high') AS high
     FROM exceptions WHERE organization_id = $1`,
    [organizationId],
  );
  const docs = await queryOne<{ total: string }>(
    `SELECT COUNT(*) AS total FROM documents
     WHERE organization_id = $1 AND created_at >= $2::date AND created_at < ($3::date + INTERVAL '1 day')`,
    [organizationId, periodStart, periodEnd],
  );
  const deliveredTotal = Number(pod!.delivered_total);
  const missing = Number(pod!.missing);
  return {
    organization_id: organizationId,
    period_start: periodStart,
    period_end: periodEnd,
    loads_total: Number(loads!.total),
    loads_delivered: Number(loads!.delivered),
    loads_delayed: Number(loads!.delayed),
    missing_pod: missing,
    missing_pod_rate: deliveredTotal > 0 ? missing / deliveredTotal : null,
    invoices_issued: Number(invoices!.issued),
    invoices_issued_cents: Number(invoices!.issued_cents),
    invoices_paid: Number(invoices!.paid),
    revenue_cents: Number(invoices!.revenue),
    approvals_pending: Number(approvals!.pending),
    approvals_decided: Number(approvals!.decided),
    approval_turnaround_hours_avg:
      approvals!.turnaround_avg === null ? null : Number(approvals!.turnaround_avg),
    exceptions_open: Number(exceptions!.open),
    exceptions_high_severity_open: Number(exceptions!.high),
    documents_processed: Number(docs!.total),
  };
}

export interface WeeklyTrend {
  week_start: string;
  loads_created: number;
  invoices_issued: number;
  revenue_cents: number;
}

export async function computeTrends(
  organizationId: string,
  weeks: number,
): Promise<{ organization_id: string; weeks: number; trends: WeeklyTrend[] }> {
  const rows = await query<{
    week_start: string | Date;
    loads_created: string;
    invoices_issued: string;
    revenue_cents: string;
  }>(
    `WITH weeks AS (
       SELECT date_trunc('week', CURRENT_DATE) - (n || ' weeks')::interval AS week_start
       FROM generate_series(0, $2 - 1) AS n
     )
     SELECT w.week_start::date AS week_start,
       (SELECT COUNT(*) FROM loads l
        WHERE l.organization_id = $1 AND l.deleted_at IS NULL
          AND date_trunc('week', l.created_at) = w.week_start) AS loads_created,
       (SELECT COUNT(*) FROM invoices i
        WHERE i.organization_id = $1 AND i.deleted_at IS NULL
          AND i.issue_date IS NOT NULL
          AND date_trunc('week', i.issue_date::timestamptz) = w.week_start
          AND i.status NOT IN ('draft', 'void')) AS invoices_issued,
       (SELECT COALESCE(SUM(i.total_cents), 0) FROM invoices i
        WHERE i.organization_id = $1 AND i.deleted_at IS NULL AND i.status = 'paid'
          AND EXISTS (SELECT 1 FROM invoice_history h
            WHERE h.invoice_id = i.id AND h.to_status = 'paid'
              AND date_trunc('week', h.created_at) = w.week_start)) AS revenue_cents
     FROM weeks w ORDER BY w.week_start`,
    [organizationId, weeks],
  );
  return {
    organization_id: organizationId,
    weeks,
    trends: rows.map((r) => ({
      // pg returns DATE as a JS Date; normalize to 'YYYY-MM-DD'.
      week_start:
        r.week_start instanceof Date
          ? r.week_start.toISOString().slice(0, 10)
          : r.week_start.slice(0, 10),
      loads_created: Number(r.loads_created),
      invoices_issued: Number(r.invoices_issued),
      revenue_cents: Number(r.revenue_cents),
    })),
  };
}

export interface RevenueForecast {
  organization_id: string;
  basis: string;
  weeks_observed: number;
  weeks_with_revenue: number;
  slope_cents_per_week: number | null;
  r_squared: number | null;
  confidence: 'low' | 'medium';
  projected_next_4_weeks_cents: number[] | null;
  insufficient_data: string | null;
}

/** Least squares over the last 8 weeks of paid revenue. */
export async function computeRevenueForecast(
  organizationId: string,
): Promise<RevenueForecast> {
  const trend = await computeTrends(organizationId, 8);
  const points = trend.trends.map((t, i) => ({ x: i, y: t.revenue_cents }));
  const withRevenue = points.filter((p) => p.y > 0);
  const base = {
    organization_id: organizationId,
    basis: 'Least-squares fit over weekly paid-invoice revenue (invoice_history transitions to paid) for the last 8 weeks. A projection, not a guarantee.',
    weeks_observed: 8,
    weeks_with_revenue: withRevenue.length,
  };
  if (withRevenue.length < 3) {
    return {
      ...base,
      slope_cents_per_week: null,
      r_squared: null,
      confidence: 'low',
      projected_next_4_weeks_cents: null,
      insufficient_data:
        'Fewer than 3 weeks with paid revenue in the last 8 weeks — no forecast is computed.',
    };
  }
  const n = points.length;
  const meanX = points.reduce((s, p) => s + p.x, 0) / n;
  const meanY = points.reduce((s, p) => s + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  let sst = 0;
  for (const p of points) {
    sxy += (p.x - meanX) * (p.y - meanY);
    sxx += (p.x - meanX) ** 2;
    sst += (p.y - meanY) ** 2;
  }
  const slope = sxx === 0 ? 0 : sxy / sxx;
  const intercept = meanY - slope * meanX;
  let sse = 0;
  for (const p of points) {
    const predicted = intercept + slope * p.x;
    sse += (p.y - predicted) ** 2;
  }
  const rSquared = sst === 0 ? null : 1 - sse / sst;
  const projected = [8, 9, 10, 11].map((x) => Math.max(0, Math.round(intercept + slope * x)));
  return {
    ...base,
    slope_cents_per_week: Math.round(slope),
    r_squared: rSquared === null ? null : Math.round(rSquared * 10000) / 10000,
    confidence: withRevenue.length >= 8 && rSquared !== null && rSquared >= 0.5 ? 'medium' : 'low',
    projected_next_4_weeks_cents: projected,
    insufficient_data: null,
  };
}

export interface CostAnalysis {
  organization_id: string;
  period_start: string;
  period_end: string;
  revenue_cents: number;
  cost_cents: number | null;
  cost_known: boolean;
  unpriced_metrics: string[];
  margin_cents: number | null;
  margin_percent: number | null;
  cost_per_load_cents: number | null;
  metrics: Array<{ metric: string; quantity: number; unit_cost_cents: number | null; cost_cents: number | null }>;
}

export async function computeCostAnalysis(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<CostAnalysis> {
  const summary = await getUsageSummary(organizationId, periodStart, periodEnd);
  const margin = await computeMargin(organizationId, periodStart, periodEnd);
  const kpi = await computeCustomerKpi(organizationId, periodStart, periodEnd);
  const loads = kpi.loads_delivered;
  return {
    organization_id: organizationId,
    period_start: periodStart,
    period_end: periodEnd,
    revenue_cents: margin.revenue_cents,
    cost_cents: margin.cost_cents,
    cost_known: margin.margin_known,
    unpriced_metrics: margin.unpriced_metrics,
    margin_cents: margin.margin_cents,
    margin_percent: margin.margin_percent,
    cost_per_load_cents:
      margin.cost_cents !== null && loads > 0
        ? Math.round(margin.cost_cents / loads)
        : null,
    metrics: summary.metrics.map((m) => ({
      metric: m.metric,
      quantity: m.quantity,
      unit_cost_cents: m.unit_cost_cents,
      cost_cents: m.cost_cents,
    })),
  };
}

export interface ExceptionTrend {
  week_start: string;
  total: number;
  by_type: Array<{ type: string; count: number }>;
}

export async function computeExceptionTrends(
  organizationId: string,
  weeks: number,
): Promise<{
  organization_id: string;
  weeks: number;
  trends: ExceptionTrend[];
  open_by_severity: Array<{ severity: string; count: number }>;
}> {
  // pg returns DATE columns as JS Date objects; normalize to
  // 'YYYY-MM-DD' strings before using them as Map keys — two Date
  // objects for the same day are not equal as keys.
  const toDay = (v: string | Date): string =>
    v instanceof Date ? v.toISOString().slice(0, 10) : v.slice(0, 10);
  const rows = await query<{ week_start: string | Date; type: string; count: string }>(
    `SELECT date_trunc('week', created_at)::date AS week_start, type, COUNT(*) AS count
     FROM exceptions
     WHERE organization_id = $1 AND created_at >= date_trunc('week', CURRENT_DATE) - (($2 - 1) || ' weeks')::interval
     GROUP BY week_start, type ORDER BY week_start`,
    [organizationId, weeks],
  );
  const byWeek = new Map<string, Array<{ type: string; count: number }>>();
  for (const r of rows) {
    const day = toDay(r.week_start);
    if (!byWeek.has(day)) byWeek.set(day, []);
    byWeek.get(day)!.push({ type: r.type, count: Number(r.count) });
  }
  // Include empty weeks in the range so a quiet week reads as zero.
  const allWeeks = await query<{ week_start: string | Date }>(
    `SELECT (date_trunc('week', CURRENT_DATE) - (n || ' weeks')::interval)::date AS week_start
     FROM generate_series(0, $1 - 1) AS n ORDER BY week_start`,
    [weeks],
  );
  const trends: ExceptionTrend[] = allWeeks.map((w) => {
    const day = toDay(w.week_start);
    const entries = byWeek.get(day) ?? [];
    return {
      week_start: day,
      total: entries.reduce((s, e) => s + e.count, 0),
      by_type: entries,
    };
  });
  const open = await query<{ severity: string; count: string }>(
    `SELECT severity, COUNT(*) AS count FROM exceptions
     WHERE organization_id = $1 AND status IN ('open', 'in_review')
     GROUP BY severity ORDER BY severity`,
    [organizationId],
  );
  return {
    organization_id: organizationId,
    weeks,
    trends,
    open_by_severity: open.map((r) => ({ severity: r.severity, count: Number(r.count) })),
  };
}

export interface ManagementRecommendation {
  code: string;
  title: string;
  detail: string;
  basis: Record<string, unknown>;
  derived: true;
}

export async function computeRecommendations(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<{ organization_id: string; period_start: string; period_end: string; recommendations: ManagementRecommendation[] }> {
  const kpi = await computeCustomerKpi(organizationId, periodStart, periodEnd);
  const recommendations: ManagementRecommendation[] = [];
  if (kpi.loads_total === 0) {
    recommendations.push({
      code: 'no_activity',
      title: 'No loads in this period',
      detail: 'No loads were created in the period, so there is nothing to optimize. Check whether loads are being ingested.',
      basis: { loads_total: 0, period_start: periodStart, period_end: periodEnd },
      derived: true,
    });
    return { organization_id: organizationId, period_start: periodStart, period_end: periodEnd, recommendations };
  }
  if (kpi.missing_pod_rate !== null && kpi.missing_pod_rate > 0.1) {
    recommendations.push({
      code: 'chase_missing_pods',
      title: 'Chase missing proof-of-delivery documents',
      detail: `${kpi.missing_pod} of ${kpi.loads_delivered} delivered loads in the period have no POD. Invoices on those loads cannot be submitted until the POD arrives.`,
      basis: { missing_pod: kpi.missing_pod, loads_delivered: kpi.loads_delivered, missing_pod_rate: kpi.missing_pod_rate },
      derived: true,
    });
  }
  if (kpi.loads_delayed > 0) {
    recommendations.push({
      code: 'review_delayed_loads',
      title: 'Review delayed loads',
      detail: `${kpi.loads_delayed} load(s) in the period are past their delivery date without being delivered. Check tracking and broker communication for each one.`,
      basis: { loads_delayed: kpi.loads_delayed },
      derived: true,
    });
  }
  if (
    kpi.approvals_pending > 0 &&
    kpi.approval_turnaround_hours_avg !== null &&
    kpi.approval_turnaround_hours_avg > 24
  ) {
    recommendations.push({
      code: 'clear_approval_queue',
      title: 'Clear the approval queue',
      detail: `${kpi.approvals_pending} approval(s) are pending and the average turnaround is ${Math.round(kpi.approval_turnaround_hours_avg)} hours. Pending approvals block loads and invoices.`,
      basis: { approvals_pending: kpi.approvals_pending, approval_turnaround_hours_avg: kpi.approval_turnaround_hours_avg },
      derived: true,
    });
  }
  if (kpi.exceptions_high_severity_open > 0) {
    recommendations.push({
      code: 'review_high_severity_exceptions',
      title: 'Review high-severity exceptions',
      detail: `${kpi.exceptions_high_severity_open} high-severity exception(s) are open. They are the most likely to block invoicing or dispatch.`,
      basis: { exceptions_high_severity_open: kpi.exceptions_high_severity_open, exceptions_open: kpi.exceptions_open },
      derived: true,
    });
  }
  if (recommendations.length === 0) {
    recommendations.push({
      code: 'no_action_needed',
      title: 'No action flagged by the measured figures',
      detail: 'Nothing in this period crosses a threshold. This is not a clean bill of health — only that the measured figures raise no flag.',
      basis: {
        loads_total: kpi.loads_total,
        missing_pod_rate: kpi.missing_pod_rate,
        loads_delayed: kpi.loads_delayed,
        approvals_pending: kpi.approvals_pending,
        exceptions_high_severity_open: kpi.exceptions_high_severity_open,
      },
      derived: true,
    });
  }
  return { organization_id: organizationId, period_start: periodStart, period_end: periodEnd, recommendations };
}

/* Snapshots ------------------------------------------------------------- */

export async function generateSnapshot(
  organizationId: string,
  userId: string,
  kind: BiKind,
  periodStart: string,
  periodEnd: string,
): Promise<BiSnapshotRow> {
  let payload: Record<string, unknown>;
  if (kind === 'customer_kpi') {
    payload = await computeCustomerKpi(organizationId, periodStart, periodEnd) as unknown as Record<string, unknown>;
  } else if (kind === 'trend') {
    const weeks = Math.max(
      1,
      Math.ceil(
        (new Date(periodEnd).getTime() - new Date(periodStart).getTime()) / (7 * 24 * 3600 * 1000),
      ),
    );
    payload = await computeTrends(organizationId, Math.min(weeks, 52)) as unknown as Record<string, unknown>;
  } else if (kind === 'revenue_forecast') {
    payload = await computeRevenueForecast(organizationId) as unknown as Record<string, unknown>;
  } else if (kind === 'cost_analysis') {
    payload = await computeCostAnalysis(organizationId, periodStart, periodEnd) as unknown as Record<string, unknown>;
  } else if (kind === 'exception_trends') {
    const weeks = Math.max(
      1,
      Math.ceil(
        (new Date(periodEnd).getTime() - new Date(periodStart).getTime()) / (7 * 24 * 3600 * 1000),
      ),
    );
    payload = await computeExceptionTrends(organizationId, Math.min(weeks, 52)) as unknown as Record<string, unknown>;
  } else if (kind === 'recommendations') {
    payload = await computeRecommendations(organizationId, periodStart, periodEnd) as unknown as Record<string, unknown>;
  } else {
    throw validationError(`Unknown BI kind: ${kind}`);
  }
  return (await queryOne<BiSnapshotRow>(
    `INSERT INTO bi_snapshots (organization_id, kind, period_start, period_end, payload, generated_by)
     VALUES ($1, $2, $3::date, $4::date, $5::jsonb, $6)
     RETURNING ${SNAPSHOT_COLUMNS}`,
    [organizationId, kind, periodStart, periodEnd, JSON.stringify(payload), userId],
  )) as BiSnapshotRow;
}

export async function listSnapshots(
  organizationId: string,
  kind?: BiKind,
): Promise<BiSnapshotRow[]> {
  if (kind) {
    return query<BiSnapshotRow>(
      `SELECT ${SNAPSHOT_COLUMNS} FROM bi_snapshots
       WHERE organization_id = $1 AND kind = $2 ORDER BY created_at DESC LIMIT 100`,
      [organizationId, kind],
    );
  }
  return query<BiSnapshotRow>(
    `SELECT ${SNAPSHOT_COLUMNS} FROM bi_snapshots
     WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 100`,
    [organizationId],
  );
}

export async function getSnapshot(
  organizationId: string,
  snapshotId: string,
): Promise<BiSnapshotRow | null> {
  const row = await queryOne<BiSnapshotRow>(
    `SELECT ${SNAPSHOT_COLUMNS} FROM bi_snapshots WHERE id = $1 AND organization_id = $2`,
    [snapshotId, organizationId],
  );
  return row ?? null;
}
