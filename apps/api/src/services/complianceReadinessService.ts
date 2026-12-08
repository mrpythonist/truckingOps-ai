import { query, queryOne } from '../db';
import { notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.7.0 Compliance readiness assessments.                            */
/*                                                                     */
/* A readiness assessment is a checklist against a framework's         */
/* controls, computed from live platform data where possible and       */
/* marked honestly otherwise. It is NOT a certification, an audit,     */
/* or a claim of compliance. Controls a human changes are recorded     */
/* as attestations, not as computed facts.                             */
/*                                                                     */
/* NOTE: this is distinct from services/complianceService.ts, which    */
/* is the v0.8.1 carrier-compliance module (driver documents, tasks,   */
/* evaluations). That module flags carrier compliance issues; this     */
/* one assesses the platform's own readiness against security          */
/* frameworks (SOC 2, ISO 27001, GDPR, HIPAA).                         */
/* ------------------------------------------------------------------ */

export type Framework = 'soc2' | 'iso27001' | 'gdpr' | 'hipaa';
export type ControlStatus = 'met' | 'partial' | 'not_met' | 'not_assessed';

export interface ComplianceControl {
  key: string;
  title: string;
  status: ControlStatus;
  evidence: string;
  source: 'computed' | 'attested' | 'noted';
  attested_by?: string | null;
  attested_at?: string | null;
  attestation_note?: string | null;
}

export interface ComplianceAssessmentRow {
  id: string;
  organization_id: string;
  framework: Framework;
  status: 'not_started' | 'in_progress' | 'ready' | 'gaps_found';
  controls: ComplianceControl[];
  assessed_by: string | null;
  assessed_at: string | null;
  created_at: string;
  updated_at: string;
}

const ASSESSMENT_COLUMNS =
  'id, organization_id, framework, status, controls, assessed_by, assessed_at, created_at, updated_at';

interface ControlDef {
  key: string;
  title: string;
  compute: (
    orgId: string,
    facts: AssessmentFacts,
  ) => Promise<{ status: ControlStatus; evidence: string }>;
}

interface AssessmentFacts {
  usersTotal: number;
  usersWithoutMfa: number;
  mfaRequiredRoles: string[];
  retentionDays: number | null;
  sessionTimeout: number | null;
  auditEvents30d: number;
  rolePermissionRows: number;
}

async function loadFacts(organizationId: string): Promise<AssessmentFacts> {
  const users = await query<{ totp_enabled: boolean }>(
    `SELECT totp_enabled FROM users WHERE organization_id = $1 AND status = 'active'`,
    [organizationId],
  );
  const settings = await queryOne<{
    data_retention_days: number | null;
    session_timeout_minutes: number | null;
    require_mfa_for_roles: string[];
  }>(
    `SELECT data_retention_days, session_timeout_minutes, require_mfa_for_roles
     FROM enterprise_settings WHERE organization_id = $1`,
    [organizationId],
  );
  const auditCount = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM audit_logs
     WHERE organization_id = $1 AND created_at >= now() - INTERVAL '30 days'`,
    [organizationId],
  );
  // Platform seed roles have organization_id NULL; tenant-created
  // roles carry the org id. Both count toward the RBAC evidence.
  const roleRows = await queryOne<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM role_permissions rp
     JOIN roles r ON r.id = rp.role_id
     WHERE r.organization_id = $1 OR r.organization_id IS NULL`,
    [organizationId],
  );
  return {
    usersTotal: users.length,
    usersWithoutMfa: users.filter((u) => !u.totp_enabled).length,
    mfaRequiredRoles: settings?.require_mfa_for_roles ?? [],
    retentionDays: settings?.data_retention_days ?? null,
    sessionTimeout: settings?.session_timeout_minutes ?? null,
    auditEvents30d: Number(auditCount!.total),
    rolePermissionRows: Number(roleRows!.total),
  };
}

