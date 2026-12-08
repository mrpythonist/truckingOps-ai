import { query, queryOne } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';

/**
 * Compliance Monitoring Agent (v0.8.1, Agent J): driver document
 * tracking, CDL and medical certification reminders, vehicle document
 * monitoring, inspection records, driver qualification file
 * completeness checks, compliance task reminders, audit document
 * preparation, human escalation.
 *
 * FLAG ONLY, NEVER CERTIFY. Evaluation produces flags (expired,
 * expiring soon, missing) with a source, a timestamp, a rule, and a
 * named human owner. It never produces a compliance verdict: no
 * response here says a driver is "compliant", "qualified", or
 * "cleared for dispatch", and no flag ever changes a driver, truck,
 * or load status. A flag creates a compliance task for a human to act
 * on; the task is the traceable artifact, and the evaluation run
 * itself is recorded with its flag summary. The audit pack assembles
 * documents, tasks, and open exceptions for a human auditor — it is a
 * preparation aid, not a certification.
 *
 * Rules (mirrored in apps/agents/compliance_agent/rules.py):
 * - EXPIRING_SOON_DAYS (30): an expiry within 30 days is
 *   expiring_soon; past expiry is expired. An expiry the platform
 *   does not have is missing — never assumed present.
 * - Driver CDL and medical certificate come from the drivers table
 *   (cdl_number/cdl_expiry, medical_cert_expiry). A driver with no
 *   CDL number on file is a missing flag, not a pass.
 * - Truck registration, insurance, and annual inspection, and
 *   trailer annual inspection, come only from compliance_documents
 *   rows. An absent row is a missing flag — the platform cannot know
 *   about a document nobody recorded.
 * - Re-running an evaluation never duplicates an open task for the
 *   same subject and kind (partial unique index + a pre-check).
 * - A missing flag carries no due date: inventing one would be worse
 *   than leaving it blank. Expiry-based flags use the real expiry
 *   date as the task due date.
 */

export const EXPIRING_SOON_DAYS = 30;

export type DocumentKind =
  | 'cdl'
  | 'medical_certificate'
  | 'drug_test'
  | 'vehicle_registration'
  | 'vehicle_insurance'
  | 'annual_inspection'
  | 'other';

export type TaskKind =
  | 'cdl_renewal'
  | 'medical_renewal'
  | 'drug_test'
  | 'registration_renewal'
  | 'insurance_renewal'
  | 'inspection_due'
  | 'dqf_review'
  | 'audit_preparation';

export type TaskStatus = 'open' | 'in_progress' | 'done' | 'dismissed';
export type FlagState = 'expired' | 'expiring_soon' | 'missing' | 'valid';

