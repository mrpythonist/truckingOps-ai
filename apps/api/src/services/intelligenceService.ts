/**
 * Operations Intelligence (v0.8.2).
 *
 * Every number here is computed from the tenant's own database rows with
 * SQL — never model-generated, never invented. A generated report is a
 * frozen snapshot of that computation for one kind and period.
 *
 * Definitions (documented, because a report is only as honest as its
 * definitions):
 * - Delayed load: a load whose delivery_date is in the past and whose
 *   status is not delivered / invoiced / paid / cancelled. A load with
 *   no delivery date is never delayed — there is no date to be late by.
 * - Missing POD: a load in delivered / invoiced / paid with no `pod`
 *   document row for it. Loads not yet delivered are excluded — the POD
 *   cannot exist before delivery.
 * - Truck utilization: trucks with at least one load assigned (truck_id)
 *   whose pickup or delivery falls inside the period, divided by the
 *   total trucks in the tenant. "Busy" means assigned to a load in the
 *   period; it says nothing about miles or hours.
 * - Revenue: delivered loads in the period (sum of total_rate_cents),
 *   invoices issued in the period (sum of total_cents), payments
 *   received in the period (sum of amount_cents).
 * - Outstanding invoices: the v0.8.0 AR aging computation, reused
 *   unchanged (`computeAging`).
 */
import { query, queryOne } from '../db';
import { audit } from './auditService.js';
import { computeAging, type AgingReport } from './paymentFollowupService.js';

export type ReportKind =
  | 'daily_summary'
  | 'revenue'
  | 'utilization'
  | 'delayed_loads'
  | 'missing_pod'
  | 'outstanding_invoices'
  | 'exceptions_summary';

export const REPORT_KINDS = [
  'daily_summary',
  'revenue',
  'utilization',
  'delayed_loads',
  'missing_pod',
  'outstanding_invoices',
  'exceptions_summary',
] as const;

