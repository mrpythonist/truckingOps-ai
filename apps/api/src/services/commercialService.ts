import { query, queryOne } from '../db';
import { notFound, validationError } from '../errors';
import { computeMargin, getUsageSummary } from './usageService';

/* ------------------------------------------------------------------ */
/* v1.0.0 Commercial Launch — launch-readiness gate                    */
/* ------------------------------------------------------------------ */

export const LAUNCH_CONDITION_KEYS = [
  'production_host',
  'production_secrets',
  'domain_tls',
  'storage_scanner',
  'alerting',
  'ci_workflows',
  'pilot_customer',
  'lawyer_review',
  'gmail_casa_qbo',
] as const;

export type LaunchConditionStatus = 'open' | 'met' | 'waived' | 'blocked';

export interface LaunchConditionRow {
  id: string;
  key: string;
  title: string;
  description: string;
  status: LaunchConditionStatus;
  evidence: string | null;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  created_at: string;
  updated_at: string;
}

const LAUNCH_COLUMNS =
  'id, key, title, description, status, evidence, decided_by, decided_at, decision_note, created_at, updated_at';

/** The launch verdict is GO only when every condition is met or waived. */
export async function getLaunchReadiness(): Promise<{
  verdict: 'GO' | 'NO-GO';
  conditions: LaunchConditionRow[];
  counts: { met: number; waived: number; open: number; blocked: number; total: number };
}> {
  const conditions = await query<LaunchConditionRow>(
    `SELECT ${LAUNCH_COLUMNS} FROM launch_conditions ORDER BY created_at`,
  );
  const counts = { met: 0, waived: 0, open: 0, blocked: 0, total: conditions.length };
  for (const c of conditions) counts[c.status] += 1;
  const verdict =
    conditions.length === LAUNCH_CONDITION_KEYS.length &&
    counts.open === 0 &&
    counts.blocked === 0
      ? 'GO'
      : 'NO-GO';
  return { verdict, conditions, counts };
}

export async function recordLaunchDecision(
  key: string,
  status: LaunchConditionStatus,
  note: string | null,
  evidence: string | null,
  userId: string,
): Promise<LaunchConditionRow> {
  if (!LAUNCH_CONDITION_KEYS.includes(key as (typeof LAUNCH_CONDITION_KEYS)[number])) {
    throw notFound(`Unknown launch condition: ${key}`);
  }
  if (!['open', 'met', 'waived', 'blocked'].includes(status)) {
    throw validationError('status must be open, met, waived, or blocked');
  }
  // A waiver without a reason is not a decision: it would hide an open
  // condition behind a label. The reason is audited with the decision.
  if (status === 'waived' && !note?.trim()) {
    throw validationError('A waived condition needs a decision note explaining why');
  }
  const row = await queryOne<LaunchConditionRow>(
    `UPDATE launch_conditions
     SET status = $2, decision_note = $3, evidence = $4, decided_by = $5,
         decided_at = now(), updated_at = now()
     WHERE key = $1
     RETURNING ${LAUNCH_COLUMNS}`,
    [key, status, note?.trim() || null, evidence?.trim() || null, userId],
  );
  if (!row) throw notFound(`Unknown launch condition: ${key}`);
  return row;
}

/* ------------------------------------------------------------------ */
/* v1.0.1 First Paid Pilot — prospects and pipeline                    */
/* ------------------------------------------------------------------ */

export const PROSPECT_STAGES = [
  'identified',
  'contacted',
  'demoed',
  'pilot_offered',
  'pilot_signed',
  'onboarded',
  'declined',
  'lost',
] as const;

/** Funnel order for conversion math; declined/lost are terminal exits. */
const FUNNEL = ['identified', 'contacted', 'demoed', 'pilot_offered', 'pilot_signed', 'onboarded'];

export type ProspectStage = (typeof PROSPECT_STAGES)[number];

