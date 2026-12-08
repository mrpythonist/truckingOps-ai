import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';

/* ------------------------------------------------------------------ */
/* v1.4.0 Voice and Communication Operations                           */
/* ------------------------------------------------------------------ */

/**
 * Approved voice workflows and call records. This is record-keeping,
 * not a telephony integration: there is no live voice provider, no
 * phone numbers, and the platform places no calls. The compliance
 * rule is enforced here: a call summary may only be stored when
 * consent was recorded (consent_method verbal or written). A call
 * without consent can still be recorded — outcome and duration — but
 * never with a summary of what was said.
 */

export type VoiceWorkflowPurpose = 'driver_call' | 'broker_call' | 'general';
export type VoiceWorkflowStatus = 'draft' | 'approved' | 'retired';

export interface VoiceWorkflowRow {
  id: string;
  key: string;
  name: string;
  purpose: VoiceWorkflowPurpose;
  script: Record<string, unknown>;
  guardrails: string | null;
  status: VoiceWorkflowStatus;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export type CallOutcome =
  | 'resolved'
  | 'follow_up'
  | 'escalated'
  | 'no_answer'
  | 'voicemail'
  | 'other';

export interface VoiceCallRow {
  id: string;
  organization_id: string;
  workflow_id: string | null;
  workflow_key: string | null;
  direction: 'inbound' | 'outbound';
  party_type: 'driver' | 'broker' | 'other';
  party_name: string;
  phone: string;
  consent_recorded: boolean;
  consent_method: 'verbal' | 'written' | 'none';
  summary: string | null;
  outcome: CallOutcome;
  duration_seconds: number | null;
  load_id: string | null;
  recorded_by: string | null;
  created_at: string;
  updated_at: string;
}

const WORKFLOW_COLUMNS =
  'id, key, name, purpose, script, guardrails, status, approved_by, approved_at, created_at, updated_at';

const CALL_COLUMNS =
  'c.id, c.organization_id, c.workflow_id, w.key AS workflow_key, c.direction, c.party_type, c.party_name, c.phone, c.consent_recorded, c.consent_method, c.summary, c.outcome, c.duration_seconds, c.load_id, c.recorded_by, c.created_at, c.updated_at';

const KEY_RE = /^[a-z0-9][a-z0-9\-]{0,63}$/;
const PHONE_RE = /^\+?[0-9\s\-()]{7,20}$/;
const PURPOSES: VoiceWorkflowPurpose[] = ['driver_call', 'broker_call', 'general'];
const OUTCOMES: CallOutcome[] = [
  'resolved',
  'follow_up',
  'escalated',
  'no_answer',
  'voicemail',
  'other',
];

function checkConsent(input: {
  summary?: string | null;
  consent_recorded: boolean;
  consent_method: 'verbal' | 'written' | 'none';
}): void {
  if (input.summary && !input.consent_recorded) {
    throw validationError(
      'A call summary requires recorded consent (consent_recorded must be true)',
    );
  }
  if (input.consent_recorded && input.consent_method === 'none') {
    throw validationError(
      'consent_recorded is true but consent_method is none — record how consent was given',
    );
  }
  if (!input.consent_recorded && input.consent_method !== 'none') {
    throw validationError(
      'consent_method is set but consent_recorded is false — the two must agree',
    );
  }
}

export async function createWorkflow(
  input: {
    key: string;
    name: string;
    purpose: VoiceWorkflowPurpose;
    script?: Record<string, unknown>;
    guardrails?: string | null;
  },
): Promise<VoiceWorkflowRow> {
  if (!KEY_RE.test(input.key)) {
    throw validationError('key must be lowercase letters, digits and hyphens');
  }
  if (!PURPOSES.includes(input.purpose)) {
    throw validationError(`purpose must be one of: ${PURPOSES.join(', ')}`);
  }
  if (input.name.trim().length === 0 || input.name.length > 200) {
    throw validationError('name is required and at most 200 characters');
  }
  const existing = await queryOne<{ id: string }>(
    `SELECT id FROM voice_workflows WHERE key = $1`,
    [input.key],
  );
  if (existing) throw conflict(`A voice workflow with key '${input.key}' already exists`);
  return (await queryOne<VoiceWorkflowRow>(
    `INSERT INTO voice_workflows (key, name, purpose, script, guardrails)
     VALUES ($1, $2, $3, $4::jsonb, $5) RETURNING ${WORKFLOW_COLUMNS}`,
    [
      input.key,
      input.name.trim(),
      input.purpose,
      JSON.stringify(input.script ?? {}),
      input.guardrails ?? null,
    ],
  )) as VoiceWorkflowRow;
}

export async function listWorkflows(status?: VoiceWorkflowStatus): Promise<VoiceWorkflowRow[]> {
  if (status) {
    return query<VoiceWorkflowRow>(
      `SELECT ${WORKFLOW_COLUMNS} FROM voice_workflows WHERE status = $1 ORDER BY key`,
      [status],
    );
  }
  return query<VoiceWorkflowRow>(
    `SELECT ${WORKFLOW_COLUMNS} FROM voice_workflows ORDER BY key`,
  );
}

export async function getWorkflow(id: string): Promise<VoiceWorkflowRow | null> {
  return queryOne<VoiceWorkflowRow>(
    `SELECT ${WORKFLOW_COLUMNS} FROM voice_workflows WHERE id = $1`,
    [id],
  );
}

export async function approveWorkflow(id: string, adminId: string): Promise<VoiceWorkflowRow> {
  const workflow = await getWorkflow(id);
  if (!workflow) throw notFound('Voice workflow not found');
  if (workflow.status !== 'draft') {
    throw conflict(`Only a draft workflow can be approved (current status: ${workflow.status})`);
  }
  return (await queryOne<VoiceWorkflowRow>(
    `UPDATE voice_workflows
     SET status = 'approved', approved_by = $2, approved_at = now(), updated_at = now()
     WHERE id = $1 RETURNING ${WORKFLOW_COLUMNS}`,
    [id, adminId],
  )) as VoiceWorkflowRow;
}

export async function retireWorkflow(id: string, adminId: string): Promise<VoiceWorkflowRow> {
  const workflow = await getWorkflow(id);
  if (!workflow) throw notFound('Voice workflow not found');
  if (workflow.status !== 'approved') {
    throw conflict(`Only an approved workflow can be retired (current status: ${workflow.status})`);
  }
  return (await queryOne<VoiceWorkflowRow>(
    `UPDATE voice_workflows
     SET status = 'retired', approved_by = $2, updated_at = now()
     WHERE id = $1 RETURNING ${WORKFLOW_COLUMNS}`,
    [id, adminId],
  )) as VoiceWorkflowRow;
}

export async function recordCall(
  organizationId: string,
  userId: string,
  input: {
    workflow_id?: string | null;
    direction: 'inbound' | 'outbound';
    party_type: 'driver' | 'broker' | 'other';
    party_name: string;
    phone: string;
    consent_recorded?: boolean;
    consent_method?: 'verbal' | 'written' | 'none';
    summary?: string | null;
    outcome: CallOutcome;
    duration_seconds?: number | null;
    load_id?: string | null;
  },
): Promise<VoiceCallRow> {
  const consentRecorded = input.consent_recorded ?? false;
  const consentMethod = input.consent_method ?? 'none';
  checkConsent({ summary: input.summary ?? null, consent_recorded: consentRecorded, consent_method: consentMethod });
  if (!PHONE_RE.test(input.phone)) {
    throw validationError('phone must be a dialable number (digits, spaces, hyphens, optional leading +)');
  }
  if (input.party_name.trim().length === 0 || input.party_name.length > 200) {
    throw validationError('party_name is required and at most 200 characters');
  }
  if (!OUTCOMES.includes(input.outcome)) {
    throw validationError(`outcome must be one of: ${OUTCOMES.join(', ')}`);
  }
  if (input.duration_seconds !== undefined && input.duration_seconds !== null && input.duration_seconds < 0) {
    throw validationError('duration_seconds must not be negative');
  }
  if (input.workflow_id) {
    const workflow = await getWorkflow(input.workflow_id);
    if (!workflow) throw notFound('Voice workflow not found');
    if (workflow.status !== 'approved') {
      throw conflict(
        `Only an approved workflow can be used for calls (current status: ${workflow.status})`,
      );
    }
  }
  if (input.load_id) {
    const load = await queryOne<{ id: string }>(
      `SELECT id FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [input.load_id, organizationId],
    );
    if (!load) throw notFound('Load not found');
  }
  const row = await queryOne<{ id: string }>(
    `INSERT INTO voice_calls
       (organization_id, workflow_id, direction, party_type, party_name, phone,
        consent_recorded, consent_method, summary, outcome, duration_seconds, load_id, recorded_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
     RETURNING id`,
    [
      organizationId,
      input.workflow_id ?? null,
      input.direction,
      input.party_type,
      input.party_name.trim(),
      input.phone.trim(),
      consentRecorded,
      consentMethod,
      input.summary ?? null,
      input.outcome,
      input.duration_seconds ?? null,
      input.load_id ?? null,
      userId,
    ],
  );
  return (await getCall(organizationId, row!.id)) as VoiceCallRow;
}

export async function getCall(
  organizationId: string,
  callId: string,
): Promise<VoiceCallRow | null> {
  return queryOne<VoiceCallRow>(
    `SELECT ${CALL_COLUMNS} FROM voice_calls c
     LEFT JOIN voice_workflows w ON w.id = c.workflow_id
     WHERE c.id = $1 AND c.organization_id = $2`,
    [callId, organizationId],
  );
}

export async function listCalls(
  organizationId: string,
  filters: { outcome?: CallOutcome; party_type?: string; load_id?: string; limit?: number },
): Promise<VoiceCallRow[]> {
  const conditions = ['c.organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.outcome) {
    params.push(filters.outcome);
    conditions.push(`c.outcome = $${params.length}`);
  }
  if (filters.party_type) {
    params.push(filters.party_type);
    conditions.push(`c.party_type = $${params.length}`);
  }
  if (filters.load_id) {
    params.push(filters.load_id);
    conditions.push(`c.load_id = $${params.length}`);
  }
  params.push(filters.limit ?? 25);
  return query<VoiceCallRow>(
    `SELECT ${CALL_COLUMNS} FROM voice_calls c
     LEFT JOIN voice_workflows w ON w.id = c.workflow_id
     WHERE ${conditions.join(' AND ')}
     ORDER BY c.created_at DESC LIMIT $${params.length}`,
    params as never[],
  );
}

export async function updateCall(
  organizationId: string,
  callId: string,
  input: { summary?: string | null; outcome?: CallOutcome; duration_seconds?: number | null },
): Promise<VoiceCallRow> {
  const existing = await getCall(organizationId, callId);
  if (!existing) throw notFound('Voice call not found');
  if (input.outcome && !OUTCOMES.includes(input.outcome)) {
    throw validationError(`outcome must be one of: ${OUTCOMES.join(', ')}`);
  }
  if (input.summary !== undefined) {
    checkConsent({
      summary: input.summary,
      consent_recorded: existing.consent_recorded,
      consent_method: existing.consent_method,
    });
  }
  if (
    input.duration_seconds !== undefined &&
    input.duration_seconds !== null &&
    input.duration_seconds < 0
  ) {
    throw validationError('duration_seconds must not be negative');
  }
  return (await queryOne<VoiceCallRow>(
    `UPDATE voice_calls
     SET summary = COALESCE($3, summary),
         outcome = COALESCE($4, outcome),
         duration_seconds = COALESCE($5, duration_seconds),
         updated_at = now()
     WHERE id = $1 AND organization_id = $2
     RETURNING id, organization_id, workflow_id,
       (SELECT key FROM voice_workflows WHERE id = voice_calls.workflow_id) AS workflow_key,
       direction, party_type, party_name, phone, consent_recorded, consent_method,
       summary, outcome, duration_seconds, load_id, recorded_by, created_at, updated_at`,
    [
      callId,
      organizationId,
      input.summary ?? null,
      input.outcome ?? null,
      input.duration_seconds ?? null,
    ],
  )) as VoiceCallRow;
}

export interface OutcomeSummary {
  total_calls: number;
  by_outcome: Array<{ outcome: CallOutcome; count: number }>;
  by_party_type: Array<{ party_type: string; count: number }>;
  with_consent: number;
  with_summary: number;
  /** Calls whose outcome is 'escalated'. There is no separate open/closed state for escalations. */
  escalated_count: number;
}

/** Outcome tracking from real call records; an org with no calls sees zeros. */
export async function getOutcomeSummary(organizationId: string): Promise<OutcomeSummary> {
  const byOutcome = await query<{ outcome: CallOutcome; count: string }>(
    `SELECT outcome, COUNT(*) AS count FROM voice_calls
     WHERE organization_id = $1 GROUP BY outcome ORDER BY outcome`,
    [organizationId],
  );
  const byParty = await query<{ party_type: string; count: string }>(
    `SELECT party_type, COUNT(*) AS count FROM voice_calls
     WHERE organization_id = $1 GROUP BY party_type ORDER BY party_type`,
    [organizationId],
  );
  const totals = await queryOne<{
    total: string;
    with_consent: string;
    with_summary: string;
    escalated: string;
  }>(
    `SELECT COUNT(*) AS total,
            COUNT(*) FILTER (WHERE consent_recorded) AS with_consent,
            COUNT(*) FILTER (WHERE summary IS NOT NULL) AS with_summary,
            COUNT(*) FILTER (WHERE outcome = 'escalated') AS escalated
     FROM voice_calls WHERE organization_id = $1`,
    [organizationId],
  );
  return {
    total_calls: Number(totals!.total),
    by_outcome: byOutcome.map((r) => ({ outcome: r.outcome, count: Number(r.count) })),
    by_party_type: byParty.map((r) => ({ party_type: r.party_type, count: Number(r.count) })),
    with_consent: Number(totals!.with_consent),
    with_summary: Number(totals!.with_summary),
    escalated_count: Number(totals!.escalated),
  };
}
