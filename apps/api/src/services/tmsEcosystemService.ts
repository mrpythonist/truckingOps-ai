import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.2.0 Advanced TMS Ecosystem                                       */
/* ------------------------------------------------------------------ */

/**
 * Adapter registry, sync monitoring, and standardized integration
 * onboarding. The registry states what exists and what does not:
 * Gmail/Outlook/webhook are active, QuickBooks/Samsara/Motive are beta
 * (implemented, live production use not verified), McLeod/DAT/Truckstop
 * are planned (partnership-gated, no code). Health is computed from
 * recorded sync runs — an adapter with no runs reports 'unknown', never
 * a healthy that was never measured.
 */

export type AdapterCategory = 'email' | 'accounting' | 'telematics' | 'tms' | 'webhook' | 'other';
export type AdapterStatus = 'active' | 'beta' | 'planned' | 'retired';

export interface AdapterRow {
  id: string;
  key: string;
  provider: string;
  category: AdapterCategory;
  capability: string;
  status: AdapterStatus;
  config_schema: Record<string, unknown>;
  notes: string | null;
  created_at: string;
  updated_at: string;
  /** Per-organization connection state (tenant list only). */
  connected_status?: string | null;
}

export interface SyncRunRow {
  id: string;
  organization_id: string;
  adapter_key: string;
  status: 'running' | 'success' | 'partial' | 'failed';
  records_synced: number;
  records_failed: number;
  error: string | null;
  started_at: string;
  finished_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

const ADAPTER_COLUMNS =
  'id, key, provider, category, capability, status, config_schema, notes, created_at, updated_at';

const SYNC_RUN_COLUMNS =
  'id, organization_id, adapter_key, status, records_synced, records_failed, error, started_at, finished_at, created_by, created_at, updated_at';

const KEY_RE = /^[a-z0-9][a-z0-9\-]{0,63}$/;
const CATEGORIES: AdapterCategory[] = ['email', 'accounting', 'telematics', 'tms', 'webhook', 'other'];
const STATUSES: AdapterStatus[] = ['active', 'beta', 'planned', 'retired'];

export async function listAdapters(): Promise<AdapterRow[]> {
  return query<AdapterRow>(`SELECT ${ADAPTER_COLUMNS} FROM integration_adapters ORDER BY key`);
}

export async function getAdapter(key: string): Promise<AdapterRow | null> {
  return queryOne<AdapterRow>(`SELECT ${ADAPTER_COLUMNS} FROM integration_adapters WHERE key = $1`, [
    key,
  ]);
}

/** Tenant list: registry rows plus the org's connection state per adapter. */
export async function listAdaptersForOrganization(organizationId: string): Promise<AdapterRow[]> {
  const adapters = await listAdapters();
  const connections = await query<{ provider: string; status: string }>(
    `SELECT provider, status FROM integrations WHERE organization_id = $1 AND deleted_at IS NULL`,
    [organizationId],
  );
  const byProvider = new Map(connections.map((c) => [c.provider, c.status]));
  return adapters.map((a) => ({ ...a, connected_status: byProvider.get(a.key) ?? null }));
}

export async function createAdapter(
  adminId: string,
  input: {
    key: string;
    provider: string;
    category: AdapterCategory;
    capability: string;
    status?: AdapterStatus;
    config_schema?: Record<string, unknown>;
    notes?: string | null;
  },
): Promise<AdapterRow> {
  if (!KEY_RE.test(input.key)) {
    throw validationError('key must be lowercase letters, digits and hyphens');
  }
  if (!CATEGORIES.includes(input.category)) {
    throw validationError(`category must be one of: ${CATEGORIES.join(', ')}`);
  }
  if (input.status && !STATUSES.includes(input.status)) {
    throw validationError(`status must be one of: ${STATUSES.join(', ')}`);
  }
  if (input.provider.trim().length === 0 || input.capability.trim().length === 0) {
    throw validationError('provider and capability are required');
  }
  const existing = await getAdapter(input.key);
  if (existing) throw conflict(`An adapter with key '${input.key}' already exists`);
  return (await queryOne<AdapterRow>(
    `INSERT INTO integration_adapters (key, provider, category, capability, status, config_schema, notes)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING ${ADAPTER_COLUMNS}`,
    [
      input.key,
      input.provider.trim(),
      input.category,
      input.capability.trim(),
      input.status ?? 'planned',
      JSON.stringify(input.config_schema ?? {}),
      input.notes ?? null,
    ],
  )) as AdapterRow;
}

export async function updateAdapter(
  key: string,
  input: { status?: AdapterStatus; capability?: string; notes?: string | null },
): Promise<AdapterRow> {
  const existing = await getAdapter(key);
  if (!existing) throw notFound(`Adapter '${key}' not found`);
  if (input.status && !STATUSES.includes(input.status)) {
    throw validationError(`status must be one of: ${STATUSES.join(', ')}`);
  }
  if (input.capability !== undefined && input.capability.trim().length === 0) {
    throw validationError('capability must not be empty');
  }
  return (await queryOne<AdapterRow>(
    `UPDATE integration_adapters
     SET status = COALESCE($2, status),
         capability = COALESCE($3, capability),
         notes = COALESCE($4, notes),
         updated_at = now()
     WHERE key = $1 RETURNING ${ADAPTER_COLUMNS}`,
    [key, input.status ?? null, input.capability ?? null, input.notes ?? null],
  )) as AdapterRow;
}

export async function recordSyncRun(
  organizationId: string,
  userId: string,
  input: {
    adapter_key: string;
    status: 'running' | 'success' | 'partial' | 'failed';
    records_synced?: number;
    records_failed?: number;
    error?: string | null;
    started_at?: string;
    finished_at?: string | null;
  },
): Promise<SyncRunRow> {
  const adapter = await getAdapter(input.adapter_key);
  if (!adapter) throw notFound(`Adapter '${input.adapter_key}' not found`);
  if (adapter.status === 'planned') {
    throw conflict(
      `Adapter '${input.adapter_key}' is planned, not implemented — there is nothing to sync`,
    );
  }
  if (adapter.status === 'retired') {
    throw conflict(`Adapter '${input.adapter_key}' is retired`);
  }
  if (input.status !== 'running' && input.error && input.status === 'success') {
    throw validationError('a successful run cannot carry an error');
  }
  return (await queryOne<SyncRunRow>(
    `INSERT INTO integration_sync_runs
       (organization_id, adapter_key, status, records_synced, records_failed, error, started_at, finished_at, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7::timestamptz, now()), $8::timestamptz, $9)
     RETURNING ${SYNC_RUN_COLUMNS}`,
    [
      organizationId,
      input.adapter_key,
      input.status,
      input.records_synced ?? 0,
      input.records_failed ?? 0,
      input.error ?? null,
      input.started_at ?? null,
      input.finished_at ?? null,
      userId,
    ],
  )) as SyncRunRow;
}

export async function listSyncRuns(
  organizationId: string,
  adapterKey?: string,
  limit = 25,
): Promise<SyncRunRow[]> {
  if (adapterKey) {
    return query<SyncRunRow>(
      `SELECT ${SYNC_RUN_COLUMNS} FROM integration_sync_runs
       WHERE organization_id = $1 AND adapter_key = $2
       ORDER BY started_at DESC LIMIT $3`,
      [organizationId, adapterKey, limit],
    );
  }
  return query<SyncRunRow>(
    `SELECT ${SYNC_RUN_COLUMNS} FROM integration_sync_runs
     WHERE organization_id = $1 ORDER BY started_at DESC LIMIT $2`,
    [organizationId, limit],
  );
}

export interface AdapterHealth {
  adapter_key: string;
  adapter_status: AdapterStatus;
  connected_status: string | null;
  last_run: SyncRunRow | null;
  runs_30d: number;
  successful_30d: number;
  failed_30d: number;
  success_rate_30d: number | null;
  records_synced_30d: number;
  health: 'healthy' | 'degraded' | 'unknown' | 'not_applicable';
  health_reason: string;
}

export async function getIntegrationHealth(organizationId: string): Promise<AdapterHealth[]> {
  const adapters = await listAdaptersForOrganization(organizationId);
  const result: AdapterHealth[] = [];
  for (const adapter of adapters) {
    const runs = await query<{ status: string; records_synced: string }>(
      `SELECT status, records_synced FROM integration_sync_runs
       WHERE organization_id = $1 AND adapter_key = $2 AND started_at >= now() - interval '30 days'`,
      [organizationId, adapter.key],
    );
    const lastRun = await queryOne<SyncRunRow>(
      `SELECT ${SYNC_RUN_COLUMNS} FROM integration_sync_runs
       WHERE organization_id = $1 AND adapter_key = $2 ORDER BY started_at DESC LIMIT 1`,
      [organizationId, adapter.key],
    );
    const finished = runs.filter((r) => r.status !== 'running');
    const successful = finished.filter((r) => r.status === 'success').length;
    const failed = finished.filter((r) => r.status === 'failed').length;
    const recordsSynced = runs.reduce((n, r) => n + Number(r.records_synced), 0);
    let health: AdapterHealth['health'];
    let reason: string;
    if (adapter.status === 'planned' || adapter.status === 'retired') {
      health = 'not_applicable';
      reason =
        adapter.status === 'planned'
          ? 'Adapter is planned, not implemented — no sync exists to measure.'
          : 'Adapter is retired.';
    } else if (!lastRun) {
      health = 'unknown';
      reason = 'No sync run recorded in the last 30 days.';
    } else if (lastRun.status === 'failed' || failed > 0) {
      health = 'degraded';
      reason =
        lastRun.status === 'failed'
          ? 'The most recent sync run failed.'
          : `${failed} failed run(s) in the last 30 days.`;
    } else {
      health = 'healthy';
      reason = 'The most recent sync run succeeded with no failures in the last 30 days.';
    }
    result.push({
      adapter_key: adapter.key,
      adapter_status: adapter.status,
      connected_status: adapter.connected_status ?? null,
      last_run: lastRun,
      runs_30d: runs.length,
      successful_30d: successful,
      failed_30d: failed,
      success_rate_30d: finished.length > 0 ? successful / finished.length : null,
      records_synced_30d: recordsSynced,
      health,
      health_reason: reason,
    });
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* Standardized integration onboarding                                 */
/* ------------------------------------------------------------------ */

export interface OnboardingStep {
  key: string;
  title: string;
  description: string;
}

export const ONBOARDING_STEPS: Record<AdapterCategory, OnboardingStep[]> = {
  email: [
    { key: 'connect_oauth', title: 'Connect the mailbox (OAuth)', description: 'The customer authorizes TruckingOps to read mail with the narrowest scopes the workflow needs.' },
    { key: 'verify_mailbox_access', title: 'Verify mailbox access', description: 'Confirm the connected mailbox can be read (list messages succeeds).' },
    { key: 'test_ingestion', title: 'Test ingestion with a real message', description: 'Send one real broker message through and confirm a load draft is created.' },
    { key: 'confirm_sender_identity', title: 'Confirm the sender identity', description: 'Confirm which mailbox approved outbound mail is sent from.' },
  ],
  accounting: [
    { key: 'connect_oauth', title: 'Connect QuickBooks (OAuth)', description: 'The customer authorizes the QuickBooks app and selects the company (realm).' },
    { key: 'select_company', title: 'Select the company', description: 'Record the realm ID of the company invoices are pushed to.' },
    { key: 'sandbox_smoke_test', title: 'Sandbox smoke test', description: 'Push one test invoice to the sandbox company and confirm it lands.' },
    { key: 'confirm_chart_of_accounts', title: 'Confirm the chart of accounts', description: 'Confirm the income and receivable accounts invoices map to.' },
  ],
  telematics: [
    { key: 'provide_api_token', title: 'Provide a scoped API token', description: 'The customer creates a read-only scoped token in their Samsara/Motive dashboard.' },
    { key: 'verify_vehicle_list', title: 'Verify the vehicle list', description: 'Confirm the token returns the customer vehicles expected in the fleet.' },
    { key: 'test_location_poll', title: 'Test a location poll', description: 'Poll once and confirm vehicle locations arrive for an active load.' },
    { key: 'confirm_poll_interval', title: 'Confirm the poll interval', description: 'Agree the polling interval with the customer (rate limits differ per provider).' },
  ],
  tms: [
    { key: 'partnership_agreement', title: 'Partnership / commercial agreement', description: 'A signed agreement with the TMS or load-board provider exists. No integration work starts before this.' },
    { key: 'design_partner_customer', title: 'Sponsoring design-partner customer', description: 'A named customer sponsors the integration and provides test access.' },
    { key: 'credentials', title: 'Credentials issued', description: 'Sandbox credentials for the provider API are issued and stored in the secret store.' },
    { key: 'sandbox_smoke_test', title: 'Sandbox smoke test', description: 'One end-to-end call against the provider sandbox succeeds.' },
  ],
  webhook: [
    { key: 'register_endpoint', title: 'Register the endpoint', description: 'The customer system is pointed at the platform webhook URL.' },
    { key: 'verify_signature', title: 'Verify signature checking', description: 'Confirm a correctly signed test delivery is accepted and an unsigned one is rejected.' },
    { key: 'test_delivery', title: 'Test delivery', description: 'One real webhook delivery is processed end to end.' },
  ],
  other: [
    { key: 'confirm_requirements', title: 'Confirm requirements', description: 'The integration requirements are written down and agreed with the customer.' },
    { key: 'test_connection', title: 'Test the connection', description: 'One end-to-end call against the provider succeeds.' },
  ],
};

export interface OnboardingState {
  adapter_key: string;
  adapter_status: AdapterStatus;
  steps: Array<OnboardingStep & { status: 'pending' | 'done' | 'skipped'; completed_at: string | null }>;
  completed_count: number;
  total_count: number;
}

export async function getOnboarding(
  organizationId: string,
  adapterKey: string,
): Promise<OnboardingState> {
  const adapter = await getAdapter(adapterKey);
  if (!adapter) throw notFound(`Adapter '${adapterKey}' not found`);
  const steps = ONBOARDING_STEPS[adapter.category];
  const recorded = await query<{ step_key: string; status: string; completed_at: string }>(
    `SELECT step_key, status, completed_at FROM integration_onboarding_steps
     WHERE organization_id = $1 AND adapter_key = $2`,
    [organizationId, adapterKey],
  );
  const byKey = new Map(recorded.map((r) => [r.step_key, r]));
  const merged = steps.map((step) => {
    const done = byKey.get(step.key);
    return {
      ...step,
      status: (done ? (done.status as 'done' | 'skipped') : 'pending') as
        | 'pending'
        | 'done'
        | 'skipped',
      completed_at: done ? done.completed_at : null,
    };
  });
  return {
    adapter_key: adapterKey,
    adapter_status: adapter.status,
    steps: merged,
    completed_count: merged.filter((s) => s.status !== 'pending').length,
    total_count: merged.length,
  };
}

export async function completeOnboardingStep(
  organizationId: string,
  userId: string,
  adapterKey: string,
  stepKey: string,
  status: 'done' | 'skipped',
): Promise<OnboardingState> {
  const state = await getOnboarding(organizationId, adapterKey);
  const step = state.steps.find((s) => s.key === stepKey);
  if (!step) throw notFound(`Onboarding step '${stepKey}' not found for adapter '${adapterKey}'`);
  await query(
    `INSERT INTO integration_onboarding_steps
       (organization_id, adapter_key, step_key, status, completed_by)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (organization_id, adapter_key, step_key)
     DO UPDATE SET status = EXCLUDED.status, completed_by = EXCLUDED.completed_by,
                   completed_at = now(), updated_at = now()`,
    [organizationId, adapterKey, stepKey, status, userId],
  );
  return getOnboarding(organizationId, adapterKey);
}