export interface ComplianceDocumentRow {
  id: string;
  organization_id: string;
  driver_id: string | null;
  truck_id: string | null;
  trailer_id: string | null;
  kind: DocumentKind;
  document_number: string | null;
  issued_date: string | null;
  expiry_date: string | null;
  source: 'manual' | 'upload';
  document_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ComplianceTaskRow {
  id: string;
  organization_id: string;
  driver_id: string | null;
  truck_id: string | null;
  trailer_id: string | null;
  compliance_document_id: string | null;
  kind: TaskKind;
  title: string;
  detail: Record<string, unknown>;
  owner_id: string | null;
  due_date: string | null;
  status: TaskStatus;
  source: 'evaluation' | 'manual';
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface ComplianceEvaluationRow {
  id: string;
  organization_id: string;
  evaluated_by: string | null;
  drivers_checked: number;
  trucks_checked: number;
  trailers_checked: number;
  flags: ComplianceFlag[];
  tasks_created: number;
  tasks_existing: number;
  evaluated_at: string;
}

export interface ComplianceFlag {
  subject_type: 'driver' | 'truck' | 'trailer';
  subject_id: string;
  subject_name: string;
  kind: DocumentKind;
  state: Exclude<FlagState, 'valid'>;
  expiry_date: string | null;
  days_until_expiry: number | null;
  rule: string;
  source: string;
  evaluated_at: string;
  owner_id: string | null;
}

const DOCUMENT_COLUMNS = `id, organization_id, driver_id, truck_id, trailer_id,
  kind, document_number, issued_date, expiry_date, source, document_id,
  created_by, created_at, updated_at`;

const TASK_COLUMNS = `id, organization_id, driver_id, truck_id, trailer_id,
  compliance_document_id, kind, title, detail, owner_id, due_date, status,
  source, created_by, created_at, updated_at`;

const EVALUATION_COLUMNS = `id, organization_id, evaluated_by, drivers_checked,
  trucks_checked, trailers_checked, flags, tasks_created, tasks_existing, evaluated_at`;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function daysBetween(fromDate: string, toDate: string): number {
  const from = new Date(`${fromDate}T00:00:00Z`).getTime();
  const to = new Date(`${toDate}T00:00:00Z`).getTime();
  return Math.floor((to - from) / 86_400_000);
}

/**
 * pg returns DATE columns as JS Date objects, which JSON-serialise as
 * full timestamps. Normalise them to YYYY-MM-DD (the dispatch service
 * hit the same issue in v0.7.2).
 */
function dateString(value: unknown): string | null {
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

function serializeDocument(row: ComplianceDocumentRow): ComplianceDocumentRow {
  return {
    ...row,
    issued_date: dateString(row.issued_date),
    expiry_date: dateString(row.expiry_date),
  };
}

function serializeTask(row: ComplianceTaskRow): ComplianceTaskRow {
  return { ...row, due_date: dateString(row.due_date) };
}

/** Expiry classification. Mirrors rules.py classify_expiry(). */
export function classifyExpiry(
  expiryDate: string | null,
  today: string = todayUtc(),
): { state: FlagState; daysUntilExpiry: number | null } {
  if (!expiryDate) return { state: 'missing', daysUntilExpiry: null };
  const days = daysBetween(today, expiryDate);
  if (days < 0) return { state: 'expired', daysUntilExpiry: days };
  if (days <= EXPIRING_SOON_DAYS) return { state: 'expiring_soon', daysUntilExpiry: days };
  return { state: 'valid', daysUntilExpiry: days };
}

const TASK_KIND_FOR_DOCUMENT: Record<DocumentKind, TaskKind> = {
  cdl: 'cdl_renewal',
  medical_certificate: 'medical_renewal',
  drug_test: 'drug_test',
  vehicle_registration: 'registration_renewal',
  vehicle_insurance: 'insurance_renewal',
  annual_inspection: 'inspection_due',
  other: 'dqf_review',
};

const FLAG_TITLE: Record<string, string> = {
  cdl: 'CDL renewal needed',
  medical_certificate: 'Medical certificate renewal needed',
  drug_test: 'Drug test document needed',
  vehicle_registration: 'Vehicle registration renewal needed',
  vehicle_insurance: 'Vehicle insurance renewal needed',
  annual_inspection: 'Annual inspection due',
  other: 'Compliance document review needed',
};

/** The named human owner for compliance work: first active Safety user, else the caller. */
async function resolveOwnerId(organizationId: string, fallbackUserId: string): Promise<string> {
  const safety = await queryOne<{ id: string }>(
    `SELECT id FROM users
     WHERE organization_id = $1 AND role_id = '00000000-0000-0000-0000-000000000004'
       AND status = 'active' AND deleted_at IS NULL
     ORDER BY created_at ASC LIMIT 1`,
    [organizationId],
  );
  return safety?.id ?? fallbackUserId;
}

export async function createDocument(
  organizationId: string,
  userId: string,
  input: {
    driver_id?: string | null;
    truck_id?: string | null;
    trailer_id?: string | null;
    kind: DocumentKind;
    document_number?: string | null;
    issued_date?: string | null;
    expiry_date?: string | null;
    document_id?: string | null;
  },
): Promise<ComplianceDocumentRow> {
  const subjects = [input.driver_id, input.truck_id, input.trailer_id].filter(Boolean);
  if (subjects.length !== 1) {
    throw validationError(
      'A compliance document belongs to exactly one driver, truck, or trailer.',
    );
  }
  // The subject must exist in this organization.
  const table = input.driver_id ? 'drivers' : input.truck_id ? 'trucks' : 'trailers';
  const subjectId = subjects[0] as string;
  const found = await queryOne<{ id: string }>(
    `SELECT id FROM ${table} WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [subjectId, organizationId],
  );
  if (!found) throw notFound(`${table.slice(0, -1)} not found`);
  const created = await queryOne<ComplianceDocumentRow>(
    `INSERT INTO compliance_documents
       (organization_id, driver_id, truck_id, trailer_id, kind, document_number,
        issued_date, expiry_date, source, document_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'manual', $9, $10)
     RETURNING ${DOCUMENT_COLUMNS}`,
    [
      organizationId,
      input.driver_id ?? null,
      input.truck_id ?? null,
      input.trailer_id ?? null,
      input.kind,
      input.document_number ?? null,
      input.issued_date ?? null,
      input.expiry_date ?? null,
      input.document_id ?? null,
      userId,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'compliance_document.create',
    subject_type: 'compliance_document',
    subject_id: created!.id,
    details: { kind: input.kind, subject_id: subjectId },
  });
  return serializeDocument(created!);
}

export async function listDocuments(
  organizationId: string,
  filters: { driver_id?: string; truck_id?: string; trailer_id?: string; kind?: string } = {},
): Promise<ComplianceDocumentRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  for (const key of ['driver_id', 'truck_id', 'trailer_id', 'kind'] as const) {
    if (filters[key]) {
      conditions.push(`${key} = $${params.length + 1}`);
      params.push(filters[key]);
    }
  }
  const rows = await query<ComplianceDocumentRow>(
    `SELECT ${DOCUMENT_COLUMNS} FROM compliance_documents
     WHERE ${conditions.join(' AND ')} ORDER BY expiry_date ASC NULLS LAST, created_at DESC`,
    params,
  );
  return rows.map(serializeDocument);
}

export async function listTasks(
  organizationId: string,
  filters: { status?: string; owner_id?: string; kind?: string } = {},
): Promise<ComplianceTaskRow[]> {
  const conditions = ['organization_id = $1'];
  const params: unknown[] = [organizationId];
  for (const key of ['status', 'owner_id', 'kind'] as const) {
    if (filters[key]) {
      conditions.push(`${key} = $${params.length + 1}`);
      params.push(filters[key]);
    }
  }
  const rows = await query<ComplianceTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM compliance_tasks
     WHERE ${conditions.join(' AND ')} ORDER BY due_date ASC NULLS LAST, created_at DESC`,
    params,
  );
  return rows.map(serializeTask);
}

export async function getTask(
  organizationId: string,
  taskId: string,
): Promise<ComplianceTaskRow | null> {
  const row = await queryOne<ComplianceTaskRow>(
    `SELECT ${TASK_COLUMNS} FROM compliance_tasks WHERE id = $1 AND organization_id = $2`,
    [taskId, organizationId],
  );
  return row ? serializeTask(row) : null;
}

export async function createTask(
  organizationId: string,
  userId: string,
  input: {
    driver_id?: string | null;
    truck_id?: string | null;
    trailer_id?: string | null;
    compliance_document_id?: string | null;
    kind: TaskKind;
    title: string;
    detail?: Record<string, unknown>;
    owner_id?: string | null;
    due_date?: string | null;
  },
): Promise<ComplianceTaskRow> {
  const subjects = [input.driver_id, input.truck_id, input.trailer_id].filter(Boolean);
  if (subjects.length > 1) {
    throw validationError('A compliance task belongs to at most one driver, truck, or trailer.');
  }
  if (!input.title || input.title.trim().length === 0) {
    throw validationError('A compliance task needs a title.');
  }
  const created = await queryOne<ComplianceTaskRow>(
    `INSERT INTO compliance_tasks
       (organization_id, driver_id, truck_id, trailer_id, compliance_document_id,
        kind, title, detail, owner_id, due_date, status, source, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'open', 'manual', $11)
     RETURNING ${TASK_COLUMNS}`,
    [
      organizationId,
      input.driver_id ?? null,
      input.truck_id ?? null,
      input.trailer_id ?? null,
      input.compliance_document_id ?? null,
      input.kind,
      input.title.trim(),
      JSON.stringify(input.detail ?? {}),
      input.owner_id ?? null,
      input.due_date ?? null,
      userId,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'compliance_task.create',
    subject_type: 'compliance_task',
    subject_id: created!.id,
    details: { kind: input.kind, title: input.title },
  });
  return serializeTask(created!);
}

async function setTaskStatus(
  organizationId: string,
  userId: string,
  taskId: string,
  to: 'in_progress' | 'done' | 'dismissed',
  action: string,
): Promise<ComplianceTaskRow> {
  const task = await getTask(organizationId, taskId);
  if (!task) throw notFound('Compliance task not found');
  if (task.status === 'done' || task.status === 'dismissed') {
    throw conflict(`Compliance task is '${task.status}' and cannot move to '${to}'.`);
  }
  const updated = await queryOne<ComplianceTaskRow>(
    `UPDATE compliance_tasks SET status = $1, updated_at = now()
     WHERE id = $2 AND organization_id = $3 RETURNING ${TASK_COLUMNS}`,
    [to, taskId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action,
    subject_type: 'compliance_task',
    subject_id: taskId,
    details: { from_status: task.status, to_status: to },
  });
  return serializeTask(updated!);
}

export async function startTask(organizationId: string, userId: string, taskId: string) {
  return setTaskStatus(organizationId, userId, taskId, 'in_progress', 'compliance_task.start');
}

export async function completeTask(organizationId: string, userId: string, taskId: string) {
  return setTaskStatus(organizationId, userId, taskId, 'done', 'compliance_task.complete');
}

export async function dismissTask(organizationId: string, userId: string, taskId: string) {
  return setTaskStatus(organizationId, userId, taskId, 'dismissed', 'compliance_task.dismiss');
}

/**
 * Escalate a task to a human: open a 'compliance_flag' exception
 * assigned to the named owner (explicit, else the task owner, else the
 * first Safety user). The task itself is not resolved by escalation.
 */
export async function escalateTask(
  organizationId: string,
  userId: string,
  taskId: string,
  ownerId: string | null,
  note: string,
): Promise<{ task: ComplianceTaskRow; exception_id: string }> {
  const task = await getTask(organizationId, taskId);
  if (!task) throw notFound('Compliance task not found');
  if (!note || note.trim().length === 0) {
    throw validationError('An escalation needs a note explaining it.');
  }
  const owner = ownerId ?? task.owner_id ?? (await resolveOwnerId(organizationId, userId));
  if (ownerId) {
    const user = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [ownerId, organizationId],
    );
    if (!user) throw notFound('Escalation owner not found');
    await query(
      `UPDATE compliance_tasks SET owner_id = $1, updated_at = now()
       WHERE id = $2 AND organization_id = $3`,
      [ownerId, taskId, organizationId],
    );
  }
  const exception = await queryOne<{ id: string }>(
    `INSERT INTO exceptions (organization_id, type, severity, status, title, detail, assigned_to)
     VALUES ($1, 'compliance_flag', 'high', 'open', $2, $3, $4) RETURNING id`,
    [
      organizationId,
      `Compliance flag: ${task.title}`,
      JSON.stringify({ task_id: taskId, kind: task.kind, note }),
      owner,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'compliance_task.escalate',
    subject_type: 'compliance_task',
    subject_id: taskId,
    details: { exception_id: exception!.id, owner_id: owner, note },
  });
  const updated = (await getTask(organizationId, taskId))!;
  return { task: updated, exception_id: exception!.id };
}

/**
 * Evaluate compliance for the whole organization. Flags only: every
 * flag carries source, timestamp, rule, and a named human owner. No
 * verdict is produced, and no driver, truck, or load status changes.
 */
export async function evaluateCompliance(
  organizationId: string,
  userId: string,
): Promise<ComplianceEvaluationRow> {
  const today = todayUtc();
  const evaluatedAt = new Date().toISOString();
  const ownerId = await resolveOwnerId(organizationId, userId);
  const flags: ComplianceFlag[] = [];

  const drivers = await query<{
    id: string;
    first_name: string | null;
    last_name: string | null;
    cdl_number: string | null;
    cdl_expiry: string | null;
    medical_cert_expiry: string | null;
  }>(
    `SELECT id, first_name, last_name, cdl_number,
            cdl_expiry::text AS cdl_expiry, medical_cert_expiry::text AS medical_cert_expiry
     FROM drivers WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL
     ORDER BY last_name, first_name`,
    [organizationId],
  );
  const trucks = await query<{ id: string; unit_number: string }>(
    `SELECT id, unit_number FROM trucks
     WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );
  const trailers = await query<{ id: string; unit_number: string }>(
    `SELECT id, unit_number FROM trailers
     WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );
  const docs = await listDocuments(organizationId);

  const nameOf = (first: string | null, last: string | null) =>
    [first, last].filter(Boolean).join(' ') || 'Unnamed driver';

  for (const driver of drivers) {
    const display = nameOf(driver.first_name, driver.last_name);
    // CDL: the number and the expiry are both required.
    if (!driver.cdl_number) {
      flags.push({
        subject_type: 'driver',
        subject_id: driver.id,
        subject_name: display,
        kind: 'cdl',
        state: 'missing',
        expiry_date: driver.cdl_expiry,
        days_until_expiry: null,
        rule: 'A driver needs a CDL number on file.',
        source: 'drivers.cdl_number',
        evaluated_at: evaluatedAt,
        owner_id: ownerId,
      });
    } else {
      const { state, daysUntilExpiry } = classifyExpiry(driver.cdl_expiry, today);
      if (state !== 'valid') {
        flags.push({
          subject_type: 'driver',
          subject_id: driver.id,
          subject_name: display,
          kind: 'cdl',
          state,
          expiry_date: driver.cdl_expiry,
          days_until_expiry: daysUntilExpiry,
          rule: `CDL expiry is ${state === 'expired' ? 'past' : 'within 30 days'}.`,
          source: 'drivers.cdl_expiry',
          evaluated_at: evaluatedAt,
          owner_id: ownerId,
        });
      }
    }
    // Medical certificate.
    const med = classifyExpiry(driver.medical_cert_expiry, today);
    if (med.state !== 'valid') {
      flags.push({
        subject_type: 'driver',
        subject_id: driver.id,
        subject_name: display,
        kind: 'medical_certificate',
        state: med.state,
        expiry_date: driver.medical_cert_expiry,
        days_until_expiry: med.daysUntilExpiry,
        rule:
          med.state === 'missing'
            ? 'A driver needs a medical certificate expiry on file.'
            : `Medical certificate expiry is ${med.state === 'expired' ? 'past' : 'within 30 days'}.`,
        source: 'drivers.medical_cert_expiry',
        evaluated_at: evaluatedAt,
        owner_id: ownerId,
      });
    }
    // Driver document rows (drug test and any recorded CDL/medical rows).
    for (const doc of docs.filter((d) => d.driver_id === driver.id)) {
      if (doc.kind === 'cdl' || doc.kind === 'medical_certificate') continue; // covered by the drivers table
      if (!doc.expiry_date) continue; // nothing to monitor without an expiry
      const { state, daysUntilExpiry } = classifyExpiry(doc.expiry_date, today);
      if (state !== 'valid') {
        flags.push({
          subject_type: 'driver',
          subject_id: driver.id,
          subject_name: display,
          kind: doc.kind,
          state,
          expiry_date: doc.expiry_date,
          days_until_expiry: daysUntilExpiry,
          rule: `Recorded ${doc.kind} document expiry is ${state === 'expired' ? 'past' : 'within 30 days'}.`,
          source: `compliance_documents:${doc.id}`,
          evaluated_at: evaluatedAt,
          owner_id: ownerId,
        });
      }
    }
  }

  const requiredVehicleKinds: DocumentKind[] = [
    'vehicle_registration',
    'vehicle_insurance',
    'annual_inspection',
  ];
  for (const truck of trucks) {
    const truckDocs = docs.filter((d) => d.truck_id === truck.id);
    for (const kind of requiredVehicleKinds) {
      const row = truckDocs.find((d) => d.kind === kind);
      if (!row) {
        flags.push({
          subject_type: 'truck',
          subject_id: truck.id,
          subject_name: `Truck ${truck.unit_number}`,
          kind,
          state: 'missing',
          expiry_date: null,
          days_until_expiry: null,
          rule: `No ${kind.replace(/_/g, ' ')} document recorded for this truck.`,
          source: 'compliance_documents:absent',
          evaluated_at: evaluatedAt,
          owner_id: ownerId,
        });
        continue;
      }
      if (!row.expiry_date) continue;
      const { state, daysUntilExpiry } = classifyExpiry(row.expiry_date, today);
      if (state !== 'valid') {
        flags.push({
          subject_type: 'truck',
          subject_id: truck.id,
          subject_name: `Truck ${truck.unit_number}`,
          kind,
          state,
          expiry_date: row.expiry_date,
          days_until_expiry: daysUntilExpiry,
          rule: `Recorded ${kind.replace(/_/g, ' ')} expiry is ${state === 'expired' ? 'past' : 'within 30 days'}.`,
          source: `compliance_documents:${row.id}`,
          evaluated_at: evaluatedAt,
          owner_id: ownerId,
        });
      }
    }
  }
  for (const trailer of trailers) {
    const trailerDocs = docs.filter((d) => d.trailer_id === trailer.id);
    const row = trailerDocs.find((d) => d.kind === 'annual_inspection');
    if (!row) {
      flags.push({
        subject_type: 'trailer',
        subject_id: trailer.id,
        subject_name: `Trailer ${trailer.unit_number}`,
        kind: 'annual_inspection',
        state: 'missing',
        expiry_date: null,
        days_until_expiry: null,
        rule: 'No annual inspection document recorded for this trailer.',
        source: 'compliance_documents:absent',
        evaluated_at: evaluatedAt,
        owner_id: ownerId,
      });
      continue;
    }
    if (row.expiry_date) {
      const { state, daysUntilExpiry } = classifyExpiry(row.expiry_date, today);
      if (state !== 'valid') {
        flags.push({
          subject_type: 'trailer',
          subject_id: trailer.id,
          subject_name: `Trailer ${trailer.unit_number}`,
          kind: 'annual_inspection',
          state,
          expiry_date: row.expiry_date,
          days_until_expiry: daysUntilExpiry,
          rule: `Recorded annual inspection expiry is ${state === 'expired' ? 'past' : 'within 30 days'}.`,
          source: `compliance_documents:${row.id}`,
          evaluated_at: evaluatedAt,
          owner_id: ownerId,
        });
      }
    }
  }

  // One task per flag; an already-open task for the same subject and
  // kind is reused, never duplicated.
  let tasksCreated = 0;
  let tasksExisting = 0;
  for (const flag of flags) {
    const taskKind = TASK_KIND_FOR_DOCUMENT[flag.kind];
    const subjectColumn =
      flag.subject_type === 'driver'
        ? 'driver_id'
        : flag.subject_type === 'truck'
          ? 'truck_id'
          : 'trailer_id';
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM compliance_tasks
       WHERE organization_id = $1 AND ${subjectColumn} = $2 AND kind = $3
         AND status IN ('open', 'in_progress')`,
      [organizationId, flag.subject_id, taskKind],
    );
    if (existing) {
      tasksExisting += 1;
      continue;
    }
    const detail: Record<string, unknown> = {
      flag_state: flag.state,
      expiry_date: flag.expiry_date,
      days_until_expiry: flag.days_until_expiry,
      rule: flag.rule,
      source: flag.source,
    };
    if (flag.state === 'missing' && flag.kind === 'cdl') {
      detail.missing_field = 'cdl_number';
    }
    const inserted = await queryOne<{ id: string }>(
      `INSERT INTO compliance_tasks
         (organization_id, ${subjectColumn}, kind, title, detail, owner_id,
          due_date, status, source, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'open', 'evaluation', $8)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        organizationId,
        flag.subject_id,
        taskKind,
        `${FLAG_TITLE[flag.kind]}: ${flag.subject_name}`,
        JSON.stringify(detail),
        flag.owner_id,
        flag.expiry_date,
        userId,
      ],
    );
    if (inserted) tasksCreated += 1;
    else tasksExisting += 1;
  }

