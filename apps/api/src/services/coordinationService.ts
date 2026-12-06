/**
 * Agent Coordination (v0.8.4).
 *
 * Four mechanisms that keep ten agents from tripping over each other:
 *
 * 1. Shared workflow state — one versioned value per organisation,
 *    subject, and key. Optimistic concurrency: a writer passes the
 *    version it read; a stale version is refused (409) and the
 *    stored value is untouched. Nobody overwrites blind.
 * 2. Agent handoffs — work passed from one agent to another for one
 *    subject, with a visible lifecycle (pending -> accepted ->
 *    completed, or failed). Completed/failed are terminal.
 * 3. Agent tasks with duplicate prevention — the dedupe key is
 *    unique per organisation, so creating the same task twice returns
 *    the existing row instead of a second row. Claiming is atomic
 *    (UPDATE ... WHERE status = 'pending' RETURNING): exactly one
 *    claimer wins, the rest get 409.
 * 4. Exception routing — each exception type maps to a role or a
 *    named user (plus one default route). Routing an exception
 *    assigns it; the route is recorded, not guessed.
 *
 * Recovery: a failed workflow execution is never rewritten. Recovery
 * creates a NEW execution row linked to the failed one via
 * `recovered_from_id`; the original stays failed.
 */
import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

/** Agent-service graph keys — the agents that actually run. */
export const AGENT_KEYS = [
  'load_intake',
  'document_agent',
  'invoice_automation',
  'load_tracking',
  'dispatch_coordination',
  'broker_communication',
  'payment_followup',
  'compliance_monitoring',
  'ops_intelligence',
  'ops_assistant',
] as const;

export type AgentKey = (typeof AGENT_KEYS)[number];

export type SubjectType = 'load' | 'invoice' | 'driver' | 'truck' | 'trailer' | 'broker';

export const SUBJECT_TYPES: SubjectType[] = [
  'load',
  'invoice',
  'driver',
  'truck',
  'trailer',
  'broker',
];

export interface WorkflowStateRow {
  id: string;
  organization_id: string;
  subject_type: SubjectType;
  subject_id: string;
  state_key: string;
  state_value: unknown;
  version: number;
  updated_by: string | null;
  created_at: string;
  updated_at: string;
}

export type HandoffStatus = 'pending' | 'accepted' | 'completed' | 'failed';

