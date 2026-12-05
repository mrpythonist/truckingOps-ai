import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { sendEmail } from './emailService';

/**
 * Driver Communication Workflows (v0.7.4): driver communication
 * preferences, approved message templates, pickup/delivery/document
 * reminders, escalation handling, communication history.
 *
 * Rules (mirrored in apps/agents/driver_comms/render.py):
 * - Templates must be APPROVED before they can be used. A template is
 *   created unapproved; a user with `communications:manage` approves
 *   it (audited, approver recorded). An unapproved template can never
 *   produce a message.
 * - Messages are rendered from a strict placeholder allowlist:
 *   {{driver_first_name}}, {{driver_name}}, {{load_number}},
 *   {{pickup_date}}, {{delivery_date}}, {{truck_unit}},
 *   {{broker_name}}. An unknown placeholder refuses the render (400)
 *   instead of silently dropping it — a template that says something
 *   the platform cannot fill must be fixed, not sent half-empty.
 * - A message is a DRAFT until a human approves it in the Approval
 *   Center (subject_type 'driver_message', MFA step-up). Approval
 *   executes the send: email goes through the log-mode mailer; SMS
 *   and app channels have no provider wired, so they are recorded as
 *   logged with transport 'log' — never actually delivered, never
 *   presented as sent.
 * - Quiet hours: a message scheduled inside the driver's quiet hours
 *   is refused (409). An immediate message created during quiet hours
 *   is refused too — the draft can be created later, or scheduled
 *   outside quiet hours.
 * - A driver who opted out, or who has no contact for the channel
 *   (no email for email, no phone for SMS), cannot be messaged: a
 *   clear 409 plus a 'communication_failed' exception for the
 *   dispatcher. Never a silent skip.
 * - Reminders (pickup/delivery/document) use the organization's
 *   approved template of that kind when one exists, else the platform
 *   default wording (documented in BUILT_IN_TEMPLATES). The message
 *   still requires approval before sending either way.
 */

export type MessageKind =
  'pickup_reminder' | 'delivery_reminder' | 'document_reminder' | 'status_update' | 'custom';

export type MessageChannel = 'sms' | 'email' | 'app';

export interface DriverPreferencesRow {
  id: string;
  organization_id: string;
  driver_id: string;
  channel: MessageChannel;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  language: string;
  opted_out: boolean;
  created_at: string;
  updated_at: string;
}