  const evaluation = await queryOne<ComplianceEvaluationRow>(
    `INSERT INTO compliance_evaluations
       (organization_id, evaluated_by, drivers_checked, trucks_checked,
        trailers_checked, flags, tasks_created, tasks_existing)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING ${EVALUATION_COLUMNS}`,
    [
      organizationId,
      userId,
      drivers.length,
      trucks.length,
      trailers.length,
      JSON.stringify(flags),
      tasksCreated,
      tasksExisting,
    ],
  );
  await audit({
    organization_id: organizationId,
    user_id: userId,
    actor_type: 'user',
    actor_id: userId,
    action: 'compliance.evaluate',
    subject_type: 'compliance_evaluation',
    subject_id: evaluation!.id,
    details: {
      drivers_checked: drivers.length,
      trucks_checked: trucks.length,
      trailers_checked: trailers.length,
      flags: flags.length,
      tasks_created: tasksCreated,
      tasks_existing: tasksExisting,
    },
  });
  return evaluation!;
}

export async function listEvaluations(organizationId: string): Promise<ComplianceEvaluationRow[]> {
  return query<ComplianceEvaluationRow>(
    `SELECT ${EVALUATION_COLUMNS} FROM compliance_evaluations
     WHERE organization_id = $1 ORDER BY evaluated_at DESC LIMIT 50`,
    [organizationId],
  );
}