export interface HandoffRow {
  id: string;
  organization_id: string;
  from_agent: string;
  to_agent: string;
  subject_type: SubjectType;
  subject_id: string;
  payload: Record<string, unknown>;
  status: HandoffStatus;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type AgentTaskStatus = 'pending' | 'claimed' | 'completed' | 'failed';

export interface AgentTaskRow {
  id: string;
  organization_id: string;
  agent: string;
  subject_type: SubjectType;
  subject_id: string;
  dedupe_key: string;
  payload: Record<string, unknown>;
  status: AgentTaskStatus;
  claimed_by: string | null;
  claimed_at: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ExceptionRouteRow {
  id: string;
  organization_id: string;
  exception_type: string;
  role_id: string | null;
  user_id: string | null;
  role_name: string | null;
  user_email: string | null;
  is_default: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkflowExecutionRow {
  id: string;
  organization_id: string;
  workflow_id: string;
  load_id: string | null;
  invoice_id: string | null;
  status: string;
  current_state: string | null;
  recovered_from_id: string | null;
  started_at: string | null;
  ended_at: string | null;
  created_at: string;
  updated_at: string;
}

const STATE_COLUMNS =
  'id, organization_id, subject_type, subject_id, state_key, state_value, version, updated_by, created_at, updated_at';
const HANDOFF_COLUMNS =
  'id, organization_id, from_agent, to_agent, subject_type, subject_id, payload, status, created_by, created_at, updated_at';
const TASK_COLUMNS =
  'id, organization_id, agent, subject_type, subject_id, dedupe_key, payload, status, claimed_by, claimed_at, created_by, created_at, updated_at';
const ROUTE_COLUMNS =
  'er.id, er.organization_id, er.exception_type, er.role_id, er.user_id, r.name AS role_name, u.email AS user_email, er.is_default, er.created_by, er.created_at, er.updated_at';
const EXECUTION_COLUMNS =
  'id, organization_id, workflow_id, load_id, invoice_id, status, current_state, recovered_from_id, started_at, ended_at, created_at, updated_at';

function isAgentKey(value: string): value is AgentKey {
  return (AGENT_KEYS as readonly string[]).includes(value);
}

function isSubjectType(value: string): value is SubjectType {
  return (SUBJECT_TYPES as readonly string[]).includes(value);
}

/**
 * Set a shared workflow state value. `expectedVersion` is the version
 * the caller read: when given and stale, the write is refused (409)
 * and the stored value is untouched. Without it, the value is set
 * unconditionally and the version increments.
 */
export async function setWorkflowState(
  organizationId: string,
  userId: string,
  subjectType: string,
  subjectId: string,
  stateKey: string,
  stateValue: unknown,
  expectedVersion?: number,
): Promise<WorkflowStateRow> {
  if (!isSubjectType(subjectType)) throw validationError(`Unknown subject type: ${subjectType}`);
  if (!stateKey.trim()) throw validationError('state_key is required');
  if (expectedVersion !== undefined) {
    const updated = await queryOne<WorkflowStateRow>(
      `UPDATE shared_workflow_state
       SET state_value = $1::jsonb, version = version + 1, updated_by = $2, updated_at = now()
       WHERE organization_id = $3 AND subject_type = $4 AND subject_id = $5
         AND state_key = $6 AND version = $7
       RETURNING ${STATE_COLUMNS}`,
      [
        JSON.stringify(stateValue),
        userId,
        organizationId,
        subjectType,
        subjectId,
        stateKey,
        expectedVersion,
      ],
    );
    if (updated) return updated;
    // No row updated: either the key does not exist yet, or the
    // version is stale. Distinguish them — a stale version is a
    // conflict; a missing key is an insert.
    const existing = await queryOne<{ version: number }>(
      `SELECT version FROM shared_workflow_state
       WHERE organization_id = $1 AND subject_type = $2 AND subject_id = $3 AND state_key = $4`,
      [organizationId, subjectType, subjectId, stateKey],
    );
    if (existing) {
      throw conflict(
        `Shared state ${subjectType}/${subjectId}/${stateKey} is at version ${existing.version}, not ${expectedVersion}`,
      );
    }
    const created = await queryOne<WorkflowStateRow>(
      `INSERT INTO shared_workflow_state
         (organization_id, subject_type, subject_id, state_key, state_value, version, updated_by)
       VALUES ($1, $2, $3, $4, $5::jsonb, 1, $6)
       RETURNING ${STATE_COLUMNS}`,
      [organizationId, subjectType, subjectId, stateKey, JSON.stringify(stateValue), userId],
    );
    return created!;
  }
  const row = await queryOne<WorkflowStateRow>(
    `INSERT INTO shared_workflow_state
       (organization_id, subject_type, subject_id, state_key, state_value, version, updated_by)
     VALUES ($1, $2, $3, $4, $5::jsonb, 1, $6)
     ON CONFLICT (organization_id, subject_type, subject_id, state_key)
     DO UPDATE SET state_value = EXCLUDED.state_value, version = shared_workflow_state.version + 1,
       updated_by = EXCLUDED.updated_by, updated_at = now()
     RETURNING ${STATE_COLUMNS}`,
    [organizationId, subjectType, subjectId, stateKey, JSON.stringify(stateValue), userId],
  );
  return row!;
}

export async function getWorkflowState(
  organizationId: string,
  subjectType: string,
  subjectId: string,
  stateKey?: string,
): Promise<WorkflowStateRow[]> {
  const conditions = ['organization_id = $1', 'subject_type = $2', 'subject_id = $3'];
  const params: unknown[] = [organizationId, subjectType, subjectId];
  if (stateKey) {
    conditions.push('state_key = $4');
    params.push(stateKey);
  }
  return query<WorkflowStateRow>(
    `SELECT ${STATE_COLUMNS} FROM shared_workflow_state
     WHERE ${conditions.join(' AND ')} ORDER BY state_key`,
    params,
  );
}

export async function createHandoff(
  organizationId: string,
  userId: string,
  fromAgent: string,
  toAgent: string,
  subjectType: string,
  subjectId: string,
  payload: Record<string, unknown> = {},
): Promise<HandoffRow> {
  if (!isAgentKey(fromAgent)) throw validationError(`Unknown agent: ${fromAgent}`);
  if (!isAgentKey(toAgent)) throw validationError(`Unknown agent: ${toAgent}`);
  if (fromAgent === toAgent) throw validationError('A handoff must go to a different agent');
  if (!isSubjectType(subjectType)) throw validationError(`Unknown subject type: ${subjectType}`);
  const created = await queryOne<HandoffRow>(
    `INSERT INTO agent_handoffs
       (organization_id, from_agent, to_agent, subject_type, subject_id, payload, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     RETURNING ${HANDOFF_COLUMNS}`,
    [organizationId, fromAgent, toAgent, subjectType, subjectId, JSON.stringify(payload), userId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'agent_handoff.create',
    subject_type: 'agent_handoff',
    subject_id: created!.id,
    details: { from_agent: fromAgent, to_agent: toAgent },
  });
  return created!;
}

export async function listHandoffs(
  organizationId: string,
  filters: { status?: string; toAgent?: string; fromAgent?: string } = {},
): Promise<HandoffRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.status) {
    conditions.push(`status = $${params.length + 1}`);
    params.push(filters.status);
  }
  if (filters.toAgent) {
    conditions.push(`to_agent = $${params.length + 1}`);
    params.push(filters.toAgent);
  }
  if (filters.fromAgent) {
    conditions.push(`from_agent = $${params.length + 1}`);
    params.push(filters.fromAgent);
  }
  return query<HandoffRow>(
    `SELECT ${HANDOFF_COLUMNS} FROM agent_handoffs
     WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params,
  );
}

const HANDOFF_TRANSITIONS: Record<HandoffStatus, HandoffStatus[]> = {
  pending: ['accepted', 'failed'],
  accepted: ['completed', 'failed'],
  completed: [],
  failed: [],
};

export async function setHandoffStatus(
  organizationId: string,
  userId: string,
  handoffId: string,
  to: HandoffStatus,
): Promise<HandoffRow> {
  const handoff = await queryOne<HandoffRow>(
    `SELECT ${HANDOFF_COLUMNS} FROM agent_handoffs WHERE id = $1 AND organization_id = $2`,
    [handoffId, organizationId],
  );
  if (!handoff) throw notFound('Handoff not found');
  if (!HANDOFF_TRANSITIONS[handoff.status].includes(to)) {
    throw conflict(`Handoff cannot move from ${handoff.status} to ${to}`);
  }
  const updated = await queryOne<HandoffRow>(
    `UPDATE agent_handoffs SET status = $1, updated_at = now()
     WHERE id = $2 AND organization_id = $3 RETURNING ${HANDOFF_COLUMNS}`,
    [to, handoffId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'agent_handoff.status',
    subject_type: 'agent_handoff',
    subject_id: handoffId,
    details: { from_status: handoff.status, to_status: to },
  });
  return updated!;
}

/**
 * Create an agent task. The dedupe key is unique per organisation:
 * creating the same key twice returns the existing task (created =
 * false) instead of a second row. That is the duplicate prevention —
 * two agents racing to create the same work end up with one task.
 */
export async function createAgentTask(
  organizationId: string,
  userId: string,
  agent: string,
  subjectType: string,
  subjectId: string,
  dedupeKey: string,
  payload: Record<string, unknown> = {},
): Promise<{ task: AgentTaskRow; created: boolean }> {
  if (!isAgentKey(agent)) throw validationError(`Unknown agent: ${agent}`);
  if (!isSubjectType(subjectType)) throw validationError(`Unknown subject type: ${subjectType}`);
  if (!dedupeKey.trim()) throw validationError('dedupe_key is required');
  const created = await queryOne<AgentTaskRow>(
    `INSERT INTO agent_tasks
       (organization_id, agent, subject_type, subject_id, dedupe_key, payload, created_by)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)
     ON CONFLICT (organization_id, dedupe_key) DO NOTHING
     RETURNING ${TASK_COLUMNS}`,
    [organizationId, agent, subjectType, subjectId, dedupeKey, JSON.stringify(payload), userId],
  );
  if (created) return { task: created, created: true };
  const existing = await queryOne<AgentTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM agent_tasks WHERE organization_id = $1 AND dedupe_key = $2`,
    [organizationId, dedupeKey],
  );
  return { task: existing!, created: false };
}

