/**
 * Service Management (v0.9.1).
 *
 * The managed-service side of the platform: one service configuration
 * per customer, a human supervision queue, and SLA tracking.
 *
 * - Configuration defaults come from the subscription plan
 *   (Starter/Growth: shared queue; Professional: priority;
 *   Enterprise: dedicated, with tighter SLA hours up the tiers).
 *   The tenant reads its own config; only a Platform Admin changes it.
 * - Supervision assignments are internal operations work. One open
 *   assignment per subject: creating a second returns the existing
 *   one instead of a duplicate. Status machine:
 *   pending -> assigned -> in_progress -> resolved (pending may also
 *   go straight to in_progress or resolved). Resolved is terminal.
 * - SLA events are facts about the clock. Each subject gets a
 *   response target and a resolution target from the config's SLA
 *   hours counted from the subject's creation time. Recording the
 *   response/resolution time marks the event met (inside target) or
 *   breached (past it); if the clock runs past the target with
 *   nothing recorded, evaluation marks it breached with breached_at
 *   set to the target — the moment the breach happened.
 */
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

export type SupervisionQueue = 'shared' | 'priority' | 'dedicated';
export type AssignmentStatus = 'pending' | 'assigned' | 'in_progress' | 'resolved';
export type SubjectType =
  | 'exception'
  | 'approval'
  | 'support_ticket'
  | 'payment_followup'
  | 'compliance_task'
  | 'load'
  | 'invoice';

export const SUBJECT_TYPES: SubjectType[] = [
  'exception',
  'approval',
  'support_ticket',
  'payment_followup',
  'compliance_task',
  'load',
  'invoice',
];

const PLAN_DEFAULTS: Record<
  string,
  { queue: SupervisionQueue; responseHours: number; resolutionHours: number }
> = {
  starter: { queue: 'shared', responseHours: 24, resolutionHours: 72 },
  growth: { queue: 'shared', responseHours: 8, resolutionHours: 48 },
  professional: { queue: 'priority', responseHours: 4, resolutionHours: 24 },
  enterprise: { queue: 'dedicated', responseHours: 1, resolutionHours: 8 },
};