export interface QualificationFileItem {
  item: string;
  state: FlagState;
  detail: string;
  source: string;
  expiry_date: string | null;
  days_until_expiry: number | null;
}

/**
 * Driver qualification file: a checklist of what is on file, what is
 * expired, what is expiring soon, and what is missing. A checklist,
 * not a verdict: nothing here says the driver is qualified.
 */
export async function getQualificationFile(
  organizationId: string,
  driverId: string,
): Promise<{ driver: Record<string, unknown>; items: QualificationFileItem[] }> {
  const driver = await queryOne<Record<string, unknown>>(
    `SELECT id, first_name, last_name, email, phone, cdl_number, cdl_state,
            cdl_expiry::text AS cdl_expiry, medical_cert_expiry::text AS medical_cert_expiry,
            status, created_at
     FROM drivers WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [driverId, organizationId],
  );
  if (!driver) throw notFound('Driver not found');
  const today = todayUtc();
  const items: QualificationFileItem[] = [];
  const cdl = classifyExpiry((driver.cdl_expiry as string | null) ?? null, today);
  items.push({
    item: 'CDL on file',
    state: !driver.cdl_number ? 'missing' : cdl.state,
    detail: !driver.cdl_number
      ? 'No CDL number recorded.'
      : `CDL ${driver.cdl_number as string}${driver.cdl_state ? ` (${driver.cdl_state as string})` : ''}.`,
    source: 'drivers.cdl_number / drivers.cdl_expiry',
    expiry_date: (driver.cdl_expiry as string | null) ?? null,
    days_until_expiry: cdl.daysUntilExpiry,
  });
  const med = classifyExpiry((driver.medical_cert_expiry as string | null) ?? null, today);
  items.push({
    item: 'Medical certificate',
    state: med.state,
    detail:
      med.state === 'missing'
        ? 'No medical certificate expiry recorded.'
        : `Medical certificate expiry ${driver.medical_cert_expiry as string}.`,
    source: 'drivers.medical_cert_expiry',
    expiry_date: (driver.medical_cert_expiry as string | null) ?? null,
    days_until_expiry: med.daysUntilExpiry,
  });
  const docs = await listDocuments(organizationId, { driver_id: driverId });
  for (const doc of docs) {
    if (doc.kind === 'cdl' || doc.kind === 'medical_certificate') continue;
    const classified = classifyExpiry(doc.expiry_date, today);
    items.push({
      item: `Document: ${doc.kind.replace(/_/g, ' ')}`,
      state: classified.state,
      detail: doc.document_number
        ? `Document ${doc.document_number}.`
        : 'Document recorded without a number.',
      source: `compliance_documents:${doc.id}`,
      expiry_date: doc.expiry_date,
      days_until_expiry: classified.daysUntilExpiry,
    });
  }
  return { driver, items };
}

/**
 * Audit pack: everything a human auditor needs in one place — drivers
 * with their document states, trucks and trailers with theirs, open
 * tasks, and open compliance exceptions. Computed live from the
 * database. A preparation aid, not a certification.
 */
export async function prepareAuditPack(organizationId: string): Promise<Record<string, unknown>> {
  const today = todayUtc();
  const drivers = await query<{
    id: string;
    first_name: string | null;
    last_name: string | null;
    cdl_number: string | null;
    cdl_expiry: string | null;
    medical_cert_expiry: string | null;
  }>(
    `SELECT id, first_name, last_name, cdl_number,
            cdl_expiry::text AS cdl_expiry, medical_cert_expiry::text AS medical_cert_expiry
     FROM drivers WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL
     ORDER BY last_name, first_name`,
    [organizationId],
  );
  const trucks = await query<{ id: string; unit_number: string }>(
    `SELECT id, unit_number FROM trucks
     WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );
  const trailers = await query<{ id: string; unit_number: string }>(
    `SELECT id, unit_number FROM trailers
     WHERE organization_id = $1 AND status = 'active' AND deleted_at IS NULL ORDER BY unit_number`,
    [organizationId],
  );
  const docs = await listDocuments(organizationId);
  const openTasks = await listTasks(organizationId, { status: 'open' });
  const allTasks = await listTasks(organizationId);
  const exceptions = await query<Record<string, unknown>>(
    `SELECT id, type, severity, title, detail, assigned_to, created_at
     FROM exceptions WHERE organization_id = $1 AND type = 'compliance_flag' AND status = 'open'
     ORDER BY created_at DESC`,
    [organizationId],
  );
  const driverRows = await Promise.all(
    drivers.map(async (d) => {
      const { items } = await getQualificationFile(organizationId, d.id);
      return {
        driver_id: d.id,
        name: [d.first_name, d.last_name].filter(Boolean).join(' ') || 'Unnamed driver',
        items,
      };
    }),
  );
  const vehicleRows = (kind: 'truck' | 'trailer', rows: { id: string; unit_number: string }[]) =>
    rows.map((v) => {
      const vDocs = docs.filter((d) =>
        kind === 'truck' ? d.truck_id === v.id : d.trailer_id === v.id,
      );
      return {
        [`${kind}_id`]: v.id,
        unit_number: v.unit_number,
        documents: vDocs.map((d) => ({
          kind: d.kind,
          document_number: d.document_number,
          expiry_date: d.expiry_date,
          state: classifyExpiry(d.expiry_date, today).state,
        })),
      };
    });
  return {
    generated_at: new Date().toISOString(),
    disclaimer:
      'Preparation aid only: this pack lists what is on file and what is flagged. It is not a compliance certification and does not clear any driver for dispatch.',
    drivers: driverRows,
    trucks: vehicleRows('truck', trucks),
    trailers: vehicleRows('trailer', trailers),
    open_tasks: openTasks,
    all_tasks_count: allTasks.length,
    open_compliance_exceptions: exceptions,
  };
}