export async function listAgentTasks(
  organizationId: string,
  filters: { status?: string; agent?: string } = {},
): Promise<AgentTaskRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.status) {
    conditions.push(`status = $${params.length + 1}`);
    params.push(filters.status);
  }
  if (filters.agent) {
    conditions.push(`agent = $${params.length + 1}`);
    params.push(filters.agent);
  }
  return query<AgentTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM agent_tasks
     WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params,
  );
}

/**
 * Claim a task atomically: exactly one claimer wins. The UPDATE only
 * touches a pending row, so a second claimer finds nothing and gets
 * 409 instead of a second claim.
 */
export async function claimAgentTask(
  organizationId: string,
  userId: string,
  taskId: string,
): Promise<AgentTaskRow> {
  const claimed = await queryOne<AgentTaskRow>(
    `UPDATE agent_tasks
     SET status = 'claimed', claimed_by = $1, claimed_at = now(), updated_at = now()
     WHERE id = $2 AND organization_id = $3 AND status = 'pending'
     RETURNING ${TASK_COLUMNS}`,
    [userId, taskId, organizationId],
  );
  if (!claimed) {
    const existing = await queryOne<{ status: string }>(
      `SELECT status FROM agent_tasks WHERE id = $1 AND organization_id = $2`,
      [taskId, organizationId],
    );
    if (!existing) throw notFound('Agent task not found');
    throw conflict(`Agent task is ${existing.status}, not pending — it cannot be claimed`);
  }
  return claimed;
}

