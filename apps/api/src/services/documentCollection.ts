import { query, queryOne } from '../db';
import { conflict, notFound } from '../errors';
import { audit } from './auditService';
import { getLoadPaperwork } from './documentMatching';

/**
 * Document collection automation (v0.5.4): turn missing paperwork into
 * tasks with a prepared follow-up message, and track them until the
 * document arrives.
 *
 * Honest limits, stated up front:
 * - No mail provider is wired in this version (`EMAIL_MODE=log`), so
 *   the system never sends anything. Messages are drafts until a human
 *   approves them; the approved message is handed to the office to send
 *   out of band (phone, email, or driver app message).
 * - A task completes automatically when a document of its type matches
 *   the load. The linked discrepancy resolves with it.
 * - Assignees: POD/BOL go to the load's driver, rate confirmations to
 *   the broker, invoices to the office (the office prepares them). When
 *   the load has no driver or broker assigned, the task goes to the
 *   office instead of to nobody.
 */

export type CollectionTaskStatus = 'open' | 'in_progress' | 'waiting' | 'completed' | 'cancelled';

export interface CollectionTaskRow {
  id: string;
  organization_id: string;
  load_id: string;
  discrepancy_id: string | null;
  document_type: 'rate_confirmation' | 'bol' | 'pod' | 'invoice';
  assignee_type: 'driver' | 'broker' | 'office';
  assignee_id: string | null;
  assignee_label: string;
  status: CollectionTaskStatus;
  message_draft: string;
  message_status: 'draft' | 'approved';
  source: 'auto' | 'manual';
  due_at: string;
  created_by: string | null;
  completed_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
}

const TASK_COLUMNS = `id, organization_id, load_id, discrepancy_id, document_type,
  assignee_type, assignee_id, assignee_label, status, message_draft, message_status,
  source, due_at, created_by, completed_by, created_at, updated_at, completed_at`;

const TASK_TYPE_LABEL: Record<string, string> = {
  rate_confirmation: 'rate confirmation',
  bol: 'bill of lading',
  pod: 'proof of delivery',
  invoice: 'invoice',
};

function draftMessage(
  documentType: string,
  loadNumber: string | null,
  assigneeType: string,
  assigneeLabel: string,
  orgName: string,
  loadStatus: string,
): string {
  const loadRef = loadNumber ? `load ${loadNumber}` : 'this load';
  const firstName = assigneeLabel.split(' ')[0] ?? assigneeLabel;
  switch (documentType) {
    case 'pod':
      return assigneeType === 'driver'
        ? `Hi ${firstName}, we're still missing the signed proof of delivery for ${loadRef}. Could you send a photo of the signed POD, or upload it in the driver app, when you get a chance? Thanks, ${orgName} dispatch.`
        : `Follow up with the driver for the signed proof of delivery for ${loadRef}. No driver is assigned to this load.`;
    case 'bol':
      return assigneeType === 'driver'
        ? `Hi ${firstName}, we're missing the bill of lading for ${loadRef}. Could you send a photo of it when you get a chance? Thanks, ${orgName} dispatch.`
        : `Follow up with the driver for the bill of lading for ${loadRef}. No driver is assigned to this load.`;
    case 'rate_confirmation':
      return assigneeType === 'broker'
        ? `Hi ${firstName}, could you resend the rate confirmation for ${loadRef}? We don't have it on file yet. Thanks, ${orgName}.`
        : `Follow up with the broker for the rate confirmation for ${loadRef}. No broker is assigned to this load.`;
    case 'invoice':
      return `Prepare the invoice for ${loadRef}. The load is ${loadStatus} and the invoice is required before billing.`;
    default:
      return `Follow up on the missing ${TASK_TYPE_LABEL[documentType] ?? documentType} for ${loadRef}.`;
  }
}

interface LoadAssigneeRow {
  id: string;
  load_number: string | null;
  status: string;
  driver_id: string | null;
  broker_id: string | null;
  driver_name: string | null;
  broker_name: string | null;
}