export interface ProspectRow {
  id: string;
  company_name: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_role: string | null;
  fleet_size: number | null;
  fleet_size_source: string;
  stage: ProspectStage;
  stage_changed_at: string;
  source: string | null;
  notes: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProspectInteractionRow {
  id: string;
  prospect_id: string;
  kind: string;
  summary: string;
  outcome: string | null;
  recorded_by: string | null;
  recorded_at: string;
  created_at: string;
}

const PROSPECT_COLUMNS =
  'id, company_name, contact_name, contact_email, contact_role, fleet_size, fleet_size_source, stage, stage_changed_at, source, notes, created_by, created_at, updated_at';

export async function createProspect(
  input: {
    company_name: string;
    contact_name?: string | null;
    contact_email?: string | null;
    contact_role?: string | null;
    fleet_size?: number | null;
    fleet_size_source?: string;
    source?: string | null;
    notes?: string | null;
  },
  userId: string,
): Promise<ProspectRow> {
  if (input.contact_role && !['owner', 'operations_manager', 'dispatcher', 'other'].includes(input.contact_role)) {
    throw validationError('contact_role must be owner, operations_manager, dispatcher, or other');
  }
  if (input.fleet_size !== undefined && input.fleet_size !== null && input.fleet_size <= 0) {
    throw validationError('fleet_size must be positive when given');
  }
  return (await queryOne<ProspectRow>(
    `INSERT INTO prospects
       (company_name, contact_name, contact_email, contact_role, fleet_size, fleet_size_source, source, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING ${PROSPECT_COLUMNS}`,
    [
      input.company_name,
      input.contact_name ?? null,
      input.contact_email ?? null,
      input.contact_role ?? null,
      input.fleet_size ?? null,
      input.fleet_size_source ?? 'unknown',
      input.source ?? null,
      input.notes ?? null,
      userId,
    ],
  ))!;
}

export async function listProspects(
  stage: string | null,
  page: number,
  perPage: number,
): Promise<{ rows: ProspectRow[]; total: number }> {
  const where = stage ? 'WHERE stage = $1' : '';
  const params: unknown[] = stage ? [stage] : [];
  const rows = await query<ProspectRow>(
    `SELECT ${PROSPECT_COLUMNS} FROM prospects ${where}
     ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, (page - 1) * perPage],
  );
  const total = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM prospects ${where}`,
    params,
  );
  return { rows, total: Number(total?.n ?? 0) };
}

export async function getProspect(id: string): Promise<ProspectRow | null> {
  return queryOne<ProspectRow>(
    `SELECT ${PROSPECT_COLUMNS} FROM prospects WHERE id = $1`,
    [id],
  );
}

export async function setProspectStage(
  id: string,
  stage: ProspectStage,
): Promise<ProspectRow | null> {
  if (!PROSPECT_STAGES.includes(stage)) {
    throw validationError(`stage must be one of ${PROSPECT_STAGES.join(', ')}`);
  }
  return queryOne<ProspectRow>(
    `UPDATE prospects SET stage = $2, stage_changed_at = now(), updated_at = now()
     WHERE id = $1 RETURNING ${PROSPECT_COLUMNS}`,
    [id, stage],
  );
}

export async function addProspectInteraction(
  prospectId: string,
  kind: string,
  summary: string,
  outcome: string | null,
  userId: string,
): Promise<ProspectInteractionRow> {
  if (!['email', 'call', 'demo', 'meeting', 'note'].includes(kind)) {
    throw validationError('kind must be email, call, demo, meeting, or note');
  }
  const prospect = await getProspect(prospectId);
  if (!prospect) throw notFound(`Unknown prospect: ${prospectId}`);
  return (await queryOne<ProspectInteractionRow>(
    `INSERT INTO prospect_interactions (prospect_id, kind, summary, outcome, recorded_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, prospect_id, kind, summary, outcome, recorded_by, recorded_at, created_at`,
    [prospectId, kind, summary, outcome, userId],
  ))!;
}

export async function listProspectInteractions(prospectId: string): Promise<ProspectInteractionRow[]> {
  const prospect = await getProspect(prospectId);
  if (!prospect) throw notFound(`Unknown prospect: ${prospectId}`);
  return query<ProspectInteractionRow>(
    `SELECT id, prospect_id, kind, summary, outcome, recorded_by, recorded_at, created_at
     FROM prospect_interactions WHERE prospect_id = $1 ORDER BY recorded_at DESC`,
    [prospectId],
  );
}

export interface PipelineConversion {
  from: string;
  to: string;
  numerator: number;
  denominator: number;
  /** Null when the denominator is zero: no prospects reached the stage yet. */
  rate_pct: number | null;
  measured: boolean;
}

/**
 * Pipeline summary. Conversion rates are snapshot rates over current
 * stages: rate(A to B) = prospects currently in B or later /
 * prospects currently in A or later. Prospects that exited
 * (declined/lost) are excluded from both sides and counted
 * separately, because the table keeps current stage only — a
 * declined prospect's earlier stages are not recoverable from it.
 * With zero prospects every rate is null, not 0%.
 */
export async function getPipelineSummary(): Promise<{
  stages: Record<string, number>;
  total: number;
  exited: { declined: number; lost: number };
  conversions: PipelineConversion[];
  definition: string;
}> {
  const counts = await query<{ stage: string; n: string }>(
    `SELECT stage, COUNT(*)::text AS n FROM prospects GROUP BY stage`,
  );
  const byStage = new Map(counts.map((c) => [c.stage, Number(c.n)]));
  const stages: Record<string, number> = {};
  for (const s of PROSPECT_STAGES) stages[s] = byStage.get(s) ?? 0;
  const total = [...byStage.values()].reduce((a, b) => a + b, 0);
  const reached = (stage: string): number => {
    const idx = FUNNEL.indexOf(stage);
    return FUNNEL.slice(idx).reduce((sum, s) => sum + (byStage.get(s) ?? 0), 0);
  };
  const conversions: PipelineConversion[] = [];
  for (let i = 0; i < FUNNEL.length - 1; i += 1) {
    const from = FUNNEL[i];
    const to = FUNNEL[i + 1];
    const denominator = reached(from);
    const numerator = reached(to);
    conversions.push({
      from,
      to,
      numerator,
      denominator,
      rate_pct: denominator > 0 ? Math.round((numerator / denominator) * 10000) / 100 : null,
      measured: denominator > 0,
    });
  }
  return {
    stages,
    total,
    exited: { declined: stages.declined, lost: stages.lost },
    conversions,
    definition:
      'Snapshot rates over current stages: rate(A to B) = prospects currently in B or later / prospects currently in A or later. Exited prospects (declined/lost) are excluded; rates are null until prospects reach the from-stage.',
  };
}

/* ------------------------------------------------------------------ */
/* v1.0.1 / v1.0.2 — pilot measurements and customer health            */
/* ------------------------------------------------------------------ */

export const PILOT_METRIC_KEYS = [
  'loads_per_month',
  'invoice_cycle_days',
  'dso_days',
  'invoice_rejection_rate_pct',
  'supervision_minutes_per_load',
  'loads_invoiced_same_day_pct',
  'time_saved_minutes_per_load',
  'processing_accuracy_pct',
] as const;

export interface PilotMeasurementRow {
  id: string;
  organization_id: string;
  metric_key: string;
  value: string;
  unit: string;
  kind: 'baseline' | 'actual';
  source: 'customer_statement' | 'measured';
  recorded_by: string | null;
  recorded_at: string;
  created_at: string;
}

export async function recordPilotMeasurement(
  input: {
    organization_id: string;
    metric_key: string;
    value: number;
    unit: string;
    kind: 'baseline' | 'actual';
    source: 'customer_statement' | 'measured';
  },
  userId: string,
): Promise<PilotMeasurementRow> {
  if (!PILOT_METRIC_KEYS.includes(input.metric_key as (typeof PILOT_METRIC_KEYS)[number])) {
    throw validationError(`metric_key must be one of ${PILOT_METRIC_KEYS.join(', ')}`);
  }
  const org = await queryOne<{ id: string }>(
    `SELECT id FROM organizations WHERE id = $1`,
    [input.organization_id],
  );
  if (!org) throw notFound(`Unknown organization: ${input.organization_id}`);
  return (await queryOne<PilotMeasurementRow>(
    `INSERT INTO pilot_measurements (organization_id, metric_key, value, unit, kind, source, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING id, organization_id, metric_key, value, unit, kind, source, recorded_by, recorded_at, created_at`,
    [input.organization_id, input.metric_key, input.value, input.unit, input.kind, input.source, userId],
  ))!;
}

export async function listPilotMeasurements(filters: {
  organization_id?: string;
  metric_key?: string;
  kind?: string;
}): Promise<PilotMeasurementRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filters.organization_id) {
    params.push(filters.organization_id);
    where.push(`organization_id = $${params.length}`);
  }
  if (filters.metric_key) {
    params.push(filters.metric_key);
    where.push(`metric_key = $${params.length}`);
  }
  if (filters.kind) {
    params.push(filters.kind);
    where.push(`kind = $${params.length}`);
  }
  return query<PilotMeasurementRow>(
    `SELECT id, organization_id, metric_key, value, unit, kind, source, recorded_by, recorded_at, created_at
     FROM pilot_measurements ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
     ORDER BY recorded_at DESC`,
    params,
  );
}