const TASK_TRANSITIONS: Record<AgentTaskStatus, AgentTaskStatus[]> = {
  pending: [],
  claimed: ['completed', 'failed'],
  completed: [],
  failed: [],
};

export async function setAgentTaskStatus(
  organizationId: string,
  userId: string,
  taskId: string,
  to: AgentTaskStatus,
): Promise<AgentTaskRow> {
  const task = await queryOne<AgentTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM agent_tasks WHERE id = $1 AND organization_id = $2`,
    [taskId, organizationId],
  );
  if (!task) throw notFound('Agent task not found');
  if (!TASK_TRANSITIONS[task.status].includes(to)) {
    throw conflict(`Agent task cannot move from ${task.status} to ${to}`);
  }
  const updated = await queryOne<AgentTaskRow>(
    `UPDATE agent_tasks SET status = $1, updated_at = now()
     WHERE id = $2 AND organization_id = $3 RETURNING ${TASK_COLUMNS}`,
    [to, taskId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'agent_task.status',
    subject_type: 'agent_task',
    subject_id: taskId,
    details: { from_status: task.status, to_status: to },
  });
  return updated!;
}

const ROUTE_JOIN = `FROM exception_routes er
  LEFT JOIN roles r ON r.id = er.role_id
  LEFT JOIN users u ON u.id = er.user_id`;

export async function setExceptionRoute(
  organizationId: string,
  userId: string,
  exceptionType: string,
  target: { roleId?: string; userId?: string },
  isDefault = false,
): Promise<ExceptionRouteRow> {
  if (!exceptionType.trim()) throw validationError('exception_type is required');
  if (!target.roleId && !target.userId) {
    throw validationError('An exception route needs a role or a user');
  }
  if (target.roleId) {
    const role = await queryOne<{ id: string }>(`SELECT id FROM roles WHERE id = $1`, [
      target.roleId,
    ]);
    if (!role) throw validationError(`Unknown role: ${target.roleId}`);
  }
  if (target.userId) {
    const user = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [target.userId, organizationId],
    );
    if (!user) throw validationError('Route user must exist in this organization');
  }
  if (isDefault) {
    await query(
      `UPDATE exception_routes SET is_default = false WHERE organization_id = $1 AND is_default`,
      [organizationId],
    );
  }
  const inserted = await queryOne<{ id: string }>(
    `INSERT INTO exception_routes
       (organization_id, exception_type, role_id, user_id, is_default, created_by)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (organization_id, exception_type)
     DO UPDATE SET role_id = EXCLUDED.role_id, user_id = EXCLUDED.user_id,
       is_default = EXCLUDED.is_default, updated_at = now()
     RETURNING id`,
    [
      organizationId,
      exceptionType,
      target.roleId ?? null,
      target.userId ?? null,
      isDefault,
      userId,
    ],
  );
  // Re-select with the role/user join: RETURNING cannot use table aliases.
  return (await queryOne<ExceptionRouteRow>(
    `SELECT ${ROUTE_COLUMNS} ${ROUTE_JOIN} WHERE er.id = $1`,
    [inserted!.id],
  ))!;
}

export async function listExceptionRoutes(organizationId: string): Promise<ExceptionRouteRow[]> {
  return query<ExceptionRouteRow>(
    `SELECT ${ROUTE_COLUMNS} ${ROUTE_JOIN}
     WHERE er.organization_id = $1 ORDER BY er.exception_type`,
    [organizationId],
  );
}

/** Exact type first, then the default route, then nothing. */
export async function resolveExceptionRoute(
  organizationId: string,
  exceptionType: string,
): Promise<ExceptionRouteRow | null> {
  const exact = await queryOne<ExceptionRouteRow>(
    `SELECT ${ROUTE_COLUMNS} ${ROUTE_JOIN}
     WHERE er.organization_id = $1 AND er.exception_type = $2`,
    [organizationId, exceptionType],
  );
  if (exact) return exact;
  return queryOne<ExceptionRouteRow>(
    `SELECT ${ROUTE_COLUMNS} ${ROUTE_JOIN}
     WHERE er.organization_id = $1 AND er.is_default`,
    [organizationId],
  );
}

/**
 * Route an exception: resolve its route and assign it. A role route
 * assigns the first active user holding that role; a user route
 * assigns that user directly. Returns the exception and the route
 * used (or null when no route exists — the exception stays open and
 * unassigned, which is honest, not a silent default).
 */
export async function routeException(
  organizationId: string,
  userId: string,
  exceptionId: string,
): Promise<{
  exception: { id: string; type: string; assigned_to: string | null };
  route: ExceptionRouteRow | null;
}> {
  const exception = await queryOne<{ id: string; type: string; assigned_to: string | null }>(
    `SELECT id, type, assigned_to FROM exceptions WHERE id = $1 AND organization_id = $2`,
    [exceptionId, organizationId],
  );
  if (!exception) throw notFound('Exception not found');
  const route = await resolveExceptionRoute(organizationId, exception.type);
  if (!route) return { exception, route: null };
  let assignee: string | null = route.user_id;
  if (!assignee && route.role_id) {
    const holder = await queryOne<{ id: string }>(
      `SELECT id FROM users
       WHERE organization_id = $1 AND role_id = $2 AND status = 'active' AND deleted_at IS NULL
       ORDER BY created_at ASC LIMIT 1`,
      [organizationId, route.role_id],
    );
    assignee = holder?.id ?? null;
  }
  const updated = await queryOne<{ id: string; type: string; assigned_to: string | null }>(
    `UPDATE exceptions SET assigned_to = $1, updated_at = now()
     WHERE id = $2 AND organization_id = $3
     RETURNING id, type, assigned_to`,
    [assignee, exceptionId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'exception.route',
    subject_type: 'exception',
    subject_id: exceptionId,
    details: { exception_type: exception.type, route_id: route.id, assigned_to: assignee },
  });
  return { exception: updated!, route };
}

/**
 * Recover a failed workflow execution: create a NEW execution row for
 * the same workflow (and load/invoice), linked to the failed one. The
 * original stays failed — its history is never rewritten.
 */
export async function recoverWorkflowExecution(
  organizationId: string,
  userId: string,
  executionId: string,
): Promise<WorkflowExecutionRow> {
  const original = await queryOne<WorkflowExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions
     WHERE id = $1 AND organization_id = $2`,
    [executionId, organizationId],
  );
  if (!original) throw notFound('Workflow execution not found');
  if (original.status !== 'failed') {
    throw conflict(`Only a failed execution can be recovered (this one is ${original.status})`);
  }
  const recovered = await queryOne<WorkflowExecutionRow>(
    `INSERT INTO workflow_executions
       (organization_id, workflow_id, load_id, invoice_id, status, current_state,
        recovered_from_id, started_at)
     VALUES ($1, $2, $3, $4, 'running', 'recovered', $5, now())
     RETURNING ${EXECUTION_COLUMNS}`,
    [organizationId, original.workflow_id, original.load_id, original.invoice_id, original.id],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'workflow_execution.recover',
    subject_type: 'workflow_execution',
    subject_id: recovered!.id,
    details: { recovered_from_id: original.id, workflow_id: original.workflow_id },
  });
  return recovered!;
}

export async function listWorkflowExecutions(
  organizationId: string,
  filters: { status?: string } = {},
): Promise<WorkflowExecutionRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.status) {
    conditions.push(`status = $${params.length + 1}`);
    params.push(filters.status);
  }
  return query<WorkflowExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions
     WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`,
    params,
  );
}

export async function getWorkflowExecution(
  organizationId: string,
  executionId: string,
): Promise<(WorkflowExecutionRow & { agent_executions: Array<Record<string, unknown>> }) | null> {
  const execution = await queryOne<WorkflowExecutionRow>(
    `SELECT ${EXECUTION_COLUMNS} FROM workflow_executions
     WHERE id = $1 AND organization_id = $2`,
    [executionId, organizationId],
  );
  if (!execution) return null;
  const agentExecutions = await query<Record<string, unknown>>(
    `SELECT ae.id, a.key AS agent_key, ae.status, ae.thread_id, ae.started_at, ae.ended_at
     FROM agent_executions ae JOIN agents a ON a.id = ae.agent_id
     WHERE ae.workflow_execution_id = $1 AND ae.organization_id = $2
     ORDER BY ae.created_at ASC`,
    [executionId, organizationId],
  );
  return { ...execution, agent_executions: agentExecutions };
}