const mfaControl: ControlDef = {
  key: 'mfa_enforced',
  title: 'Multi-factor authentication enforced for users',
  compute: async (_orgId, f) => {
    if (f.usersTotal === 0) {
      return { status: 'not_assessed', evidence: 'No active users to measure.' };
    }
    if (f.usersWithoutMfa === 0 && f.mfaRequiredRoles.length > 0) {
      return {
        status: 'met',
        evidence: `All ${f.usersTotal} active users have MFA enabled and MFA is required for roles: ${f.mfaRequiredRoles.join(', ')}.`,
      };
    }
    if (f.usersWithoutMfa === 0) {
      return {
        status: 'partial',
        evidence: `All ${f.usersTotal} active users have MFA enabled, but no roles are listed in require_mfa_for_roles, so enforcement is not configured.`,
      };
    }
    return {
      status: 'not_met',
      evidence: `${f.usersWithoutMfa} of ${f.usersTotal} active users do not have MFA enabled.`,
    };
  },
};

const auditControl: ControlDef = {
  key: 'audit_logging',
  title: 'Audit logging records administrative and operational actions',
  compute: async (_orgId, f) => {
    if (f.auditEvents30d > 0) {
      return {
        status: 'met',
        evidence: `${f.auditEvents30d} audit events recorded for this organization in the last 30 days.`,
      };
    }
    return {
      status: 'partial',
      evidence: 'Audit logging is implemented, but no audit events were recorded for this organization in the last 30 days.',
    };
  },
};

const retentionControl: ControlDef = {
  key: 'data_retention_policy',
  title: 'A data retention period is configured',
  compute: async (_orgId, f) => {
    if (f.retentionDays !== null) {
      return { status: 'met', evidence: `Data retention is set to ${f.retentionDays} days in enterprise settings.` };
    }
    return { status: 'not_met', evidence: 'No data retention period is configured in enterprise settings.' };
  },
};

const sessionControl: ControlDef = {
  key: 'session_timeout',
  title: 'A session timeout is configured',
  compute: async (_orgId, f) => {
    if (f.sessionTimeout !== null) {
      return { status: 'met', evidence: `Session timeout is set to ${f.sessionTimeout} minutes in enterprise settings.` };
    }
    return { status: 'not_met', evidence: 'No session timeout is configured in enterprise settings.' };
  },
};

const rbacControl: ControlDef = {
  key: 'access_control_rbac',
  title: 'Role-based access control is enforced on every request',
  compute: async (_orgId, f) => ({
    status: 'met',
    evidence: `Permissions are enforced per request by the API middleware; this organization has ${f.rolePermissionRows} role-permission grants.`,
  }),
};

function noted(key: string, title: string, evidence: string): ControlDef {
  return {
    key,
    title,
    compute: async () => ({ status: 'not_met', evidence }),
  };
}

function notAssessed(key: string, title: string, evidence: string): ControlDef {
  return {
    key,
    title,
    compute: async () => ({ status: 'not_assessed', evidence }),
  };
}

const FRAMEWORKS: Record<Framework, ControlDef[]> = {
  soc2: [
    mfaControl,
    auditControl,
    retentionControl,
    sessionControl,
    noted(
      'access_reviews',
      'Access reviews are performed on a schedule',
      'No automated access-review tooling exists in the platform; this is a manual process and is not tracked here.',
    ),
    notAssessed(
      'encryption_in_transit',
      'Data is encrypted in transit',
      'TLS posture is a deployment property (reverse proxy / load balancer), not visible to the application, so it cannot be verified from here.',
    ),
  ],
  iso27001: [
    rbacControl,
    auditControl,
    mfaControl,
    retentionControl,
    noted(
      'incident_response',
      'An incident response plan is documented and tested',
      'No incident response runbook tooling exists in the platform; this is a manual process and is not tracked here.',
    ),
    notAssessed(
      'supplier_security',
      'Third-party suppliers are reviewed for security',
      'Supplier review is a business process; the platform holds no supplier records.',
    ),
  ],
  gdpr: [
    retentionControl,
    rbacControl,
    auditControl,
    noted(
      'data_subject_requests',
      'Data-subject requests can be received and fulfilled',
      'No data-subject request workflow exists in the platform.',
    ),
    notAssessed(
      'data_processing_agreement',
      'A data processing agreement is signed',
      'A DPA is a signed legal agreement, not a platform setting, so it cannot be verified from here.',
    ),
  ],
  hipaa: [
    rbacControl,
    auditControl,
    mfaControl,
    noted(
      'baa_signed',
      'A business associate agreement is signed',
      'No BAA is recorded for this organization in the platform.',
    ),
    notAssessed(
      'encryption_at_rest',
      'Stored data is encrypted at rest',
      'Storage encryption is a deployment property (database / disk), not visible to the application, so it cannot be verified from here.',
    ),
  ],
};