export interface OperationsReportRow {
  id: string;
  organization_id: string;
  kind: ReportKind;
  period_start: string;
  period_end: string;
  payload: Record<string, unknown>;
  generated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface DelayedLoadRow {
  load_id: string;
  load_number: string | null;
  status: string;
  delivery_date: string | null;
  days_late: number;
  driver_id: string | null;
  truck_id: string | null;
}

export interface MissingPodRow {
  load_id: string;
  load_number: string | null;
  status: string;
  delivery_date: string | null;
  days_since_delivery: number | null;
}

export interface LoadCounts {
  total: number;
  by_status: Record<string, number>;
  delivered: number;
  in_transit: number;
}

export interface RevenueSection {
  delivered_loads: { count: number; total_rate_cents: number };
  invoices_issued: { count: number; total_cents: number };
  payments_received: { count: number; amount_cents: number };
}

export interface UtilizationSection {
  total_trucks: number;
  busy_trucks: number;
  utilization_percent: number;
}

export interface ExceptionsSummarySection {
  open_total: number;
  by_type: Record<string, number>;
  by_severity: Record<string, number>;
  rows: Array<{
    id: string;
    type: string;
    severity: string;
    title: string;
    load_id: string | null;
    invoice_id: string | null;
    created_at: string;
  }>;
}

export interface DailySummary {
  period_start: string;
  period_end: string;
  loads: LoadCounts;
  revenue: RevenueSection;
  utilization: UtilizationSection;
  delayed_loads: DelayedLoadRow[];
  missing_pod: MissingPodRow[];
  outstanding_invoices: AgingReport;
  exceptions: ExceptionsSummarySection;
  /** The computation is deterministic SQL over the tenant's own rows. */
  computed_from: 'database';
}

const REPORT_COLUMNS =
  'id, organization_id, kind, period_start::text, period_end::text, payload, generated_by, created_at, updated_at';

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function toDateString(value: Date | string | null): string | null {
  if (value instanceof Date) {
    // pg parses DATE columns as local-midnight Dates; toISOString() is UTC
    // and shifts the day back in timezones east of UTC. Format from local
    // parts so the calendar date round-trips in any timezone.
    const y = value.getFullYear();
    const m = String(value.getMonth() + 1).padStart(2, '0');
    const d = String(value.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  if (typeof value === 'string') return value.slice(0, 10);
  return null;
}

function daysBetween(fromDate: string, toDate: string): number {
  const from = new Date(`${fromDate}T00:00:00Z`).getTime();
  const to = new Date(`${toDate}T00:00:00Z`).getTime();
  return Math.floor((to - from) / 86_400_000);
}

function serializeReport(row: OperationsReportRow): OperationsReportRow {
  return {
    ...row,
    period_start: toDateString(row.period_start) ?? row.period_start,
    period_end: toDateString(row.period_end) ?? row.period_end,
  };
}

/** Loads created in the period, counted by status. */
export async function computeLoadCounts(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<LoadCounts> {
  const rows = await query<{ status: string; n: string }>(
    `SELECT status, COUNT(*)::text AS n FROM loads
     WHERE organization_id = $1
       AND created_at >= $2::date
       AND created_at < ($3::date + INTERVAL '1 day')
     GROUP BY status`,
    [organizationId, periodStart, periodEnd],
  );
  const byStatus: Record<string, number> = {};
  let total = 0;
  for (const row of rows) {
    byStatus[row.status] = Number(row.n);
    total += Number(row.n);
  }
  return {
    total,
    by_status: byStatus,
    delivered: byStatus.delivered ?? 0,
    in_transit: (byStatus.in_transit ?? 0) + (byStatus.picked_up ?? 0) + (byStatus.dispatched ?? 0),
  };
}

/** Revenue for the period: delivered loads, issued invoices, received payments. */
export async function computeRevenue(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<RevenueSection> {
  const loads = await queryOne<{ n: string; total: string }>(
    `SELECT COUNT(*)::text AS n, COALESCE(SUM(total_rate_cents), 0)::text AS total
     FROM loads
     WHERE organization_id = $1 AND status IN ('delivered', 'invoiced', 'paid')
       AND delivery_date >= $2::date
       AND delivery_date < ($3::date + INTERVAL '1 day')`,
    [organizationId, periodStart, periodEnd],
  );
  const invoices = await queryOne<{ n: string; total: string }>(
    `SELECT COUNT(*)::text AS n, COALESCE(SUM(total_cents), 0)::text AS total
     FROM invoices
     WHERE organization_id = $1 AND status <> 'void'
       AND issue_date >= $2::date AND issue_date <= $3::date`,
    [organizationId, periodStart, periodEnd],
  );
  const payments = await queryOne<{ n: string; total: string }>(
    `SELECT COUNT(*)::text AS n, COALESCE(SUM(amount_cents), 0)::text AS total
     FROM payments
     WHERE organization_id = $1 AND status = 'received'
       AND payment_date >= $2::date AND payment_date <= $3::date`,
    [organizationId, periodStart, periodEnd],
  );
  return {
    delivered_loads: { count: Number(loads?.n ?? 0), total_rate_cents: Number(loads?.total ?? 0) },
    invoices_issued: { count: Number(invoices?.n ?? 0), total_cents: Number(invoices?.total ?? 0) },
    payments_received: {
      count: Number(payments?.n ?? 0),
      amount_cents: Number(payments?.total ?? 0),
    },
  };
}

/** Truck utilization: trucks assigned to a load overlapping the period. */
export async function computeUtilization(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<UtilizationSection> {
  const total = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM trucks WHERE organization_id = $1`,
    [organizationId],
  );
  const busy = await queryOne<{ n: string }>(
    `SELECT COUNT(DISTINCT truck_id)::text AS n FROM loads
     WHERE organization_id = $1 AND truck_id IS NOT NULL
       AND status <> 'cancelled'
       AND pickup_date IS NOT NULL
       AND pickup_date < ($2::date + INTERVAL '1 day')
       AND (delivery_date IS NULL OR delivery_date >= $3::date)`,
    [organizationId, periodEnd, periodStart],
  );
  const totalTrucks = Number(total?.n ?? 0);
  const busyTrucks = Number(busy?.n ?? 0);
  return {
    total_trucks: totalTrucks,
    busy_trucks: busyTrucks,
    utilization_percent:
      totalTrucks === 0 ? 0 : Math.round((busyTrucks / totalTrucks) * 10000) / 100,
  };
}

/** Loads past their delivery date that are not yet delivered. */
export async function computeDelayedLoads(
  organizationId: string,
  asOfDate: string = todayUtc(),
): Promise<DelayedLoadRow[]> {
  const rows = await query<{
    load_id: string;
    load_number: string | null;
    status: string;
    delivery_date: Date | string | null;
    driver_id: string | null;
    truck_id: string | null;
  }>(
    `SELECT id AS load_id, load_number, status, delivery_date, driver_id, truck_id
     FROM loads
     WHERE organization_id = $1
       AND delivery_date IS NOT NULL
       AND delivery_date < $2::date
       AND status NOT IN ('delivered', 'invoiced', 'paid', 'cancelled')
     ORDER BY delivery_date ASC`,
    [organizationId, asOfDate],
  );
  return rows.map((row) => {
    const delivery = toDateString(row.delivery_date);
    return {
      load_id: row.load_id,
      load_number: row.load_number,
      status: row.status,
      delivery_date: delivery,
      days_late: delivery ? daysBetween(delivery, asOfDate) : 0,
      driver_id: row.driver_id,
      truck_id: row.truck_id,
    };
  });
}

/** Delivered loads with no POD document. */
export async function computeMissingPod(
  organizationId: string,
  asOfDate: string = todayUtc(),
): Promise<MissingPodRow[]> {
  const rows = await query<{
    load_id: string;
    load_number: string | null;
    status: string;
    delivery_date: Date | string | null;
  }>(
    `SELECT l.id AS load_id, l.load_number, l.status, l.delivery_date
     FROM loads l
     WHERE l.organization_id = $1
       AND l.status IN ('delivered', 'invoiced', 'paid')
       AND l.delivery_date IS NOT NULL
       AND l.delivery_date < ($2::date + INTERVAL '1 day')
       AND NOT EXISTS (
         SELECT 1 FROM documents d
         WHERE d.organization_id = l.organization_id
           AND d.load_id = l.id AND d.type = 'pod'
       )
     ORDER BY l.delivery_date ASC`,
    [organizationId, asOfDate],
  );
  return rows.map((row) => {
    const delivery = toDateString(row.delivery_date);
    return {
      load_id: row.load_id,
      load_number: row.load_number,
      status: row.status,
      delivery_date: delivery,
      days_since_delivery: delivery ? daysBetween(delivery, asOfDate) : null,
    };
  });
}

/** Open exceptions, counted by type and severity, newest first. */
export async function computeExceptionsSummary(
  organizationId: string,
): Promise<ExceptionsSummarySection> {
  const rows = await query<{
    id: string;
    type: string;
    severity: string;
    title: string;
    load_id: string | null;
    invoice_id: string | null;
    created_at: string;
  }>(
    `SELECT id, type, severity, title, load_id, invoice_id, created_at
     FROM exceptions
     WHERE organization_id = $1 AND status = 'open'
     ORDER BY created_at DESC`,
    [organizationId],
  );
  const byType: Record<string, number> = {};
  const bySeverity: Record<string, number> = {};
  for (const row of rows) {
    byType[row.type] = (byType[row.type] ?? 0) + 1;
    bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + 1;
  }
  return { open_total: rows.length, by_type: byType, by_severity: bySeverity, rows };
}

/** The full daily summary, computed live from the database. */
export async function computeDailySummary(
  organizationId: string,
  periodStart: string,
  periodEnd: string,
): Promise<DailySummary> {
  const [loads, revenue, utilization, delayed, missingPod, aging, exceptions] = await Promise.all([
    computeLoadCounts(organizationId, periodStart, periodEnd),
    computeRevenue(organizationId, periodStart, periodEnd),
    computeUtilization(organizationId, periodStart, periodEnd),
    computeDelayedLoads(organizationId, periodEnd),
    computeMissingPod(organizationId, periodEnd),
    computeAging(organizationId, periodEnd),
    computeExceptionsSummary(organizationId),
  ]);
  return {
    period_start: periodStart,
    period_end: periodEnd,
    loads,
    revenue,
    utilization,
    delayed_loads: delayed,
    missing_pod: missingPod,
    outstanding_invoices: aging,
    exceptions,
    computed_from: 'database',
  };
}

/** Compute one report kind for a period (used by generate + live endpoints). */
export async function computeReport(
  organizationId: string,
  kind: ReportKind,
  periodStart: string,
  periodEnd: string,
): Promise<Record<string, unknown>> {
  switch (kind) {
    case 'daily_summary':
      return (await computeDailySummary(
        organizationId,
        periodStart,
        periodEnd,
      )) as unknown as Record<string, unknown>;
    case 'revenue':
      return (await computeRevenue(organizationId, periodStart, periodEnd)) as unknown as Record<
        string,
        unknown
      >;
    case 'utilization':
      return (await computeUtilization(
        organizationId,
        periodStart,
        periodEnd,
      )) as unknown as Record<string, unknown>;
    case 'delayed_loads':
      return { rows: await computeDelayedLoads(organizationId, periodEnd) };
    case 'missing_pod':
      return { rows: await computeMissingPod(organizationId, periodEnd) };
    case 'outstanding_invoices':
      return (await computeAging(organizationId, periodEnd)) as unknown as Record<string, unknown>;
    case 'exceptions_summary':
      return (await computeExceptionsSummary(organizationId)) as unknown as Record<string, unknown>;
  }
}

/**
 * Generate and store a report snapshot. Regenerating the same kind +
 * period replaces the previous snapshot (one stored row per period).
 */
export async function generateReport(
  organizationId: string,
  userId: string,
  kind: ReportKind,
  periodStart: string,
  periodEnd: string,
): Promise<OperationsReportRow> {
  if (periodEnd < periodStart) {
    throw new Error('period_end must be on or after period_start');
  }
  const payload = await computeReport(organizationId, kind, periodStart, periodEnd);
  const created = await queryOne<OperationsReportRow>(
    `INSERT INTO operations_reports
       (organization_id, kind, period_start, period_end, payload, generated_by)
     VALUES ($1, $2, $3::date, $4::date, $5::jsonb, $6)
     ON CONFLICT (organization_id, kind, period_start, period_end)
     DO UPDATE SET payload = EXCLUDED.payload, generated_by = EXCLUDED.generated_by,
       updated_at = now()
     RETURNING ${REPORT_COLUMNS}`,
    [organizationId, kind, periodStart, periodEnd, JSON.stringify(payload), userId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'operations_report.generate',
    subject_type: 'operations_report',
    subject_id: created!.id,
    details: { kind, period_start: periodStart, period_end: periodEnd },
  });
  return serializeReport(created!);
}

export async function listReports(
  organizationId: string,
  kind?: string,
): Promise<OperationsReportRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (kind) {
    conditions.push('kind = $2');
    params.push(kind);
  }
  const rows = await query<OperationsReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM operations_reports
     WHERE ${conditions.join(' AND ')} ORDER BY period_end DESC, created_at DESC`,
    params,
  );
  return rows.map(serializeReport);
}

export async function getReport(
  organizationId: string,
  reportId: string,
): Promise<OperationsReportRow | null> {
  const row = await queryOne<OperationsReportRow>(
    `SELECT ${REPORT_COLUMNS} FROM operations_reports WHERE id = $1 AND organization_id = $2`,
    [reportId, organizationId],
  );
  return row ? serializeReport(row) : null;
}