export interface MessageTemplateRow {
  id: string;
  organization_id: string;
  kind: MessageKind;
  channel: MessageChannel;
  subject: string | null;
  body: string;
  approved: boolean;
  approved_by: string | null;
  approved_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface DriverMessageRow {
  id: string;
  organization_id: string;
  driver_id: string;
  load_id: string | null;
  template_id: string | null;
  kind: MessageKind;
  channel: MessageChannel;
  recipient: string;
  subject: string | null;
  body_text: string;
  status: string;
  approval_id: string | null;
  scheduled_for: string | null;
  logged_at: string | null;
  failure_reason: string | null;
  created_at: string;
  updated_at: string;
}

export const ALLOWED_PLACEHOLDERS = [
  'driver_first_name',
  'driver_name',
  'load_number',
  'pickup_date',
  'delivery_date',
  'truck_unit',
  'broker_name',
  'load_status',
  'missing_documents',
] as const;

export const BUILT_IN_TEMPLATES: Record<MessageKind, { subject: string | null; body: string }> = {
  pickup_reminder: {
    subject: null,
    body: 'Hi {{driver_first_name}}, reminder: pickup for load {{load_number}} is {{pickup_date}}. Please confirm when loaded.',
  },
  delivery_reminder: {
    subject: null,
    body: 'Hi {{driver_first_name}}, reminder: delivery for load {{load_number}} is {{delivery_date}}. Please send the signed POD when delivered.',
  },
  document_reminder: {
    subject: null,
    body: 'Hi {{driver_first_name}}, we still need documents for load {{load_number}}: {{missing_documents}}. Please send photos of the paperwork.',
  },
  status_update: {
    subject: 'Load {{load_number}} update',
    body: 'Hi {{driver_first_name}}, load {{load_number}} is {{load_status}}. Pickup {{pickup_date}}, delivery {{delivery_date}}.',
  },
  custom: {
    subject: null,
    body: 'Hi {{driver_first_name}}, a message about load {{load_number}}.',
  },
};

function fmtDate(value: string | null | undefined): string {
  if (!value) return 'not scheduled';
  // ISO form, UTC, so a rendered date is unambiguous and matches the
  // Python mirror exactly.
  return `${new Date(value).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/**
 * Render a template body/subject. Unknown placeholders refuse the
 * render (fail closed). Dates are formatted; missing values become
 * 'not scheduled' — never invented.
 */
export function renderTemplate(
  template: string,
  context: Record<string, string | null | undefined>,
): string {
  const unknown = [...template.matchAll(/\{\{\s*([a-z_]+)\s*\}\}/g)]
    .map((m) => m[1])
    .filter((name) => !(ALLOWED_PLACEHOLDERS as readonly string[]).includes(name));
  if (unknown.length > 0) {
    throw validationError(
      `Template uses unknown placeholder(s): ${[...new Set(unknown)].join(', ')}. Allowed: ${ALLOWED_PLACEHOLDERS.join(', ')}.`,
    );
  }
  return template.replace(/\{\{\s*([a-z_]+)\s*\}\}/g, (_match, name: string) => {
    if (name === 'pickup_date' || name === 'delivery_date') {
      return fmtDate(context[name]);
    }
    const value = context[name];
    return value ?? '';
  });
}

function timeToMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return h * 60 + (m || 0);
}

/** True when the given time falls inside the driver's quiet hours. */
export function isQuietHours(
  prefs: { quiet_hours_start: string | null; quiet_hours_end: string | null },
  at = new Date(),
): boolean {
  if (!prefs.quiet_hours_start || !prefs.quiet_hours_end) return false;
  const nowMinutes = at.getUTCHours() * 60 + at.getUTCMinutes();
  const start = timeToMinutes(prefs.quiet_hours_start);
  const end = timeToMinutes(prefs.quiet_hours_end);
  if (start === end) return false;
  if (start < end) return nowMinutes >= start && nowMinutes < end;
  return nowMinutes >= start || nowMinutes < end; // overnight window
}

async function getDriver(
  organizationId: string,
  driverId: string,
): Promise<{
  id: string;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  status: string;
}> {
  const driver = await queryOne<{
    id: string;
    first_name: string;
    last_name: string;
    email: string | null;
    phone: string | null;
    status: string;
  }>(
    `SELECT id, first_name, last_name, email, phone, status FROM drivers
     WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [driverId, organizationId],
  );
  if (!driver) throw notFound('Driver not found');
  return driver;
}

export async function getPreferences(
  organizationId: string,
  driverId: string,
): Promise<DriverPreferencesRow | null> {
  return queryOne<DriverPreferencesRow>(
    `SELECT * FROM driver_communication_preferences WHERE organization_id = $1 AND driver_id = $2`,
    [organizationId, driverId],
  );
}