export interface ServiceConfigRow {
  id: string;
  organization_id: string;
  supervision_queue: SupervisionQueue;
  sla_response_hours: number;
  sla_resolution_hours: number;
  escalation_contact_email: string | null;
  notes: string | null;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssignmentRow {
  id: string;
  organization_id: string;
  subject_type: SubjectType;
  subject_id: string;
  queue: SupervisionQueue;
  assigned_to: string | null;
  assigned_to_email: string | null;
  status: AssignmentStatus;
  notes: string | null;
  created_by: string | null;
  assigned_at: string | null;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SlaEventRow {
  id: string;
  organization_id: string;
  subject_type: SubjectType;
  subject_id: string;
  kind: 'response' | 'resolution';
  target_at: string;
  breached_at: string | null;
  status: 'open' | 'met' | 'breached';
  created_at: string;
  updated_at: string;
}

function isSubjectType(value: string): value is SubjectType {
  return SUBJECT_TYPES.includes(value as SubjectType);
}

async function currentPlan(organizationId: string): Promise<string> {
  const row = await queryOne<{ plan: string }>(
    `SELECT plan FROM subscriptions WHERE organization_id = $1
     ORDER BY created_at DESC LIMIT 1`,
    [organizationId],
  );
  return row?.plan ?? 'starter';
}

export async function getOrCreateConfig(organizationId: string): Promise<ServiceConfigRow> {
  const existing = await queryOne<ServiceConfigRow>(
    `SELECT * FROM service_configs WHERE organization_id = $1`,
    [organizationId],
  );
  if (existing) return existing;
  const defaults = PLAN_DEFAULTS[await currentPlan(organizationId)] ?? PLAN_DEFAULTS.starter;
  const row = await queryOne<ServiceConfigRow>(
    `INSERT INTO service_configs
       (organization_id, supervision_queue, sla_response_hours, sla_resolution_hours)
     VALUES ($1, $2, $3, $4) RETURNING *`,
    [organizationId, defaults.queue, defaults.responseHours, defaults.resolutionHours],
  );
  return row!;
}

export async function updateConfig(
  organizationId: string,
  userId: string,
  patch: {
    supervision_queue?: SupervisionQueue;
    sla_response_hours?: number;
    sla_resolution_hours?: number;
    escalation_contact_email?: string | null;
    notes?: string | null;
  },
): Promise<ServiceConfigRow> {
  const config = await getOrCreateConfig(organizationId);
  if (
    patch.supervision_queue !== undefined &&
    !['shared', 'priority', 'dedicated'].includes(patch.supervision_queue)
  ) {
    throw validationError('supervision_queue must be shared, priority, or dedicated');
  }
  if (patch.sla_response_hours !== undefined && patch.sla_response_hours <= 0)
    throw validationError('sla_response_hours must be positive');
  if (patch.sla_resolution_hours !== undefined && patch.sla_resolution_hours <= 0)
    throw validationError('sla_resolution_hours must be positive');
  const sets: string[] = [];
  const values: unknown[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    values.push(value);
    sets.push(`${key} = $${values.length}`);
  }
  if (sets.length === 0) return config;
  values.push(userId);
  sets.push(`updated_by = $${values.length}`);
  values.push(organizationId);
  const row = await queryOne<ServiceConfigRow>(
    `UPDATE service_configs SET ${sets.join(', ')}, updated_at = now()
     WHERE organization_id = $${values.length} RETURNING *`,
    values,
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'service.config.update',
    subject_type: 'service_config',
    subject_id: config.id,
    details: { changed_fields: Object.keys(patch) },
  });
  return row!;
}

export async function listConfigs(): Promise<ServiceConfigRow[]> {
  return query<ServiceConfigRow>(`SELECT * FROM service_configs ORDER BY created_at ASC`);
}

const ASSIGNMENT_SELECT = `SELECT a.id, a.organization_id, a.subject_type, a.subject_id, a.queue,
    a.assigned_to, u.email AS assigned_to_email, a.status, a.notes, a.created_by,
    a.assigned_at, a.resolved_at, a.created_at, a.updated_at
  FROM supervision_assignments a LEFT JOIN users u ON u.id = a.assigned_to`;

export async function createAssignment(
  organizationId: string,
  userId: string,
  subjectType: string,
  subjectId: string,
  notes?: string,
): Promise<{ assignment: AssignmentRow; created: boolean }> {
  if (!isSubjectType(subjectType)) throw validationError(`Unknown subject type: ${subjectType}`);
  const existing = await queryOne<AssignmentRow>(
    `${ASSIGNMENT_SELECT}
     WHERE a.organization_id = $1 AND a.subject_type = $2 AND a.subject_id = $3
       AND a.status IN ('pending', 'assigned', 'in_progress')`,
    [organizationId, subjectType, subjectId],
  );
  if (existing) return { assignment: existing, created: false };
  const config = await getOrCreateConfig(organizationId);
  const row = await queryOne<AssignmentRow>(
    `INSERT INTO supervision_assignments
       (organization_id, subject_type, subject_id, queue, notes, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, organization_id, subject_type, subject_id, queue, assigned_to,
               status, notes, created_by, assigned_at, resolved_at, created_at, updated_at`,
    [organizationId, subjectType, subjectId, config.supervision_queue, notes ?? null, userId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'service.assignment.create',
    subject_type: 'supervision_assignment',
    subject_id: row!.id,
    details: { subject_type: subjectType, subject_id: subjectId, queue: config.supervision_queue },
  });
  return { assignment: { ...row!, assigned_to_email: null }, created: true };
}

export async function listAssignments(
  organizationId: string | null,
  status?: string,
): Promise<AssignmentRow[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (organizationId) {
    params.push(organizationId);
    conditions.push(`a.organization_id = $${params.length}`);
  }
  if (status) {
    params.push(status);
    conditions.push(`a.status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  return query<AssignmentRow>(`${ASSIGNMENT_SELECT} ${where} ORDER BY a.created_at DESC`, params);
}

const ALLOWED_TRANSITIONS: Record<AssignmentStatus, AssignmentStatus[]> = {
  pending: ['assigned', 'in_progress', 'resolved'],
  assigned: ['in_progress', 'resolved'],
  in_progress: ['resolved'],
  resolved: [],
};

export async function setAssignmentStatus(
  organizationId: string | null,
  userId: string,
  assignmentId: string,
  status: string,
  assignedTo?: string,
): Promise<AssignmentRow> {
  const params: unknown[] = [assignmentId];
  let where = `a.id = $1`;
  if (organizationId) {
    params.push(organizationId);
    where += ` AND a.organization_id = $${params.length}`;
  }
  const row = await queryOne<AssignmentRow>(`${ASSIGNMENT_SELECT} WHERE ${where}`, params);
  if (!row) throw notFound('Supervision assignment not found');
  if (!['pending', 'assigned', 'in_progress', 'resolved'].includes(status))
    throw validationError(`Unknown assignment status: ${status}`);
  const target = status as AssignmentStatus;
  if (!ALLOWED_TRANSITIONS[row.status].includes(target))
    throw conflict(`Cannot move an assignment from ${row.status} to ${target}`);
  let assignee = row.assigned_to;
  if (assignedTo !== undefined) {
    const user = await queryOne<{ id: string; role_name: string }>(
      `SELECT u.id, r.name AS role_name FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [assignedTo],
    );
    if (!user) throw validationError('Assigned user not found');
    if (user.role_name !== 'Platform Admin')
      throw validationError('Supervision assignments go to a Platform Admin');
    assignee = user.id;
  }
  if (target === 'assigned' && !assignee) throw validationError('Assigning requires an assignee');
  const updated = await queryOne<AssignmentRow>(
    `UPDATE supervision_assignments
     SET status = $1, assigned_to = $2,
         assigned_at = CASE WHEN $1 IN ('assigned', 'in_progress') AND assigned_at IS NULL THEN now() ELSE assigned_at END,
         resolved_at = CASE WHEN $1 = 'resolved' THEN now() ELSE resolved_at END,
         updated_at = now()
     WHERE id = $3
     RETURNING id, organization_id, subject_type, subject_id, queue, assigned_to,
               status, notes, created_by, assigned_at, resolved_at, created_at, updated_at`,
    [target, assignee, assignmentId],
  );
  await audit({
    organization_id: row.organization_id,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'service.assignment.update',
    subject_type: 'supervision_assignment',
    subject_id: assignmentId,
    details: { status: target, assigned_to: assignee },
  });
  return { ...updated!, assigned_to_email: row.assigned_to_email };
}

/** Evaluate (or re-evaluate) both SLA events for one subject. */
export async function evaluateSla(
  organizationId: string,
  subjectType: string,
  subjectId: string,
  subjectCreatedAt: Date,
  respondedAt?: Date | null,
  resolvedAt?: Date | null,
  now: Date = new Date(),
): Promise<SlaEventRow[]> {
  if (!isSubjectType(subjectType)) throw validationError(`Unknown subject type: ${subjectType}`);
  const config = await getOrCreateConfig(organizationId);
  const results: SlaEventRow[] = [];
  for (const [kind, hours, actual] of [
    ['response', config.sla_response_hours, respondedAt ?? null],
    ['resolution', config.sla_resolution_hours, resolvedAt ?? null],
  ] as const) {
    const targetAt = new Date(subjectCreatedAt.getTime() + hours * 60 * 60 * 1000);
    let status: SlaEventRow['status'];
    let breachedAt: Date | null = null;
    if (actual) {
      status = actual.getTime() <= targetAt.getTime() ? 'met' : 'breached';
      breachedAt = status === 'breached' ? actual : null;
    } else if (now.getTime() > targetAt.getTime()) {
      status = 'breached';
      breachedAt = targetAt;
    } else {
      status = 'open';
    }
    const row = await queryOne<SlaEventRow>(
      `INSERT INTO sla_events
         (organization_id, subject_type, subject_id, kind, target_at, breached_at, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (organization_id, subject_type, subject_id, kind)
       DO UPDATE SET target_at = EXCLUDED.target_at, breached_at = EXCLUDED.breached_at,
                     status = EXCLUDED.status, updated_at = now()
       RETURNING *`,
      [
        organizationId,
        subjectType,
        subjectId,
        kind,
        targetAt.toISOString(),
        breachedAt?.toISOString() ?? null,
        status,
      ],
    );
    results.push(row!);
  }
  return results;
}

export async function listSlaEvents(
  organizationId: string | null,
  status?: string,
): Promise<SlaEventRow[]> {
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
  return query<SlaEventRow>(`SELECT * FROM sla_events ${where} ORDER BY created_at DESC`, params);
}

export async function getQueueOverview(): Promise<{
  open_by_queue: Record<string, number>;
  open_by_status: Record<string, number>;
  breached_sla: number;
  open_breached_subjects: { subject_type: string; subject_id: string; kind: string }[];
}> {
  const byQueue = await query<{ queue: string; count: string }>(
    `SELECT queue, COUNT(*)::text AS count FROM supervision_assignments
     WHERE status IN ('pending', 'assigned', 'in_progress') GROUP BY queue`,
  );
  const byStatus = await query<{ status: string; count: string }>(
    `SELECT status, COUNT(*)::text AS count FROM supervision_assignments
     WHERE status IN ('pending', 'assigned', 'in_progress') GROUP BY status`,
  );
  const breached = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM sla_events WHERE status = 'breached'`,
  );
  const subjects = await query<{ subject_type: string; subject_id: string; kind: string }>(
    `SELECT subject_type, subject_id, kind FROM sla_events WHERE status = 'breached'
     ORDER BY target_at ASC LIMIT 50`,
  );
  const openByQueue: Record<string, number> = { shared: 0, priority: 0, dedicated: 0 };
  for (const row of byQueue) openByQueue[row.queue] = Number(row.count);
  const openByStatus: Record<string, number> = { pending: 0, assigned: 0, in_progress: 0 };
  for (const row of byStatus) openByStatus[row.status] = Number(row.count);
  return {
    open_by_queue: openByQueue,
    open_by_status: openByStatus,
    breached_sla: Number(breached[0]?.count ?? 0),
    open_breached_subjects: subjects,
  };
}

/** Customer support history: the organisation's tickets with message counts. */
export async function getSupportHistory(
  organizationId: string,
): Promise<Record<string, unknown>[]> {
  return query<Record<string, unknown>>(
    `SELECT t.id, t.subject, t.status, t.priority, t.category, t.created_at, t.updated_at,
            (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS messages
     FROM support_tickets t WHERE t.organization_id = $1 ORDER BY t.created_at DESC`,
    [organizationId],
  );
}
