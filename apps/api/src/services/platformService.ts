import { query, queryOne } from '../db';
import { forbidden, notFound, validationError } from '../errors';
import {
  computeCustomerKpi,
  computeRecommendations,
} from './businessIntelligenceService';
import { getBudgetStatus, runAllHealthChecks } from './managedOperationsService';
import { getSecurityPosture } from './enterpriseService';
import { getUsageSummary, USAGE_METRICS, type UsageMetric } from './usageService';

/* ------------------------------------------------------------------ */
/* v2.0.0 Multi-Product Agentic Operations Platform.                   */
/*                                                                     */
/* The capstone: a product catalog with per-tenant enablement,         */
/* resource quotas reported against live counts, cross-product         */
/* orchestrations that run real read-only computations from the        */
/* enabled products, tiered usage pricing previews, and one            */
/* consolidated platform overview. Nothing here blocks a tenant       */
/* silently, and nothing here claims business outcomes.                */
/* ------------------------------------------------------------------ */

export interface ProductRow {
  key: string;
  name: string;
  description: string;
  requires_permission: string;
  enabled_by_default: boolean;
}

export interface OrganizationProductRow extends ProductRow {
  enabled: boolean;
  config: Record<string, unknown>;
}

export type QuotaResource = 'agents' | 'users' | 'integrations' | 'workflows_monthly' | 'storage_gb';

export const QUOTA_RESOURCES: QuotaResource[] = [
  'agents',
  'users',
  'integrations',
  'workflows_monthly',
  'storage_gb',
];

export const DEFAULT_QUOTAS: Record<QuotaResource, number> = {
  agents: 50,
  users: 25,
  integrations: 20,
  workflows_monthly: 1000,
  storage_gb: 100,
};

export interface QuotaReportItem {
  resource: QuotaResource;
  limit: number;
  used: number;
  percent_used: number;
  over_limit: boolean;
  custom: boolean;
}

export interface OrchestrationStep {
  product_key: string;
  action: string;
}