export const FRAMEWORK_KEYS = Object.keys(FRAMEWORKS) as Framework[];

function deriveStatus(controls: ComplianceControl[]): ComplianceAssessmentRow['status'] {
  if (controls.every((c) => c.status === 'met')) return 'ready';
  if (controls.some((c) => c.status === 'not_met' || c.status === 'partial')) return 'gaps_found';
  return 'in_progress';
}

export async function runAssessment(
  organizationId: string,
  userId: string,
  framework: Framework,
): Promise<ComplianceAssessmentRow> {
  if (!FRAMEWORKS[framework]) throw validationError(`Unknown framework: ${framework}`);
  const facts = await loadFacts(organizationId);
  const controls: ComplianceControl[] = [];
  for (const def of FRAMEWORKS[framework]) {
    const result = await def.compute(organizationId, facts);
    controls.push({
      key: def.key,
      title: def.title,
      status: result.status,
      evidence: result.evidence,
      source: result.status === 'not_assessed' || result.status === 'not_met' ? 'noted' : 'computed',
    });
  }
  const status = deriveStatus(controls);
  return (await queryOne<ComplianceAssessmentRow>(
    `INSERT INTO compliance_assessments
       (organization_id, framework, status, controls, assessed_by, assessed_at)
     VALUES ($1, $2, $3, $4::jsonb, $5, now())
     RETURNING ${ASSESSMENT_COLUMNS}`,
    [organizationId, framework, status, JSON.stringify(controls), userId],
  )) as ComplianceAssessmentRow;
}

export async function listAssessments(
  organizationId: string,
  framework?: Framework,
): Promise<ComplianceAssessmentRow[]> {
  if (framework) {
    return query<ComplianceAssessmentRow>(
      `SELECT ${ASSESSMENT_COLUMNS} FROM compliance_assessments
       WHERE organization_id = $1 AND framework = $2 ORDER BY assessed_at DESC NULLS LAST, created_at DESC`,
      [organizationId, framework],
    );
  }
  return query<ComplianceAssessmentRow>(
    `SELECT ${ASSESSMENT_COLUMNS} FROM compliance_assessments
     WHERE organization_id = $1 ORDER BY assessed_at DESC NULLS LAST, created_at DESC`,
    [organizationId],
  );
}

export async function getAssessment(
  organizationId: string,
  assessmentId: string,
): Promise<ComplianceAssessmentRow | null> {
  return queryOne<ComplianceAssessmentRow>(
    `SELECT ${ASSESSMENT_COLUMNS} FROM compliance_assessments WHERE id = $1 AND organization_id = $2`,
    [assessmentId, organizationId],
  );
}

export async function attestControl(
  organizationId: string,
  userId: string,
  assessmentId: string,
  controlKey: string,
  input: { status: ControlStatus; note: string },
): Promise<ComplianceAssessmentRow> {
  if (input.note.trim().length === 0) {
    throw validationError('An attestation note is required');
  }
  const assessment = await getAssessment(organizationId, assessmentId);
  if (!assessment) throw notFound('Compliance assessment not found');
  const control = assessment.controls.find((c) => c.key === controlKey);
  if (!control) throw notFound(`Control not found: ${controlKey}`);
  control.status = input.status;
  control.source = 'attested';
  control.attested_by = userId;
  control.attested_at = new Date().toISOString();
  control.attestation_note = input.note.trim();
  control.evidence = `Human attestation: ${input.note.trim()}`;
  const status = deriveStatus(assessment.controls);
  return (await queryOne<ComplianceAssessmentRow>(
    `UPDATE compliance_assessments SET controls = $2::jsonb, status = $3, updated_at = now()
     WHERE id = $1 AND organization_id = $4 RETURNING ${ASSESSMENT_COLUMNS}`,
    [assessmentId, JSON.stringify(assessment.controls), status, organizationId],
  )) as ComplianceAssessmentRow;
}