export async function upsertPreferences(
  organizationId: string,
  userId: string,
  driverId: string,
  input: {
    channel?: MessageChannel;
    quiet_hours_start?: string | null;
    quiet_hours_end?: string | null;
    language?: string;
    opted_out?: boolean;
  },
): Promise<DriverPreferencesRow> {
  await getDriver(organizationId, driverId);
  if (input.quiet_hours_start && !/^\d{2}:\d{2}$/.test(input.quiet_hours_start)) {
    throw validationError('quiet_hours_start must be HH:MM');
  }
  if (input.quiet_hours_end && !/^\d{2}:\d{2}$/.test(input.quiet_hours_end)) {
    throw validationError('quiet_hours_end must be HH:MM');
  }
  const row = await queryOne<DriverPreferencesRow>(
    `INSERT INTO driver_communication_preferences
       (organization_id, driver_id, channel, quiet_hours_start, quiet_hours_end, language, opted_out)
     VALUES ($1, $2, COALESCE($3, 'sms'), $4, $5, COALESCE($6, 'en'), $7)
     ON CONFLICT (organization_id, driver_id) DO UPDATE SET
       channel = COALESCE(EXCLUDED.channel, driver_communication_preferences.channel),
       quiet_hours_start = EXCLUDED.quiet_hours_start,
       quiet_hours_end = EXCLUDED.quiet_hours_end,
       language = COALESCE(EXCLUDED.language, driver_communication_preferences.language),
       opted_out = EXCLUDED.opted_out,
       updated_at = now()
     RETURNING *`,
    [
      organizationId,
      driverId,
      input.channel ?? null,
      input.quiet_hours_start ?? null,
      input.quiet_hours_end ?? null,
      input.language ?? null,
      input.opted_out ?? false,
    ],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.preferences_updated',
    subject_type: 'driver',
    subject_id: driverId,
    details: { channel: row!.channel, opted_out: row!.opted_out },
  });
  return row!;
}

export async function listTemplates(
  organizationId: string,
  kind?: string,
): Promise<MessageTemplateRow[]> {
  const params: unknown[] = [organizationId];
  let sql = `SELECT * FROM message_templates WHERE organization_id = $1 AND deleted_at IS NULL`;
  if (kind) {
    params.push(kind);
    sql += ` AND kind = $2`;
  }
  sql += ` ORDER BY kind, created_at`;
  return query<MessageTemplateRow>(sql, params as never[]);
}

export async function createTemplate(
  organizationId: string,
  userId: string,
  input: { kind: MessageKind; channel: MessageChannel; subject?: string | null; body: string },
): Promise<MessageTemplateRow> {
  // Validate placeholders now: a template that cannot render must
  // never be approved later.
  renderTemplate(input.body, {});
  if (input.subject) renderTemplate(input.subject, {});
  const row = await queryOne<MessageTemplateRow>(
    `INSERT INTO message_templates
       (organization_id, kind, channel, subject, body, approved, created_by)
     VALUES ($1, $2, $3, $4, $5, FALSE, $6) RETURNING *`,
    [organizationId, input.kind, input.channel, input.subject ?? null, input.body, userId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.template_created',
    subject_type: 'message_template',
    subject_id: row!.id,
    details: { kind: input.kind, channel: input.channel },
  });
  return row!;
}

export async function approveTemplate(
  organizationId: string,
  userId: string,
  templateId: string,
): Promise<MessageTemplateRow> {
  const updated = await queryOne<MessageTemplateRow>(
    `UPDATE message_templates
     SET approved = TRUE, approved_by = $3, approved_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL AND approved = FALSE
     RETURNING *`,
    [templateId, organizationId, userId],
  );
  if (!updated) throw notFound('Unapproved template not found');
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.template_approved',
    subject_type: 'message_template',
    subject_id: templateId,
    details: {},
  });
  return updated;
}

async function openCommunicationException(
  organizationId: string,
  loadId: string | null,
  title: string,
  detail: Record<string, unknown>,
): Promise<void> {
  await query(
    `INSERT INTO exceptions (organization_id, load_id, workflow_execution_id, type, severity, status, title, detail)
     VALUES ($1, $2, NULL, 'communication_failed', 'medium', 'open', $3, $4)`,
    [organizationId, loadId, title, JSON.stringify(detail)],
  );
}

interface MessageInput {
  driver_id: string;
  load_id?: string | null;
  template_id?: string | null;
  kind: MessageKind;
  channel?: MessageChannel;
  scheduled_for?: string | null;
}

/**
 * Create a driver message (draft). Channel defaults to the driver's
 * preference, then the template's channel. Quiet hours, opt-out, and
 * missing contact are refused with a clear error — and, for opt-out
 * and missing contact, an exception for the dispatcher.
 */