export interface CustomerHealth {
  organization_id: string;
  agent_executions: { total: number; by_status: Record<string, number> };
  workflow_success_rate_pct: number | null;
  workflow_success_measured: boolean;
  workflows: { total: number; by_status: Record<string, number> };
  pending_approvals: number;
  onboarding: { status: string | null; steps_complete: number; steps_total: number } | null;
  open_support_issues: number;
  new_feedback: number;
  time_saved_minutes_per_load: number | null;
  time_saved_measured: boolean;
  processing_accuracy_pct: number | null;
  processing_accuracy_measured: boolean;
}

export async function getCustomerHealth(organizationId: string): Promise<CustomerHealth> {
  const org = await queryOne<{ id: string }>(
    `SELECT id FROM organizations WHERE id = $1`,
    [organizationId],
  );
  if (!org) throw notFound(`Unknown organization: ${organizationId}`);

  const agentRows = await query<{ status: string; n: string }>(
    `SELECT status, COUNT(*)::text AS n FROM agent_executions WHERE organization_id = $1 GROUP BY status`,
    [organizationId],
  );
  const agentByStatus: Record<string, number> = {};
  let agentTotal = 0;
  for (const r of agentRows) {
    agentByStatus[r.status] = Number(r.n);
    agentTotal += Number(r.n);
  }

  const workflowRows = await query<{ status: string; n: string }>(
    `SELECT status, COUNT(*)::text AS n FROM workflow_executions WHERE organization_id = $1 GROUP BY status`,
    [organizationId],
  );
  const workflowByStatus: Record<string, number> = {};
  let workflowTotal = 0;
  for (const r of workflowRows) {
    workflowByStatus[r.status] = Number(r.n);
    workflowTotal += Number(r.n);
  }
  const terminal =
    (workflowByStatus.completed ?? 0) +
    (workflowByStatus.failed ?? 0) +
    (workflowByStatus.cancelled ?? 0) +
    (workflowByStatus.exception ?? 0);
  const workflowSuccessRate =
    terminal > 0
      ? Math.round(((workflowByStatus.completed ?? 0) / terminal) * 10000) / 100
      : null;

  const pending = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM approvals WHERE organization_id = $1 AND status = 'pending'`,
    [organizationId],
  );
  const checklist = await queryOne<{
    id: string;
    status: string;
  }>(`SELECT id, status FROM onboarding_checklists WHERE organization_id = $1`, [organizationId]);
  let onboarding: CustomerHealth['onboarding'] = null;
  if (checklist) {
    const steps = await queryOne<{ complete: string; total: string }>(
      `SELECT COUNT(*) FILTER (WHERE status = 'complete')::text AS complete,
              COUNT(*)::text AS total
       FROM onboarding_checklist_items WHERE checklist_id = $1`,
      [checklist.id],
    );
    onboarding = {
      status: checklist.status,
      steps_complete: Number(steps?.complete ?? 0),
      steps_total: Number(steps?.total ?? 0),
    };
  }
  const openTickets = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM support_tickets
     WHERE organization_id = $1 AND status IN ('open', 'in_progress', 'waiting_customer')`,
    [organizationId],
  );
  const newFeedback = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM customer_feedback WHERE organization_id = $1 AND status = 'new'`,
    [organizationId],
  );

  // Time saved is computed from recorded supervision figures, never
  // estimated: baseline minutes per load minus actual minutes per load.
  // A directly recorded time_saved figure (source 'measured') wins.
  const measurements = await listPilotMeasurements({ organization_id: organizationId });
  const latest = (key: string, kind: 'baseline' | 'actual'): number | null => {
    const rows = measurements.filter((m) => m.metric_key === key && m.kind === kind);
    return rows.length ? Number(rows[0].value) : null;
  };
  const recordedTimeSaved = latest('time_saved_minutes_per_load', 'actual');
  const supervisionBaseline = latest('supervision_minutes_per_load', 'baseline');
  const supervisionActual = latest('supervision_minutes_per_load', 'actual');
  const timeSaved =
    recordedTimeSaved ??
    (supervisionBaseline !== null && supervisionActual !== null
      ? Math.round((supervisionBaseline - supervisionActual) * 100) / 100
      : null);
  const accuracy = latest('processing_accuracy_pct', 'actual');

  return {
    organization_id: organizationId,
    agent_executions: { total: agentTotal, by_status: agentByStatus },
    workflow_success_rate_pct: workflowSuccessRate,
    workflow_success_measured: terminal > 0,
    workflows: { total: workflowTotal, by_status: workflowByStatus },
    pending_approvals: Number(pending?.n ?? 0),
    onboarding,
    open_support_issues: Number(openTickets?.n ?? 0),
    new_feedback: Number(newFeedback?.n ?? 0),
    time_saved_minutes_per_load: timeSaved,
    time_saved_measured: timeSaved !== null,
    processing_accuracy_pct: accuracy,
    processing_accuracy_measured: accuracy !== null,
  };
}

/* ------------------------------------------------------------------ */
/* v1.0.3 Revenue Validation — unit economics and pricing decisions    */
/* ------------------------------------------------------------------ */

export interface UnitEconomics {
  period_start: string;
  period_end: string;
  paying_customers: number;
  mrr_cents: number;
  revenue_cents: number;
  paid_invoices: number;
  cost_cents: number | null;
  cost_known: boolean;
  unpriced_metrics: string[];
  gross_margin_cents: number | null;
  margin_known: boolean;
  cost_per_load_cents: number | null;
  per_organization: Array<{
    organization_id: string;
    plan: string | null;
    revenue_cents: number;
    cost_cents: number | null;
    margin_cents: number | null;
    margin_known: boolean;
    paid_invoices: number;
  }>;
  insufficient_data: string[];
}

export async function getUnitEconomics(
  periodStart: string,
  periodEnd: string,
): Promise<UnitEconomics> {
  const subs = await query<{
    organization_id: string;
    plan: string;
    monthly_price_cents: number | null;
  }>(
    `SELECT organization_id, plan, monthly_price_cents FROM subscriptions WHERE status = 'active'`,
  );
  const payingCustomers = subs.length;
  const mrrCents = subs.reduce((sum, s) => sum + (s.monthly_price_cents ?? 0), 0);

  const orgIds = [...new Set(subs.map((s) => s.organization_id))];
  const revenue = await queryOne<{ total: string; count: string }>(
    `SELECT COALESCE(SUM(total_cents), 0)::text AS total, COUNT(*)::text AS count
     FROM billing_invoices
     WHERE status = 'paid' AND paid_at >= $1::date AND paid_at < ($2::date + INTERVAL '1 day')`,
    [periodStart, periodEnd],
  );
  const revenueCents = Number(revenue?.total ?? 0);
  const paidInvoices = Number(revenue?.count ?? 0);

  // Per-organisation margins reuse the existing computation, which
  // already refuses to invent costs: margin is null while any used
  // metric has a NULL rate.
  const perOrganization: UnitEconomics['per_organization'] = [];
  const unpriced = new Set<string>();
  let totalCost: number | null = 0;
  let costKnown = true;
  for (const orgId of orgIds) {
    const margin = await computeMargin(orgId, periodStart, periodEnd);
    for (const m of margin.unpriced_metrics) unpriced.add(m);
    if (!margin.margin_known || margin.cost_cents === null) {
      costKnown = false;
      totalCost = null;
    } else if (totalCost !== null) {
      totalCost += margin.cost_cents;
    }
    const plan = subs.find((s) => s.organization_id === orgId)?.plan ?? null;
    perOrganization.push({
      organization_id: orgId,
      plan,
      revenue_cents: margin.revenue_cents,
      cost_cents: margin.cost_cents,
      margin_cents: margin.margin_cents,
      margin_known: margin.margin_known,
      paid_invoices: margin.paid_invoices,
    });
  }
  // Cost is also unknown when there are paid invoices but no usage
  // cost could be computed for any organisation with usage. The
  // per-organisation loop above already captures that: computeMargin
  // reports cost_known false when a used metric is unpriced.
  const insufficient: string[] = [];
  if (payingCustomers === 0) insufficient.push('no_paying_customers');
  if (paidInvoices === 0) insufficient.push('no_paid_invoices');
  if (!costKnown) insufficient.push('unmeasured_cost_rates');

  const loads = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM loads
     WHERE created_at >= $1::date AND created_at < ($2::date + INTERVAL '1 day')`,
    [periodStart, periodEnd],
  );
  const loadCount = Number(loads?.n ?? 0);
  const costPerLoad =
    costKnown && totalCost !== null && loadCount > 0
      ? Math.round((totalCost / loadCount) * 100) / 100
      : null;
  if (loadCount === 0) insufficient.push('no_loads_in_period');

  return {
    period_start: periodStart,
    period_end: periodEnd,
    paying_customers: payingCustomers,
    mrr_cents: mrrCents,
    revenue_cents: revenueCents,
    paid_invoices: paidInvoices,
    cost_cents: totalCost,
    cost_known: costKnown,
    unpriced_metrics: [...unpriced],
    gross_margin_cents:
      costKnown && totalCost !== null ? revenueCents - totalCost : null,
    margin_known: costKnown,
    cost_per_load_cents: costPerLoad,
    per_organization: perOrganization,
    insufficient_data: insufficient,
  };
}