export interface OrchestrationRow {
  id: string;
  organization_id: string;
  name: string;
  steps: OrchestrationStep[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrchestrationRunRow {
  id: string;
  orchestration_id: string;
  organization_id: string;
  status: 'running' | 'completed' | 'failed';
  results: { step: OrchestrationStep; ok: boolean; data?: unknown; error?: string }[];
  started_at: string;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Actions an orchestration step may run, per product. All are read-only computations. */
const PRODUCT_ACTIONS: Record<string, string[]> = {
  business_intelligence: ['bi.kpi', 'bi.recommendations'],
  managed_operations: ['managed.health', 'managed.budgets'],
  enterprise: ['enterprise.posture'],
  load_to_invoice: ['billing.preview'],
  dispatch_operations: [],
  voice_operations: [],
  tms_ecosystem: [],
};

const ORCHESTRATION_COLUMNS =
  'id, organization_id, name, steps, created_by, created_at, updated_at';
const RUN_COLUMNS =
  'id, orchestration_id, organization_id, status, results, started_at, finished_at, created_at, updated_at';

/* Products -------------------------------------------------------------- */

export async function listProducts(): Promise<ProductRow[]> {
  return query<ProductRow>(
    `SELECT key, name, description, requires_permission, enabled_by_default
     FROM products ORDER BY key`,
  );
}

export async function getProduct(key: string): Promise<ProductRow | null> {
  return queryOne<ProductRow>(
    `SELECT key, name, description, requires_permission, enabled_by_default
     FROM products WHERE key = $1`,
    [key],
  );
}

export async function getOrganizationProducts(
  organizationId: string,
): Promise<OrganizationProductRow[]> {
  const rows = await query<ProductRow & { enabled: boolean | null; config: Record<string, unknown> | null }>(
    `SELECT p.key, p.name, p.description, p.requires_permission, p.enabled_by_default,
            op.enabled, op.config
     FROM products p
     LEFT JOIN organization_products op
       ON op.product_key = p.key AND op.organization_id = $1
     ORDER BY p.key`,
    [organizationId],
  );
  return rows.map((r) => ({
    key: r.key,
    name: r.name,
    description: r.description,
    requires_permission: r.requires_permission,
    enabled_by_default: r.enabled_by_default,
    enabled: r.enabled ?? r.enabled_by_default,
    config: r.config ?? {},
  }));
}

export async function isProductEnabled(
  organizationId: string,
  productKey: string,
): Promise<boolean> {
  const row = await queryOne<{ enabled: boolean; enabled_by_default: boolean }>(
    `SELECT op.enabled, p.enabled_by_default
     FROM products p
     LEFT JOIN organization_products op
       ON op.product_key = p.key AND op.organization_id = $1
     WHERE p.key = $2`,
    [organizationId, productKey],
  );
  if (!row) throw notFound(`Product not found: ${productKey}`);
  return row.enabled ?? row.enabled_by_default;
}

export async function setProductEnabled(
  organizationId: string,
  userId: string,
  userPermissions: string[],
  productKey: string,
  enabled: boolean,
): Promise<OrganizationProductRow> {
  const product = await getProduct(productKey);
  if (!product) throw notFound(`Product not found: ${productKey}`);
  if (!userPermissions.includes(product.requires_permission)) {
    throw forbidden(
      `Enabling '${productKey}' requires the '${product.requires_permission}' permission`,
    );
  }
  await query(
    `INSERT INTO organization_products (organization_id, product_key, enabled, enabled_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, product_key)
     DO UPDATE SET enabled = EXCLUDED.enabled, enabled_by = EXCLUDED.enabled_by, updated_at = now()`,
    [organizationId, productKey, enabled, userId],
  );
  const products = await getOrganizationProducts(organizationId);
  return products.find((p) => p.key === productKey) as OrganizationProductRow;
}

export async function updateProductConfig(
  organizationId: string,
  productKey: string,
  config: Record<string, unknown>,
): Promise<OrganizationProductRow> {
  const product = await getProduct(productKey);
  if (!product) throw notFound(`Product not found: ${productKey}`);
  await query(
    `INSERT INTO organization_products (organization_id, product_key, config)
     VALUES ($1, $2, $3::jsonb)
     ON CONFLICT (organization_id, product_key)
     DO UPDATE SET config = EXCLUDED.config, updated_at = now()`,
    [organizationId, productKey, JSON.stringify(config)],
  );
  const products = await getOrganizationProducts(organizationId);
  return products.find((p) => p.key === productKey) as OrganizationProductRow;
}

/* Quotas ------------------------------------------------------------------ */

export async function getQuotas(
  organizationId: string,
): Promise<{ resource: QuotaResource; limit: number; custom: boolean }[]> {
  const rows = await query<{ resource: QuotaResource; limit_value: string }>(
    `SELECT resource, limit_value::text FROM tenant_quotas WHERE organization_id = $1`,
    [organizationId],
  );
  const custom = new Map(rows.map((r) => [r.resource, Number(r.limit_value)]));
  return QUOTA_RESOURCES.map((resource) => ({
    resource,
    limit: custom.get(resource) ?? DEFAULT_QUOTAS[resource],
    custom: custom.has(resource),
  }));
}

export async function setQuota(
  organizationId: string,
  userId: string,
  resource: QuotaResource,
  limitValue: number,
): Promise<{ resource: QuotaResource; limit: number; custom: boolean }> {
  if (!QUOTA_RESOURCES.includes(resource)) {
    throw validationError(`Unknown quota resource: ${resource}`);
  }
  if (!Number.isFinite(limitValue) || limitValue < 0) {
    throw validationError('limit must be a non-negative number');
  }
  await query(
    `INSERT INTO tenant_quotas (organization_id, resource, limit_value, updated_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (organization_id, resource)
     DO UPDATE SET limit_value = EXCLUDED.limit_value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
    [organizationId, resource, String(limitValue), userId],
  );
  return { resource, limit: limitValue, custom: true };
}

async function liveCount(organizationId: string, resource: QuotaResource): Promise<number> {
  const now = new Date();
  const monthStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  if (resource === 'agents') {
    const r = await queryOne<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM organization_agents WHERE organization_id = $1 AND enabled = TRUE`,
      [organizationId],
    );
    return Number(r!.total);
  }
  if (resource === 'users') {
    const r = await queryOne<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM users WHERE organization_id = $1 AND status = 'active'`,
      [organizationId],
    );
    return Number(r!.total);
  }
  if (resource === 'integrations') {
    const r = await queryOne<{ total: string }>(
      `SELECT (
         (SELECT COUNT(*) FROM integrations WHERE organization_id = $1 AND status = 'connected' AND deleted_at IS NULL)
         + (SELECT COUNT(*) FROM custom_integrations WHERE organization_id = $1)
       )::text AS total`,
      [organizationId],
    );
    return Number(r!.total);
  }
  if (resource === 'workflows_monthly') {
    const r = await queryOne<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM workflow_executions
       WHERE organization_id = $1 AND created_at >= $2::date`,
      [organizationId, monthStart],
    );
    return Number(r!.total);
  }
  // storage_gb: recorded storage usage this month, in GB as recorded.
  const r = await queryOne<{ total: string }>(
    `SELECT COALESCE(SUM(quantity), 0)::text AS total FROM usage_records
     WHERE organization_id = $1 AND metric = 'storage_gb' AND recorded_at >= $2::date`,
    [organizationId, monthStart],
  );
  return Number(r!.total);
}

export async function getQuotaReport(organizationId: string): Promise<QuotaReportItem[]> {
  const quotas = await getQuotas(organizationId);
  const report: QuotaReportItem[] = [];
  for (const q of quotas) {
    const used = await liveCount(organizationId, q.resource);
    const percent = q.limit > 0 ? Math.round((used / q.limit) * 10000) / 100 : used > 0 ? 100 : 0;
    report.push({
      resource: q.resource,
      limit: q.limit,
      used,
      percent_used: percent,
      over_limit: used > q.limit,
      custom: q.custom,
    });
  }
  return report;
}

/* Orchestrations ------------------------------------------------------------ */

function validateSteps(steps: unknown): OrchestrationStep[] {
  if (!Array.isArray(steps) || steps.length === 0 || steps.length > 20) {
    throw validationError('steps must be an array of 1 to 20 steps');
  }
  const validated: OrchestrationStep[] = [];
  for (const step of steps) {
    if (
      typeof step !== 'object' ||
      step === null ||
      typeof (step as { product_key?: unknown }).product_key !== 'string' ||
      typeof (step as { action?: unknown }).action !== 'string'
    ) {
      throw validationError('each step needs a product_key and an action');
    }
    const { product_key, action } = step as OrchestrationStep;
    const allowed = PRODUCT_ACTIONS[product_key];
    if (!allowed) throw validationError(`Unknown product: ${product_key}`);
    if (!allowed.includes(action)) {
      throw validationError(`Action '${action}' is not supported for product '${product_key}'`);
    }
    validated.push({ product_key, action });
  }
  return validated;
}

export async function createOrchestration(
  organizationId: string,
  userId: string,
  input: { name: string; steps: unknown },
): Promise<OrchestrationRow> {
  if (input.name.trim().length === 0 || input.name.length > 200) {
    throw validationError('name is required and at most 200 characters');
  }
  const steps = validateSteps(input.steps);
  // Every step's product must exist in the catalog.
  for (const step of steps) {
    const product = await getProduct(step.product_key);
    if (!product) throw validationError(`Unknown product: ${step.product_key}`);
  }
  return (await queryOne<OrchestrationRow>(
    `INSERT INTO orchestrations (organization_id, name, steps, created_by)
     VALUES ($1, $2, $3::jsonb, $4) RETURNING ${ORCHESTRATION_COLUMNS}`,
    [organizationId, input.name.trim(), JSON.stringify(steps), userId],
  )) as OrchestrationRow;
}

export async function listOrchestrations(organizationId: string): Promise<OrchestrationRow[]> {
  return query<OrchestrationRow>(
    `SELECT ${ORCHESTRATION_COLUMNS} FROM orchestrations WHERE organization_id = $1 ORDER BY created_at DESC`,
    [organizationId],
  );
}

export async function getOrchestration(
  organizationId: string,
  orchestrationId: string,
): Promise<OrchestrationRow | null> {
  return queryOne<OrchestrationRow>(
    `SELECT ${ORCHESTRATION_COLUMNS} FROM orchestrations WHERE id = $1 AND organization_id = $2`,
    [orchestrationId, organizationId],
  );
}

export async function deleteOrchestration(organizationId: string, orchestrationId: string): Promise<void> {
  const existing = await getOrchestration(organizationId, orchestrationId);
  if (!existing) throw notFound('Orchestration not found');
  await query(`DELETE FROM orchestrations WHERE id = $1 AND organization_id = $2`, [
    orchestrationId,
    organizationId,
  ]);
}

async function executeStep(
  organizationId: string,
  step: OrchestrationStep,
): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const now = new Date();
  const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const periodEnd = now.toISOString().slice(0, 10);
  try {
    if (step.action === 'bi.kpi') {
      return { ok: true, data: await computeCustomerKpi(organizationId, periodStart, periodEnd) };
    }
    if (step.action === 'bi.recommendations') {
      return { ok: true, data: await computeRecommendations(organizationId, periodStart, periodEnd) };
    }
    if (step.action === 'managed.health') {
      return { ok: true, data: await runAllHealthChecks(organizationId) };
    }
    if (step.action === 'managed.budgets') {
      return { ok: true, data: await getBudgetStatus(organizationId) };
    }
    if (step.action === 'enterprise.posture') {
      return { ok: true, data: await getSecurityPosture(organizationId) };
    }
    if (step.action === 'billing.preview') {
      return { ok: true, data: await getPricePreview(organizationId) };
    }
    return { ok: false, error: `Unsupported action: ${step.action}` };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Step failed' };
  }
}

