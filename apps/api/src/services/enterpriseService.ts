import { query, queryOne } from '../db';
import { notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.7.0 Enterprise Readiness: settings, audit, security posture,    */
/* enterprise onboarding.                                              */
/* ------------------------------------------------------------------ */

export interface EnterpriseSettingsRow {
  id: string;
  organization_id: string;
  data_retention_days: number | null;
  session_timeout_minutes: number | null;
  require_mfa_for_roles: string[];
  allowed_ip_ranges: string[];
  custom_branding: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

const SETTINGS_COLUMNS =
  'id, organization_id, data_retention_days, session_timeout_minutes, require_mfa_for_roles, allowed_ip_ranges, custom_branding, created_at, updated_at';

const CIDR_RE = /^(\d{1,3}\.){3}\d{1,3}\/\d{1,2}$/;

function isValidCidr(value: string): boolean {
  if (!CIDR_RE.test(value)) return false;
  const [ip, prefix] = value.split('/');
  const parts = ip.split('.').map(Number);
  if (parts.some((p) => p < 0 || p > 255)) return false;
  return Number(prefix) >= 0 && Number(prefix) <= 32;
}

export async function getSettings(organizationId: string): Promise<EnterpriseSettingsRow | null> {
  return queryOne<EnterpriseSettingsRow>(
    `SELECT ${SETTINGS_COLUMNS} FROM enterprise_settings WHERE organization_id = $1`,
    [organizationId],
  );
}

export async function upsertSettings(
  organizationId: string,
  input: {
    data_retention_days?: number | null;
    session_timeout_minutes?: number | null;
    require_mfa_for_roles?: string[];
    allowed_ip_ranges?: string[];
    custom_branding?: Record<string, unknown>;
  },
): Promise<EnterpriseSettingsRow> {
  if (
    input.data_retention_days !== undefined &&
    input.data_retention_days !== null &&
    (!Number.isInteger(input.data_retention_days) ||
      input.data_retention_days < 30 ||
      input.data_retention_days > 2555)
  ) {
    throw validationError('data_retention_days must be between 30 and 2555');
  }
  if (
    input.session_timeout_minutes !== undefined &&
    input.session_timeout_minutes !== null &&
    (!Number.isInteger(input.session_timeout_minutes) ||
      input.session_timeout_minutes < 15 ||
      input.session_timeout_minutes > 1440)
  ) {
    throw validationError('session_timeout_minutes must be between 15 and 1440');
  }
  for (const range of input.allowed_ip_ranges ?? []) {
    if (!isValidCidr(range)) {
      throw validationError(`allowed_ip_ranges entry is not a valid CIDR range: ${range}`);
    }
  }
  // Explicit NULLs would override the columns' '[]' / '{}' defaults on
  // insert, so default them here; the ON CONFLICT branch still only
  // overwrites a JSONB column when the caller supplied a value.
  return (await queryOne<EnterpriseSettingsRow>(
    `INSERT INTO enterprise_settings
       (organization_id, data_retention_days, session_timeout_minutes,
        require_mfa_for_roles, allowed_ip_ranges, custom_branding)
     VALUES ($1, $2, $3, COALESCE($4::jsonb, '[]'::jsonb), COALESCE($5::jsonb, '[]'::jsonb), COALESCE($6::jsonb, '{}'::jsonb))
     ON CONFLICT (organization_id)
     DO UPDATE SET
       data_retention_days = COALESCE(EXCLUDED.data_retention_days, enterprise_settings.data_retention_days),
       session_timeout_minutes = COALESCE(EXCLUDED.session_timeout_minutes, enterprise_settings.session_timeout_minutes),
       require_mfa_for_roles = CASE WHEN $4::jsonb IS NULL THEN enterprise_settings.require_mfa_for_roles ELSE EXCLUDED.require_mfa_for_roles END,
       allowed_ip_ranges = CASE WHEN $5::jsonb IS NULL THEN enterprise_settings.allowed_ip_ranges ELSE EXCLUDED.allowed_ip_ranges END,
       custom_branding = CASE WHEN $6::jsonb IS NULL THEN enterprise_settings.custom_branding ELSE EXCLUDED.custom_branding END,
       updated_at = now()
     RETURNING ${SETTINGS_COLUMNS}`,
    [
      organizationId,
      input.data_retention_days ?? null,
      input.session_timeout_minutes ?? null,
      input.require_mfa_for_roles ? JSON.stringify(input.require_mfa_for_roles) : null,
      input.allowed_ip_ranges ? JSON.stringify(input.allowed_ip_ranges) : null,
      input.custom_branding ? JSON.stringify(input.custom_branding) : null,
    ],
  )) as EnterpriseSettingsRow;
}

/* Audit --------------------------------------------------------------- */

export interface AuditLogRow {
  id: string;
  organization_id: string | null;
  user_id: string | null;
  actor_type: string;
  actor_id: string;
  action: string;
  subject_type: string | null;
  subject_id: string | null;
  details: Record<string, unknown> | null;
  ip_address: string | null;
  created_at: string;
}

export async function listAuditLogs(
  organizationId: string,
  filters: {
    action?: string;
    actor_id?: string;
    subject_type?: string;
    from?: string;
    to?: string;
    limit?: number;
  },
): Promise<AuditLogRow[]> {
  const clauses: string[] = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.action) {
    params.push(filters.action);
    clauses.push(`action = $${params.length}`);
  }
  if (filters.actor_id) {
    params.push(filters.actor_id);
    clauses.push(`actor_id = $${params.length}`);
  }
  if (filters.subject_type) {
    params.push(filters.subject_type);
    clauses.push(`subject_type = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`created_at >= $${params.length}::timestamptz`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`created_at < $${params.length}::timestamptz`);
  }
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  params.push(limit);
  return query<AuditLogRow>(
    `SELECT id, organization_id, user_id, actor_type, actor_id, action,
            subject_type, subject_id, details, ip_address, created_at
     FROM audit_logs WHERE ${clauses.join(' AND ')}
     ORDER BY created_at DESC LIMIT $${params.length}`,
    params,
  );
}

export async function auditSummary(
  organizationId: string,
  days: number,
): Promise<{ total: number; by_action: { action: string; count: number }[]; top_actors: { actor_id: string; count: number }[] }> {
  const total = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM audit_logs
     WHERE organization_id = $1 AND created_at >= now() - ($2 || ' days')::interval`,
    [organizationId, String(days)],
  );
  const byAction = await query<{ action: string; count: string }>(
    `SELECT action, COUNT(*)::text AS count FROM audit_logs
     WHERE organization_id = $1 AND created_at >= now() - ($2 || ' days')::interval
     GROUP BY action ORDER BY COUNT(*) DESC LIMIT 20`,
    [organizationId, String(days)],
  );
  const topActors = await query<{ actor_id: string; count: string }>(
    `SELECT actor_id, COUNT(*)::text AS count FROM audit_logs
     WHERE organization_id = $1 AND created_at >= now() - ($2 || ' days')::interval
     GROUP BY actor_id ORDER BY COUNT(*) DESC LIMIT 10`,
    [organizationId, String(days)],
  );
  return {
    total: Number(total!.total),
    by_action: byAction.map((r) => ({ action: r.action, count: Number(r.count) })),
    top_actors: topActors.map((r) => ({ actor_id: r.actor_id, count: Number(r.count) })),
  };
}

/* Security posture ------------------------------------------------------- */

export async function getSecurityPosture(organizationId: string): Promise<{
  organization_id: string;
  users_total: number;
  users_without_mfa: number;
  users_without_mfa_emails: string[];
  mfa_required_roles: string[];
  data_retention_days: number | null;
  session_timeout_minutes: number | null;
  audit_events_last_30d: number;
  open_high_exceptions: number;
  custom_integrations_not_tested: number;
  compliance: { framework: string; status: string; assessed_at: string | null }[];
}> {
  const users = await query<{ email: string; totp_enabled: boolean }>(
    `SELECT email, totp_enabled FROM users WHERE organization_id = $1 AND status = 'active'`,
    [organizationId],
  );
  const withoutMfa = users.filter((u) => !u.totp_enabled);
  const settings = await getSettings(organizationId);
  const auditCount = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM audit_logs
     WHERE organization_id = $1 AND created_at >= now() - INTERVAL '30 days'`,
    [organizationId],
  );
  const exceptions = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM exceptions
     WHERE organization_id = $1 AND status IN ('open', 'in_review') AND severity = 'high'`,
    [organizationId],
  );
  const untested = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM custom_integrations
     WHERE organization_id = $1 AND status = 'not_tested'`,
    [organizationId],
  );
  const compliance = await query<{ framework: string; status: string; assessed_at: string | null }>(
    `SELECT DISTINCT ON (framework) framework, status, assessed_at
     FROM compliance_assessments WHERE organization_id = $1 ORDER BY framework, assessed_at DESC NULLS LAST`,
    [organizationId],
  );
  return {
    organization_id: organizationId,
    users_total: users.length,
    users_without_mfa: withoutMfa.length,
    users_without_mfa_emails: withoutMfa.map((u) => u.email),
    mfa_required_roles: settings?.require_mfa_for_roles ?? [],
    data_retention_days: settings?.data_retention_days ?? null,
    session_timeout_minutes: settings?.session_timeout_minutes ?? null,
    audit_events_last_30d: Number(auditCount!.total),
    open_high_exceptions: Number(exceptions!.total),
    custom_integrations_not_tested: Number(untested!.total),
    compliance: compliance.map((c) => ({
      framework: c.framework,
      status: c.status,
      assessed_at: c.assessed_at,
    })),
  };
}

/* Enterprise onboarding --------------------------------------------------- */

export interface Milestone {
  key: string;
  title: string;
  status: 'pending' | 'in_progress' | 'complete';
  due_date: string | null;
}

export interface OnboardingPlanRow {
  id: string;
  organization_id: string;
  plan: 'standard' | 'enterprise';
  assigned_success_manager: string | null;
  kickoff_date: string | null;
  target_go_live_date: string | null;
  milestones: Milestone[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export const ENTERPRISE_MILESTONES: { key: string; title: string }[] = [
  { key: 'kickoff', title: 'Kickoff call and success criteria agreed' },
  { key: 'data_migration_plan', title: 'Data migration plan approved' },
  { key: 'integration_setup', title: 'Integrations connected and tested' },
  { key: 'security_review', title: 'Security review completed' },
  { key: 'user_training', title: 'User training delivered' },
  { key: 'go_live', title: 'Go-live and handover' },
];

const PLAN_COLUMNS =
  'id, organization_id, plan, assigned_success_manager, kickoff_date, target_go_live_date, milestones, created_by, created_at, updated_at';

export async function getOnboardingPlan(organizationId: string): Promise<OnboardingPlanRow | null> {
  return queryOne<OnboardingPlanRow>(
    `SELECT ${PLAN_COLUMNS} FROM enterprise_onboarding_plans WHERE organization_id = $1`,
    [organizationId],
  );
}

export async function upsertOnboardingPlan(
  organizationId: string,
  userId: string,
  input: {
    plan?: 'standard' | 'enterprise';
    assigned_success_manager?: string | null;
    kickoff_date?: string | null;
    target_go_live_date?: string | null;
  },
): Promise<OnboardingPlanRow> {
  if (input.assigned_success_manager) {
    const user = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2`,
      [input.assigned_success_manager, organizationId],
    );
    if (!user) throw notFound('Assigned success manager not found in this organization');
  }
  const existing = await getOnboardingPlan(organizationId);
  const milestones: Milestone[] =
    existing?.milestones ??
    ENTERPRISE_MILESTONES.map((m) => ({ ...m, status: 'pending' as const, due_date: null }));
  return (await queryOne<OnboardingPlanRow>(
    `INSERT INTO enterprise_onboarding_plans
       (organization_id, plan, assigned_success_manager, kickoff_date, target_go_live_date, milestones, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (organization_id)
     DO UPDATE SET
       plan = COALESCE(EXCLUDED.plan, enterprise_onboarding_plans.plan),
       assigned_success_manager = EXCLUDED.assigned_success_manager,
       kickoff_date = EXCLUDED.kickoff_date,
       target_go_live_date = EXCLUDED.target_go_live_date,
       updated_at = now()
     RETURNING ${PLAN_COLUMNS}`,
    [
      organizationId,
      input.plan ?? existing?.plan ?? 'standard',
      input.assigned_success_manager ?? existing?.assigned_success_manager ?? null,
      input.kickoff_date ?? existing?.kickoff_date ?? null,
      input.target_go_live_date ?? existing?.target_go_live_date ?? null,
      JSON.stringify(milestones),
      userId,
    ],
  )) as OnboardingPlanRow;
}

export async function updateMilestone(
  organizationId: string,
  key: string,
  input: { status?: 'pending' | 'in_progress' | 'complete'; due_date?: string | null },
): Promise<OnboardingPlanRow> {
  const plan = await getOnboardingPlan(organizationId);
  if (!plan) throw notFound('Enterprise onboarding plan not found');
  const milestone = plan.milestones.find((m) => m.key === key);
  if (!milestone) throw notFound(`Milestone not found: ${key}`);
  if (input.status) milestone.status = input.status;
  if (input.due_date !== undefined) milestone.due_date = input.due_date;
  return (await queryOne<OnboardingPlanRow>(
    `UPDATE enterprise_onboarding_plans SET milestones = $2::jsonb, updated_at = now()
     WHERE organization_id = $1 RETURNING ${PLAN_COLUMNS}`,
    [organizationId, JSON.stringify(plan.milestones)],
  )) as OnboardingPlanRow;
}