export async function createDriverMessage(
  organizationId: string,
  userId: string,
  input: MessageInput,
): Promise<DriverMessageRow> {
  const driver = await getDriver(organizationId, input.driver_id);
  if (driver.status !== 'active') {
    throw conflict(`Driver ${driver.first_name} ${driver.last_name} is '${driver.status}'.`);
  }
  const prefs = await getPreferences(organizationId, input.driver_id);
  if (prefs?.opted_out) {
    await openCommunicationException(
      organizationId,
      input.load_id ?? null,
      'Driver opted out of messages',
      {
        driver_id: input.driver_id,
        kind: input.kind,
      },
    );
    throw conflict(
      `Driver ${driver.first_name} ${driver.last_name} opted out of messages. The dispatcher has been flagged.`,
    );
  }

  let template: MessageTemplateRow | null = null;
  if (input.template_id) {
    template = await queryOne<MessageTemplateRow>(
      `SELECT * FROM message_templates WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [input.template_id, organizationId],
    );
    if (!template) throw notFound('Message template not found');
    if (!template.approved) {
      throw conflict(
        'This template is not approved. Approve it before using it to message a driver.',
      );
    }
    if (template.kind !== input.kind) {
      throw validationError(
        `Template kind '${template.kind}' does not match message kind '${input.kind}'.`,
      );
    }
  }

  const channel: MessageChannel = input.channel ?? prefs?.channel ?? template?.channel ?? 'sms';
  const recipient =
    channel === 'email'
      ? driver.email
      : channel === 'sms'
        ? driver.phone
        : (driver.phone ?? driver.email);
  if (!recipient) {
    await openCommunicationException(
      organizationId,
      input.load_id ?? null,
      `Driver has no ${channel} contact`,
      {
        driver_id: input.driver_id,
        kind: input.kind,
        channel,
      },
    );
    throw conflict(
      `Driver ${driver.first_name} ${driver.last_name} has no ${channel === 'email' ? 'email address' : 'phone number'} on file. The dispatcher has been flagged.`,
    );
  }

  const scheduledFor = input.scheduled_for ? new Date(input.scheduled_for) : null;
  if (scheduledFor && Number.isNaN(scheduledFor.getTime())) {
    throw validationError('scheduled_for is not a valid datetime');
  }
  const checkAt = scheduledFor ?? new Date();
  if (prefs && isQuietHours(prefs, checkAt)) {
    throw conflict(
      `The requested time falls inside ${driver.first_name} ${driver.last_name}'s quiet hours (${prefs.quiet_hours_start}–${prefs.quiet_hours_end} UTC). Schedule outside quiet hours.`,
    );
  }

  // Load context for rendering (optional: a message need not have a load).
  let loadCtx: Record<string, string | null | undefined> = {
    load_number: null,
    pickup_date: null,
    delivery_date: null,
    truck_unit: null,
    broker_name: null,
  };
  let missingDocuments = '';
  if (input.load_id) {
    const load = await queryOne<{
      load_number: string;
      status: string;
      pickup_date: string | null;
      delivery_date: string | null;
      truck_unit: string | null;
      broker_name: string | null;
    }>(
      `SELECT l.load_number, l.status, l.pickup_date, l.delivery_date, t.unit_number AS truck_unit, b.name AS broker_name
       FROM loads l
       LEFT JOIN trucks t ON t.id = l.truck_id
       LEFT JOIN brokers b ON b.id = l.broker_id
       WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL`,
      [input.load_id, organizationId],
    );
    if (!load) throw notFound('Load not found');
    const docs = await query<{ type: string }>(
      `SELECT type FROM documents WHERE organization_id = $1 AND load_id = $2 AND deleted_at IS NULL AND malware_scan_status = 'clean'`,
      [organizationId, input.load_id],
    );
    const types = new Set(docs.map((d) => d.type));
    const missing: string[] = [];
    if (!types.has('pod')) missing.push('signed POD');
    if (!types.has('bol')) missing.push('bill of lading');
    missingDocuments = missing.length > 0 ? missing.join(', ') : 'none — paperwork complete';
    loadCtx = {
      load_number: load.load_number,
      pickup_date: load.pickup_date,
      delivery_date: load.delivery_date,
      truck_unit: load.truck_unit,
      broker_name: load.broker_name,
      load_status: load.status,
      missing_documents: missingDocuments,
    };
  }

  const context: Record<string, string | null | undefined> = {
    driver_first_name: driver.first_name,
    driver_name: `${driver.first_name} ${driver.last_name}`,
    ...loadCtx,
  };
  const templateBody = template?.body ?? BUILT_IN_TEMPLATES[input.kind].body;
  const templateSubject = template?.subject ?? BUILT_IN_TEMPLATES[input.kind].subject;
  const bodyText = renderTemplate(templateBody, context);
  const subject = templateSubject ? renderTemplate(templateSubject, context) : null;

  const row = await queryOne<DriverMessageRow>(
    `INSERT INTO driver_messages
       (organization_id, driver_id, load_id, template_id, kind, channel, recipient,
        subject, body_text, status, scheduled_for, requested_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', $10, $11) RETURNING *`,
    [
      organizationId,
      input.driver_id,
      input.load_id ?? null,
      template?.id ?? null,
      input.kind,
      channel,
      recipient,
      subject,
      bodyText,
      scheduledFor ? scheduledFor.toISOString() : null,
      userId,
    ],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.message_created',
    subject_type: 'driver_message',
    subject_id: row!.id,
    details: {
      kind: input.kind,
      channel,
      driver_id: input.driver_id,
      load_id: input.load_id ?? null,
    },
  });
  return row!;
}