export async function runOrchestration(
  organizationId: string,
  orchestrationId: string,
): Promise<OrchestrationRunRow> {
  const orchestration = await getOrchestration(organizationId, orchestrationId);
  if (!orchestration) throw notFound('Orchestration not found');
  // Every step's product must be enabled for this tenant.
  for (const step of orchestration.steps) {
    if (!(await isProductEnabled(organizationId, step.product_key))) {
      throw validationError(
        `Product '${step.product_key}' is disabled for this organization; enable it before running this orchestration`,
      );
    }
  }
  const run = (await queryOne<OrchestrationRunRow>(
    `INSERT INTO orchestration_runs (orchestration_id, organization_id, status)
     VALUES ($1, $2, 'running') RETURNING ${RUN_COLUMNS}`,
    [orchestrationId, organizationId],
  )) as OrchestrationRunRow;
  const results: OrchestrationRunRow['results'] = [];
  let failed = false;
  for (const step of orchestration.steps) {
    const result = await executeStep(organizationId, step);
    results.push({ step, ...result });
    if (!result.ok) failed = true;
  }
  return (await queryOne<OrchestrationRunRow>(
    `UPDATE orchestration_runs
     SET status = $2, results = $3::jsonb, finished_at = now(), updated_at = now()
     WHERE id = $1 RETURNING ${RUN_COLUMNS}`,
    [run.id, failed ? 'failed' : 'completed', JSON.stringify(results)],
  )) as OrchestrationRunRow;
}