async function resolveAssignee(
  organizationId: string,
  loadId: string,
  documentType: string,
): Promise<{ type: 'driver' | 'broker' | 'office'; id: string | null; label: string }> {
  const load = await queryOne<LoadAssigneeRow>(
    `SELECT l.id, l.load_number, l.status, l.driver_id, l.broker_id,
            TRIM(d.first_name || ' ' || COALESCE(d.last_name, '')) AS driver_name,
            b.name AS broker_name
     FROM loads l
     LEFT JOIN drivers d ON d.id = l.driver_id AND d.organization_id = l.organization_id
     LEFT JOIN brokers b ON b.id = l.broker_id AND b.organization_id = l.organization_id
     WHERE l.organization_id = $1 AND l.id = $2 AND l.deleted_at IS NULL`,
    [organizationId, loadId],
  );
  if (!load) throw notFound('Load not found');
  if (documentType === 'pod' || documentType === 'bol') {
    if (load.driver_id) {
      return { type: 'driver', id: load.driver_id, label: load.driver_name ?? 'Driver' };
    }
    return { type: 'office', id: null, label: 'Office' };
  }
  if (documentType === 'rate_confirmation') {
    if (load.broker_id) {
      return { type: 'broker', id: load.broker_id, label: load.broker_name ?? 'Broker' };
    }
    return { type: 'office', id: null, label: 'Office' };
  }
  return { type: 'office', id: null, label: 'Office' };
}

/**
 * Generate one task per required-but-missing document on the load.
 * Re-running is safe: an open task for the same load + type is returned
 * as existing, never duplicated.
 */
export async function generateCollectionTasks(
  organizationId: string,
  loadId: string,
  userId: string | null,
): Promise<{ created: CollectionTaskRow[]; existing: CollectionTaskRow[] }> {
  const paperwork = await getLoadPaperwork(organizationId, loadId);
  const org = await queryOne<{ name: string }>(`SELECT name FROM organizations WHERE id = $1`, [
    organizationId,
  ]);
  const orgName = org?.name ?? 'TruckingOps';
  const created: CollectionTaskRow[] = [];
  const existing: CollectionTaskRow[] = [];
  for (const item of paperwork.items) {
    if (!item.required || item.satisfied) continue;
    const open = await queryOne<CollectionTaskRow>(
      `SELECT ${TASK_COLUMNS} FROM document_collection_tasks
       WHERE organization_id = $1 AND load_id = $2 AND document_type = $3
         AND status IN ('open', 'in_progress', 'waiting') ORDER BY created_at DESC LIMIT 1`,
      [organizationId, loadId, item.type],
    );
    if (open) {
      existing.push(open);
      continue;
    }
    // Link the task to the discrepancy that flagged this gap, when one
    // is open: missing_pod for POD, incomplete_paperwork for the rest.
    const discrepancy = await queryOne<{ id: string }>(
      `SELECT id FROM document_discrepancies
       WHERE organization_id = $1 AND load_id = $2 AND status = 'open'
         AND ((type = 'missing_pod' AND $3 = 'pod')
           OR (type = 'incomplete_paperwork' AND details ->> 'missing_type' = $3))
       ORDER BY created_at DESC LIMIT 1`,
      [organizationId, loadId, item.type],
    );
    const assignee = await resolveAssignee(organizationId, loadId, item.type);
    const message = draftMessage(
      item.type,
      paperwork.load.load_number,
      assignee.type,
      assignee.label,
      orgName,
      paperwork.load.status,
    );
    const task = await queryOne<CollectionTaskRow>(
      `INSERT INTO document_collection_tasks
         (organization_id, load_id, discrepancy_id, document_type, assignee_type,
          assignee_id, assignee_label, status, message_draft, message_status,
          source, due_at, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', $8, 'draft', 'auto',
               now() + interval '48 hours', $9)
       RETURNING ${TASK_COLUMNS}`,
      [
        organizationId,
        loadId,
        discrepancy?.id ?? null,
        item.type,
        assignee.type,
        assignee.id,
        assignee.label,
        message,
        userId,
      ],
    );
    await audit({
      organization_id: organizationId,
      user_id: userId,
      actor_type: userId ? 'user' : 'system',
      actor_id: userId ?? 'document-collection',
      action: 'document.collection_task_created',
      subject_type: 'document_collection_task',
      subject_id: task!.id,
      details: { load_id: loadId, document_type: item.type, assignee_type: assignee.type },
    });
    created.push(task!);
  }
  return { created, existing };
}

export async function listCollectionTasks(
  organizationId: string,
  filters: { load_id?: string; status?: string; assignee_type?: string },
): Promise<CollectionTaskRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  if (filters.load_id) {
    params.push(filters.load_id);
    conditions.push(`load_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`status = $${params.length}`);
  }
  if (filters.assignee_type) {
    params.push(filters.assignee_type);
    conditions.push(`assignee_type = $${params.length}`);
  }
  return query<CollectionTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM document_collection_tasks
     WHERE ${conditions.join(' AND ')} ORDER BY due_at ASC, created_at DESC`,
    params as never[],
  );
}