export interface PricingDecisionRow {
  id: string;
  plan_key: string;
  old_monthly_price_cents: number | null;
  new_monthly_price_cents: number | null;
  evidence: string;
  decided_by: string | null;
  decided_at: string;
  created_at: string;
}

export async function recordPricingDecision(
  input: {
    plan_key: string;
    old_monthly_price_cents?: number | null;
    new_monthly_price_cents?: number | null;
    evidence: string;
  },
  userId: string,
): Promise<PricingDecisionRow> {
  if (!input.evidence?.trim()) {
    throw validationError('A pricing decision needs evidence describing what the pilot measured');
  }
  const plan = await queryOne<{ key: string }>(
    `SELECT key FROM pricing_plans WHERE key = $1`,
    [input.plan_key],
  );
  if (!plan) throw notFound(`Unknown pricing plan: ${input.plan_key}`);
  return (await queryOne<PricingDecisionRow>(
    `INSERT INTO pricing_decisions (plan_key, old_monthly_price_cents, new_monthly_price_cents, evidence, decided_by)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, plan_key, old_monthly_price_cents, new_monthly_price_cents, evidence, decided_by, decided_at, created_at`,
    [
      input.plan_key,
      input.old_monthly_price_cents ?? null,
      input.new_monthly_price_cents ?? null,
      input.evidence.trim(),
      userId,
    ],
  ))!;
}