export async function listOrchestrationRuns(
  organizationId: string,
  orchestrationId: string,
): Promise<OrchestrationRunRow[]> {
  const orchestration = await getOrchestration(organizationId, orchestrationId);
  if (!orchestration) throw notFound('Orchestration not found');
  return query<OrchestrationRunRow>(
    `SELECT ${RUN_COLUMNS} FROM orchestration_runs
     WHERE orchestration_id = $1 AND organization_id = $2 ORDER BY created_at DESC`,
    [orchestrationId, organizationId],
  );
}

/* Tiered pricing preview ------------------------------------------------------ */

export interface PricePreview {
  organization_id: string;
  month: string;
  metrics: {
    metric: UsageMetric;
    quantity: number;
    flat_cost_cents: number | null;
    tiered_cost_cents: number | null;
    tiers_applied: { min_quantity: number; max_quantity: number | null; unit_cost_cents: number; quantity_in_tier: number }[];
  }[];
  flat_total_cents: number | null;
  tiered_total_cents: number | null;
  cost_known: boolean;
  unpriced_metrics: string[];
}

export async function getPricePreview(organizationId: string): Promise<PricePreview> {
  const now = new Date();
  const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const periodEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString().slice(0, 10);
  const summary = await getUsageSummary(organizationId, periodStart, periodEnd);
  // ORDER BY must use the numeric column: the select list casts
  // min_quantity to text, and ORDER BY min_quantity would bind to
  // that text output and sort lexicographically ('10001' < '1001'),
  // pricing later tiers at the wrong rate.
  const tiers = await query<{
    metric: UsageMetric;
    min_quantity: string;
    max_quantity: string | null;
    unit_cost_cents: number;
  }>(
    `SELECT metric, min_quantity::text, max_quantity::text, unit_cost_cents
     FROM usage_price_tiers ORDER BY metric, min_quantity::numeric`,
  );
  const tiersByMetric = new Map<UsageMetric, typeof tiers>();
  for (const tier of tiers) {
    const list = tiersByMetric.get(tier.metric) ?? [];
    list.push(tier);
    tiersByMetric.set(tier.metric, list);
  }
  let tieredTotal: number | null = 0;
  const metrics = summary.metrics.map((m) => {
    const metricTiers = tiersByMetric.get(m.metric) ?? [];
    let tiered: number | null = null;
    const applied: PricePreview['metrics'][number]['tiers_applied'] = [];
    if (m.quantity > 0 && metricTiers.length > 0) {
      tiered = 0;
      let remaining = m.quantity;
      // Tiers are contiguous ranges starting at 0; price the quantity
      // slice that falls in each tier.
      for (const tier of metricTiers) {
        if (remaining <= 0) break;
        const min = Number(tier.min_quantity);
        const max = tier.max_quantity === null ? Infinity : Number(tier.max_quantity);
        const inTier = Math.min(remaining, max - min + 1);
        if (inTier <= 0) continue;
        tiered += inTier * tier.unit_cost_cents;
        applied.push({
          min_quantity: min,
          max_quantity: tier.max_quantity === null ? null : max,
          unit_cost_cents: tier.unit_cost_cents,
          quantity_in_tier: inTier,
        });
        remaining -= inTier;
      }
      // Quantity beyond the last tier (when the last tier has a max)
      // is priced at the last tier's rate.
      if (remaining > 0 && metricTiers.length > 0) {
        const last = metricTiers[metricTiers.length - 1];
        tiered += remaining * last.unit_cost_cents;
        const entry = applied[applied.length - 1];
        if (entry) entry.quantity_in_tier += remaining;
      }
    } else if (m.quantity > 0) {
      tiered = null;
    }
    if (tiered === null && m.quantity > 0) {
      tieredTotal = null;
    } else if (tieredTotal !== null && tiered !== null) {
      tieredTotal += tiered;
    }
    return {
      metric: m.metric,
      quantity: m.quantity,
      flat_cost_cents: m.cost_cents,
      tiered_cost_cents: tiered,
      tiers_applied: applied,
    };
  });
  return {
    organization_id: organizationId,
    month: periodStart.slice(0, 7),
    metrics,
    flat_total_cents: summary.total_cost_cents,
    tiered_total_cents: tieredTotal,
    cost_known: summary.cost_known,
    unpriced_metrics: summary.unpriced_metrics,
  };
}

/* Platform overview ------------------------------------------------------------ */

export async function getPlatformOverview(
  organizationId: string,
): Promise<{
  organization_id: string;
  products: OrganizationProductRow[];
  quotas: QuotaReportItem[];
  price_preview: PricePreview;
  health: Awaited<ReturnType<typeof runAllHealthChecks>>;
  budgets: Awaited<ReturnType<typeof getBudgetStatus>>;
  kpi: Awaited<ReturnType<typeof computeCustomerKpi>>;
  posture: Awaited<ReturnType<typeof getSecurityPosture>>;
}> {
  const now = new Date();
  const periodStart = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
  const periodEnd = now.toISOString().slice(0, 10);
  return {
    organization_id: organizationId,
    products: await getOrganizationProducts(organizationId),
    quotas: await getQuotaReport(organizationId),
    price_preview: await getPricePreview(organizationId),
    health: await runAllHealthChecks(organizationId),
    budgets: await getBudgetStatus(organizationId),
    kpi: await computeCustomerKpi(organizationId, periodStart, periodEnd),
    posture: await getSecurityPosture(organizationId),
  };
}