export async function getCollectionTaskOr404(
  organizationId: string,
  taskId: string,
): Promise<CollectionTaskRow> {
  const task = await queryOne<CollectionTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM document_collection_tasks
     WHERE organization_id = $1 AND id = $2`,
    [organizationId, taskId],
  );
  if (!task) throw notFound('Collection task not found');
  return task;
}

const ALLOWED_TASK_TRANSITIONS: Record<string, string[]> = {
  open: ['in_progress', 'cancelled'],
  in_progress: ['waiting', 'completed', 'cancelled'],
  waiting: ['in_progress', 'completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

export async function updateCollectionTaskStatus(
  organizationId: string,
  taskId: string,
  status: CollectionTaskStatus,
  userId: string,
): Promise<CollectionTaskRow> {
  const task = await getCollectionTaskOr404(organizationId, taskId);
  const allowed = ALLOWED_TASK_TRANSITIONS[task.status] ?? [];
  if (!allowed.includes(status)) {
    throw conflict(`Cannot move a collection task from '${task.status}' to '${status}'`);
  }
  const updated = await queryOne<CollectionTaskRow>(
    `UPDATE document_collection_tasks
     SET status = $1, completed_by = CASE WHEN $1 = 'completed' THEN $2 ELSE completed_by END,
         completed_at = CASE WHEN $1 = 'completed' THEN now() ELSE completed_at END,
         updated_at = now()
     WHERE organization_id = $3 AND id = $4
     RETURNING ${TASK_COLUMNS}`,
    [status, userId, organizationId, taskId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'document.collection_task_status',
    subject_type: 'document_collection_task',
    subject_id: taskId,
    details: { from: task.status, to: status },
  });
  return updated!;
}

/**
 * Approve the prepared message. Approval is the gate: nothing is sent
 * by the system in this version, and an unapproved draft must never be
 * used. The approved message is handed to the office to send out of
 * band.
 */
export async function approveCollectionMessage(
  organizationId: string,
  taskId: string,
  userId: string,
): Promise<CollectionTaskRow> {
  const task = await getCollectionTaskOr404(organizationId, taskId);
  if (task.message_status === 'approved') {
    throw conflict('This message is already approved');
  }
  if (task.status === 'completed' || task.status === 'cancelled') {
    throw conflict(`Cannot approve a message on a ${task.status} task`);
  }
  const updated = await queryOne<CollectionTaskRow>(
    `UPDATE document_collection_tasks
     SET message_status = 'approved', updated_at = now()
     WHERE organization_id = $1 AND id = $2
     RETURNING ${TASK_COLUMNS}`,
    [organizationId, taskId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'document.collection_message_approved',
    subject_type: 'document_collection_task',
    subject_id: taskId,
    details: { document_type: task.document_type, note: 'no mail provider wired; manual send' },
  });
  return updated!;
}

/**
 * When a document of the task's type matches the load, the task is done:
 * complete open tasks for that load + type and resolve their linked
 * discrepancies. Called from the match route and the pipeline job.
 */
export async function completeTasksForMatchedDocument(
  organizationId: string,
  loadId: string,
  documentType: string,
  userId: string | null,
): Promise<CollectionTaskRow[]> {
  const tasks = await query<CollectionTaskRow>(
    `UPDATE document_collection_tasks
     SET status = 'completed', completed_by = $1, completed_at = now(), updated_at = now()
     WHERE organization_id = $2 AND load_id = $3 AND document_type = $4
       AND status IN ('open', 'in_progress', 'waiting')
     RETURNING ${TASK_COLUMNS}`,
    [userId, organizationId, loadId, documentType],
  );
  for (const task of tasks) {
    if (task.discrepancy_id) {
      await query(
        `UPDATE document_discrepancies SET status = 'resolved', resolved_by = $1, resolved_at = now()
         WHERE organization_id = $2 AND id = $3 AND status = 'open'`,
        [userId, organizationId, task.discrepancy_id],
      );
    }
  }
  return tasks;
}

export interface LoadCollectionSummary {
  load_id: string;
  items: Array<{ type: string; required: boolean; satisfied: boolean; document_ids: string[] }>;
  tasks: CollectionTaskRow[];
  counts: { total: number; open: number; completed: number };
}

export async function getLoadCollectionSummary(
  organizationId: string,
  loadId: string,
): Promise<LoadCollectionSummary> {
  const paperwork = await getLoadPaperwork(organizationId, loadId);
  const tasks = await listCollectionTasks(organizationId, { load_id: loadId });
  const open = tasks.filter((t) => ['open', 'in_progress', 'waiting'].includes(t.status)).length;
  const completed = tasks.filter((t) => t.status === 'completed').length;
  return {
    load_id: loadId,
    items: paperwork.items,
    tasks,
    counts: { total: tasks.length, open, completed },
  };
}