/** Schedule a reminder for a load (pickup/delivery/document). */
export async function scheduleReminder(
  organizationId: string,
  userId: string,
  loadId: string,
  kind: Extract<MessageKind, 'pickup_reminder' | 'delivery_reminder' | 'document_reminder'>,
  driverId: string,
): Promise<DriverMessageRow> {
  const approved = await query<MessageTemplateRow>(
    `SELECT * FROM message_templates
     WHERE organization_id = $1 AND kind = $2 AND approved = TRUE AND deleted_at IS NULL
     ORDER BY updated_at DESC LIMIT 1`,
    [organizationId, kind],
  );
  return createDriverMessage(organizationId, userId, {
    driver_id: driverId,
    load_id: loadId,
    template_id: approved[0]?.id ?? null,
    kind,
  });
}

export async function getDriverMessage(
  organizationId: string,
  id: string,
): Promise<DriverMessageRow | null> {
  return queryOne<DriverMessageRow>(
    `SELECT * FROM driver_messages WHERE organization_id = $1 AND id = $2`,
    [organizationId, id],
  );
}

export async function listDriverMessages(
  organizationId: string,
  filters: { driver_id?: string; load_id?: string; status?: string },
): Promise<DriverMessageRow[]> {
  const params: unknown[] = [organizationId];
  let sql = `SELECT * FROM driver_messages WHERE organization_id = $1`;
  if (filters.driver_id) {
    params.push(filters.driver_id);
    sql += ` AND driver_id = $${params.length}`;
  }
  if (filters.load_id) {
    params.push(filters.load_id);
    sql += ` AND load_id = $${params.length}`;
  }
  if (filters.status) {
    params.push(filters.status);
    sql += ` AND status = $${params.length}`;
  }
  sql += ` ORDER BY created_at DESC LIMIT 100`;
  return query<DriverMessageRow>(sql, params as never[]);
}