export async function listPricingDecisions(): Promise<PricingDecisionRow[]> {
  return query<PricingDecisionRow>(
    `SELECT id, plan_key, old_monthly_price_cents, new_monthly_price_cents, evidence, decided_by, decided_at, created_at
     FROM pricing_decisions ORDER BY decided_at DESC`,
  );
}

/* ------------------------------------------------------------------ */
/* v1.0.5 Retention and Expansion                                      */
/* ------------------------------------------------------------------ */

export interface RetentionReport {
  period_start: string;
  period_end: string;
  subscriptions_by_status: Record<string, number>;
  customers_at_period_start: number | null;
  customers_at_period_end: number;
  retention_rate_pct: number | null;
  retention_measured: boolean;
  churned_in_period: number;
  feedback_by_status: Record<string, number>;
  expansion_signals: Array<{
    organization_id: string;
    metric: string;
    quantity: number;
    limit_quantity: number | null;
    state: 'approaching_limit' | 'limit_exceeded';
  }>;
  insufficient_data: string[];
}

export async function getRetentionReport(
  periodStart: string,
  periodEnd: string,
): Promise<RetentionReport> {
  const statusRows = await query<{ status: string; n: string }>(
    `SELECT status, COUNT(*)::text AS n FROM subscriptions GROUP BY status`,
  );
  const subscriptionsByStatus: Record<string, number> = {};
  for (const r of statusRows) subscriptionsByStatus[r.status] = Number(r.n);
  const atEnd = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM subscriptions
     WHERE status IN ('active', 'trial', 'past_due')
       AND created_at < ($1::date + INTERVAL '1 day')`,
    [periodEnd],
  );
  const customersAtEnd = Number(atEnd?.n ?? 0);
  // Customers at period start: created before the period and not
  // cancelled before it. A subscription cancelled before the period
  // started is not a customer at the start.
  const atStart = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM subscriptions
     WHERE created_at < $1::date
       AND (cancelled_at IS NULL OR cancelled_at >= $1::date)`,
    [periodStart],
  );
  const customersAtStart = Number(atStart?.n ?? 0);
  const churned = await queryOne<{ n: string }>(
    `SELECT COUNT(*)::text AS n FROM subscriptions
     WHERE cancelled_at >= $1::date AND cancelled_at < ($2::date + INTERVAL '1 day')`,
    [periodStart, periodEnd],
  );
  const feedbackRows = await query<{ status: string; n: string }>(
    `SELECT status, COUNT(*)::text AS n FROM customer_feedback GROUP BY status`,
  );
  const feedbackByStatus: Record<string, number> = {};
  for (const r of feedbackRows) feedbackByStatus[r.status] = Number(r.n);

  // Expansion signals: organisations whose real usage is approaching
  // or past a set limit. Only organisations with limits are listed;
  // no limit means no signal, not a zero.
  const expansionSignals: RetentionReport['expansion_signals'] = [];
  const orgsWithLimits = await query<{ organization_id: string }>(
    `SELECT DISTINCT organization_id FROM usage_limits`,
  );
  for (const { organization_id } of orgsWithLimits) {
    const summary = await getUsageSummary(organization_id, periodStart, periodEnd);
    for (const m of summary.metrics) {
      if (m.limit_quantity === null) continue;
      if (m.limit_exceeded) {
        expansionSignals.push({
          organization_id,
          metric: m.metric,
          quantity: m.quantity,
          limit_quantity: m.limit_quantity,
          state: 'limit_exceeded',
        });
      } else if (m.approaching_limit) {
        expansionSignals.push({
          organization_id,
          metric: m.metric,
          quantity: m.quantity,
          limit_quantity: m.limit_quantity,
          state: 'approaching_limit',
        });
      }
    }
  }

  const insufficient: string[] = [];
  if (customersAtStart === 0) insufficient.push('no_customers_at_period_start');
  if (customersAtEnd === 0) insufficient.push('no_customers_at_period_end');

  // Retention is the standard definition: customers at the start of
  // the period who did not churn during it, over customers at the
  // start. New customers added during the period do not inflate it;
  // they are visible separately in customers_at_period_end.
  const churnedCount = Number(churned?.n ?? 0);
  const retained = Math.max(0, customersAtStart - churnedCount);
  return {
    period_start: periodStart,
    period_end: periodEnd,
    subscriptions_by_status: subscriptionsByStatus,
    customers_at_period_start: customersAtStart,
    customers_at_period_end: customersAtEnd,
    retention_rate_pct:
      customersAtStart > 0 ? Math.round((retained / customersAtStart) * 10000) / 100 : null,
    retention_measured: customersAtStart > 0,
    churned_in_period: churnedCount,
    feedback_by_status: feedbackByStatus,
    expansion_signals: expansionSignals,
    insufficient_data: insufficient,
  };
}