/** Send a driver message for approval in the Approval Center. */
export async function requestDriverMessageApproval(
  organizationId: string,
  userId: string,
  userEmail: string,
  messageId: string,
): Promise<{ message: DriverMessageRow; approval_id: string }> {
  const message = await getDriverMessage(organizationId, messageId);
  if (!message) throw notFound('Driver message not found');
  if (message.status !== 'draft') {
    throw conflict(`Message is '${message.status}'. Only a draft can be sent for approval.`);
  }
  if (message.approval_id) {
    const pending = await queryOne<{ status: string }>(
      `SELECT status FROM approvals WHERE id = $1 AND organization_id = $2`,
      [message.approval_id, organizationId],
    );
    if (pending?.status === 'pending') {
      throw conflict('This message already has a pending approval.');
    }
  }
  const result = await withTransaction(async (tx) => {
    const approval = await tx.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'driver_message', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        messageId,
        userEmail,
        JSON.stringify({
          message_id: messageId,
          driver_id: message.driver_id,
          load_id: message.load_id,
          kind: message.kind,
          channel: message.channel,
          recipient: message.recipient,
          subject: message.subject,
          body_text: message.body_text,
        }),
      ],
    );
    const updated = await tx.query<DriverMessageRow>(
      `UPDATE driver_messages
       SET status = 'pending_approval', approval_id = $3, updated_at = now()
       WHERE id = $1 AND organization_id = $2 RETURNING *`,
      [messageId, organizationId, approval.rows[0].id],
    );
    return { message: updated.rows[0], approval_id: approval.rows[0].id as string };
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.message_approval_requested',
    subject_type: 'driver_message',
    subject_id: messageId,
    details: { approval_id: result.approval_id },
  });
  return result;
}

/**
 * Execute an approved driver message — called from the approval decide
 * path. Email goes through the log-mode mailer; SMS/app have no
 * provider wired, so they are recorded as logged with transport 'log'
 * — never actually delivered, never presented as sent.
 */
export async function executeDriverMessage(
  organizationId: string,
  userId: string,
  messageId: string,
): Promise<{ status: string; recipient: string; transport: string; channel: string }> {
  const message = await getDriverMessage(organizationId, messageId);
  if (!message) throw notFound('Driver message not found');
  if (message.status !== 'pending_approval') {
    throw conflict(`Message is '${message.status}', not pending_approval.`);
  }
  if (message.channel === 'email') {
    await sendEmail({
      to: message.recipient,
      subject: message.subject ?? `Message about load ${message.load_id ?? ''}`,
      body: message.body_text,
    });
  }
  const updated = await queryOne<DriverMessageRow>(
    `UPDATE driver_messages
     SET status = 'logged', decided_by = $3, decided_at = now(), logged_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [messageId, organizationId, userId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.message_sent_logged',
    subject_type: 'driver_message',
    subject_id: messageId,
    details: { channel: message.channel, recipient: message.recipient },
  });
  return {
    status: updated!.status,
    recipient: message.recipient,
    transport: 'log',
    channel: message.channel,
  };
}

/** Mark a driver message rejected — called from the approval decide path. */
export async function markDriverMessageRejected(
  organizationId: string,
  userId: string,
  messageId: string,
): Promise<void> {
  const message = await getDriverMessage(organizationId, messageId);
  if (!message || message.status !== 'pending_approval') return;
  await query(
    `UPDATE driver_messages
     SET status = 'rejected', decided_by = $3, decided_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [messageId, organizationId, userId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.message_rejected',
    subject_type: 'driver_message',
    subject_id: messageId,
    details: {},
  });
}

export async function cancelDriverMessage(
  organizationId: string,
  userId: string,
  messageId: string,
): Promise<DriverMessageRow> {
  const message = await getDriverMessage(organizationId, messageId);
  if (!message) throw notFound('Driver message not found');
  if (message.status !== 'draft') {
    throw conflict(`Message is '${message.status}' and cannot be cancelled.`);
  }
  const updated = await queryOne<DriverMessageRow>(
    `UPDATE driver_messages SET status = 'cancelled', updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [messageId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'driver.message_cancelled',
    subject_type: 'driver_message',
    subject_id: messageId,
    details: {},
  });
  return updated!;
}
