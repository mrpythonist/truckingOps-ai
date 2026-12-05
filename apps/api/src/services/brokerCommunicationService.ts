import { query, queryOne, withTransaction } from '../db';
import { conflict, notFound, validationError } from '../errors';
import { audit } from './auditService';
import { sendEmail } from './emailService';
import { classifyEmail } from './emailSyncService';

/**
 * Broker Communication Agent (v0.7.3): incoming email classification,
 * load context retrieval, status/pickup/delivery confirmation drafts,
 * missing-information requests, communication approval, history.
 *
 * Rules (mirrored in apps/agents/broker_comms/drafting.py):
 * - Inbound mail is classified with the deterministic Phase 3
 *   classifier (classifyEmail) and linked to a load by the load's
 *   source message id first, then by a load-number mention in the
 *   subject/body. A mail that matches no load is still recorded,
 *   unlinked — never silently dropped, never force-linked.
 * - Drafts are built ONLY from real load data (status, dates, driver,
 *   truck, tracking state, document state). A draft never states a
 *   fact the platform does not have: a missing pickup date is written
 *   as "not scheduled", never invented.
 * - Unusual broker requests (rate change, cancellation, detention
 *   claim, lumper/chargeback, new terms) are escalated as exceptions
 *   and NEVER answered with a commitment. The escalation is the
 *   response: no draft is prepared for them.
 * - Outbound rows are drafts until a human approves them in the
 *   Approval Center (subject_type 'broker_communication', MFA
 *   step-up). Approval executes the send through the log-mode mailer
 *   (EMAIL_MODE 'log' records the message, never sends it) and the
 *   row becomes 'logged'. There is no direct-send endpoint.
 */

export type CommunicationKind =
  | 'status_update'
  | 'pickup_confirmation'
  | 'delivery_confirmation'
  | 'missing_information'
  | 'inbound_email'
  | 'escalation';

export interface BrokerCommunicationRow {
  id: string;
  organization_id: string;
  load_id: string | null;
  email_message_id: string | null;
  direction: 'inbound' | 'outbound';
  kind: CommunicationKind;
  classification: string | null;
  subject: string;
  body_text: string;
  recipient: string | null;
  status: string;
  approval_id: string | null;
  created_at: string;
  updated_at: string;
}

/** Keywords that mark a broker request unusual — escalate, never commit. */
export const UNUSUAL_REQUEST_KEYWORDS: Array<{ pattern: RegExp; reason: string }> = [
  { pattern: /rate (change|increase|decrease|adjust)/i, reason: 'rate change request' },
  { pattern: /cancel(\s|lation|led)?\s+(the\s+)?load/i, reason: 'cancellation request' },
  { pattern: /detention/i, reason: 'detention claim' },
  { pattern: /lumper/i, reason: 'lumper charge' },
  { pattern: /chargeback/i, reason: 'chargeback' },
  { pattern: /tonu/i, reason: 'truck-ordered-not-used claim' },
  { pattern: /layover/i, reason: 'layover claim' },
  { pattern: /new (terms|rate|price)/i, reason: 'new terms request' },
  { pattern: /renegotiat/i, reason: 'renegotiation request' },
];

/** Detect an unusual broker request; returns the reason or null. */
export function detectUnusualRequest(subject: string, body: string): string | null {
  const text = `${subject}\n${body}`;
  for (const { pattern, reason } of UNUSUAL_REQUEST_KEYWORDS) {
    if (pattern.test(text)) return reason;
  }
  return null;
}

export interface LoadContext {
  id: string;
  load_number: string;
  status: string;
  equipment_type: string | null;
  pickup_date: string | null;
  delivery_date: string | null;
  broker_name: string | null;
  broker_email: string | null;
  driver_name: string | null;
  truck_unit: string | null;
  tracking_status: string | null;
  tracking_last_position_at: string | null;
  has_pod: boolean;
  has_bol: boolean;
  missing: string[];
}

export async function getLoadContext(organizationId: string, loadId: string): Promise<LoadContext> {
  const load = await queryOne<{
    id: string;
    load_number: string;
    status: string;
    equipment_type: string | null;
    pickup_date: string | null;
    delivery_date: string | null;
    broker_name: string | null;
    broker_email: string | null;
    driver_name: string | null;
    truck_unit: string | null;
  }>(
    `SELECT l.id, l.load_number, l.status, l.equipment_type, l.pickup_date, l.delivery_date,
            b.name AS broker_name, COALESCE(b.billing_email, b.email) AS broker_email,
            CASE WHEN d.id IS NULL THEN NULL ELSE d.first_name || ' ' || d.last_name END AS driver_name,
            t.unit_number AS truck_unit
     FROM loads l
     LEFT JOIN brokers b ON b.id = l.broker_id
     LEFT JOIN drivers d ON d.id = l.driver_id
     LEFT JOIN trucks t ON t.id = l.truck_id
     WHERE l.id = $1 AND l.organization_id = $2 AND l.deleted_at IS NULL`,
    [loadId, organizationId],
  );
  if (!load) throw notFound('Load not found');
  const tracking = await queryOne<{ status: string; last_position_at: string | null }>(
    `SELECT status, last_position_at FROM load_tracking WHERE organization_id = $1 AND load_id = $2`,
    [organizationId, loadId],
  );
  const docs = await query<{ type: string }>(
    `SELECT type FROM documents
     WHERE organization_id = $1 AND load_id = $2 AND deleted_at IS NULL
       AND malware_scan_status = 'clean'`,
    [organizationId, loadId],
  );
  const types = new Set(docs.map((d) => d.type));
  const hasPod = types.has('pod');
  const hasBol = types.has('bol');
  const missing: string[] = [];
  if (!load.pickup_date) missing.push('pickup appointment');
  if (!load.delivery_date) missing.push('delivery appointment');
  if (!load.driver_name) missing.push('assigned driver');
  if (!load.truck_unit) missing.push('assigned truck');
  if (!hasPod && ['delivered', 'invoiced', 'paid'].includes(load.status))
    missing.push('signed POD');
  if (!hasBol) missing.push('bill of lading');
  return {
    ...load,
    tracking_status: tracking?.status ?? null,
    tracking_last_position_at: tracking?.last_position_at ?? null,
    has_pod: hasPod,
    has_bol: hasBol,
    missing,
  };
}

function fmtDate(value: string | null): string {
  if (!value) return 'not scheduled';
  return new Date(value).toLocaleString('en-US', { timeZone: 'UTC' });
}

/** Build a draft body from real load context only — no invented facts. */
export function buildDraftBody(kind: CommunicationKind, ctx: LoadContext): string {
  const lines: string[] = [];
  if (kind === 'status_update') {
    lines.push(`Load ${ctx.load_number} status update.`);
    lines.push(`Current status: ${ctx.status}.`);
    lines.push(`Pickup: ${fmtDate(ctx.pickup_date)}.`);
    lines.push(`Delivery: ${fmtDate(ctx.delivery_date)}.`);
    if (ctx.driver_name) lines.push(`Driver: ${ctx.driver_name}.`);
    if (ctx.truck_unit) lines.push(`Truck: ${ctx.truck_unit}.`);
    if (ctx.tracking_status) lines.push(`Tracking: ${ctx.tracking_status}.`);
    if (ctx.tracking_last_position_at) {
      lines.push(`Last location update: ${fmtDate(ctx.tracking_last_position_at)}.`);
    }
    lines.push('Please let us know if anything on this load changes.');
  } else if (kind === 'pickup_confirmation') {
    lines.push(`Confirming pickup for load ${ctx.load_number}.`);
    lines.push(`Pickup: ${fmtDate(ctx.pickup_date)}.`);
    if (ctx.driver_name) lines.push(`Driver: ${ctx.driver_name}.`);
    if (ctx.truck_unit) lines.push(`Truck: ${ctx.truck_unit}.`);
    lines.push('We will confirm once the trailer is loaded and rolling.');
  } else if (kind === 'delivery_confirmation') {
    lines.push(`Confirming delivery for load ${ctx.load_number}.`);
    lines.push(`Delivery: ${fmtDate(ctx.delivery_date)}.`);
    lines.push(
      ctx.has_pod
        ? 'The signed proof of delivery is on file.'
        : 'The signed proof of delivery is not yet on file; we will send it as soon as it is received.',
    );
    lines.push('Please confirm receipt and advise on payment timing.');
  } else if (kind === 'missing_information') {
    lines.push(`Load ${ctx.load_number}: we need the following to proceed.`);
    if (ctx.missing.length === 0) {
      lines.push('Nothing is missing on this load at this time.');
    } else {
      for (const item of ctx.missing) lines.push(`- ${item}`);
    }
    lines.push('Please send what you can so we can keep this load moving.');
  }
  lines.push('');
  lines.push('Thank you,');
  lines.push('TruckingOps AI — dispatch');
  return lines.join('\n');
}

export function buildDraftSubject(kind: CommunicationKind, loadNumber: string): string {
  switch (kind) {
    case 'status_update':
      return `Status update — load ${loadNumber}`;
    case 'pickup_confirmation':
      return `Pickup confirmation — load ${loadNumber}`;
    case 'delivery_confirmation':
      return `Delivery confirmation — load ${loadNumber}`;
    case 'missing_information':
      return `Information needed — load ${loadNumber}`;
    default:
      return `Load ${loadNumber}`;
  }
}

export async function getCommunication(
  organizationId: string,
  id: string,
): Promise<BrokerCommunicationRow | null> {
  return queryOne<BrokerCommunicationRow>(
    `SELECT * FROM broker_communications WHERE organization_id = $1 AND id = $2`,
    [organizationId, id],
  );
}

export async function listCommunications(
  organizationId: string,
  loadId?: string,
  direction?: string,
): Promise<BrokerCommunicationRow[]> {
  const params: unknown[] = [organizationId];
  let sql = `SELECT * FROM broker_communications WHERE organization_id = $1`;
  if (loadId) {
    params.push(loadId);
    sql += ` AND load_id = $${params.length}`;
  }
  if (direction) {
    params.push(direction);
    sql += ` AND direction = $${params.length}`;
  }
  sql += ` ORDER BY created_at DESC LIMIT 100`;
  return query<BrokerCommunicationRow>(sql, params as never[]);
}

/**
 * Classify a synced inbound email and record it. Links to a load by
 * the load's source message id, then by a load-number mention. An
 * unusual request is escalated (exception + 'escalated' status) and
 * no commitment draft is prepared for it.
 */
export async function classifyInbound(
  organizationId: string,
  userId: string,
  emailMessageId: string,
): Promise<BrokerCommunicationRow> {
  const message = await queryOne<{
    id: string;
    subject: string | null;
    body_text: string | null;
    from_address: string | null;
    classification: string;
    classification_confidence: number | null;
  }>(
    `SELECT id, subject, body_text, from_address, classification, classification_confidence
     FROM email_messages WHERE id = $1 AND organization_id = $2`,
    [emailMessageId, organizationId],
  );
  if (!message) throw notFound('Email message not found');
  const existing = await queryOne<BrokerCommunicationRow>(
    `SELECT * FROM broker_communications WHERE organization_id = $1 AND email_message_id = $2 AND direction = 'inbound'`,
    [organizationId, emailMessageId],
  );
  if (existing) return existing;

  const subject = message.subject ?? '(no subject)';
  const body = message.body_text ?? '';
  const classification = classifyEmail(subject, body);
  let loadId: string | null = null;
  const bySource = await queryOne<{ id: string }>(
    `SELECT id FROM loads WHERE organization_id = $1 AND source_message_id = $2 AND deleted_at IS NULL`,
    [organizationId, emailMessageId],
  );
  if (bySource) {
    loadId = bySource.id;
  } else {
    const match = `${subject}\n${body}`.match(/LD-[A-Za-z0-9-]{4,}/);
    if (match) {
      const byNumber = await queryOne<{ id: string }>(
        `SELECT id FROM loads WHERE organization_id = $1 AND load_number = $2 AND deleted_at IS NULL`,
        [organizationId, match[0]],
      );
      if (byNumber) loadId = byNumber.id;
    }
  }

  const unusual = detectUnusualRequest(subject, body);
  if (unusual) {
    const row = await withTransaction(async (tx) => {
      const inserted = await tx.query<BrokerCommunicationRow>(
        `INSERT INTO broker_communications
           (organization_id, load_id, email_message_id, direction, kind, classification,
            subject, body_text, recipient, status)
         VALUES ($1, $2, $3, 'inbound', 'escalation', $4, $5, $6, $7, 'escalated') RETURNING *`,
        [
          organizationId,
          loadId,
          emailMessageId,
          classification.classification,
          subject,
          body,
          message.from_address,
        ],
      );
      await tx.query(
        `INSERT INTO exceptions (organization_id, load_id, workflow_execution_id, type, severity, status, title, detail)
         VALUES ($1, $2, NULL, 'unusual_broker_request', 'high', 'open', $3, $4)`,
        [
          organizationId,
          loadId,
          `Unusual broker request: ${unusual}`,
          JSON.stringify({ communication_id: inserted.rows[0].id, reason: unusual }),
        ],
      );
      return inserted.rows[0];
    });
    await audit({
      organization_id: organizationId,
      actor_type: 'user',
      actor_id: userId,
      action: 'communications.broker_request_escalated',
      subject_type: 'broker_communication',
      subject_id: row.id,
      details: { reason: unusual, load_id: loadId },
    });
    return row;
  }

  const row = await queryOne<BrokerCommunicationRow>(
    `INSERT INTO broker_communications
       (organization_id, load_id, email_message_id, direction, kind, classification,
        subject, body_text, recipient, status)
     VALUES ($1, $2, $3, 'inbound', 'inbound_email', $4, $5, $6, $7, 'draft') RETURNING *`,
    [
      organizationId,
      loadId,
      emailMessageId,
      classification.classification,
      subject,
      body,
      message.from_address,
    ],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.inbound_classified',
    subject_type: 'broker_communication',
    subject_id: row!.id,
    details: { classification: classification.classification, load_id: loadId },
  });
  return row!;
}

/** Prepare an outbound draft from real load context (never sent here). */
export async function prepareDraft(
  organizationId: string,
  userId: string,
  loadId: string,
  kind: CommunicationKind,
): Promise<BrokerCommunicationRow> {
  if (kind === 'inbound_email' || kind === 'escalation') {
    throw validationError(`Kind '${kind}' cannot be drafted outbound.`);
  }
  const ctx = await getLoadContext(organizationId, loadId);
  if (!ctx.broker_email) {
    throw conflict(
      `Load ${ctx.load_number} has no broker email on file. A draft needs a recipient.`,
    );
  }
  const subject = buildDraftSubject(kind, ctx.load_number);
  const bodyText = buildDraftBody(kind, ctx);
  const row = await queryOne<BrokerCommunicationRow>(
    `INSERT INTO broker_communications
       (organization_id, load_id, direction, kind, subject, body_text, recipient, status)
     VALUES ($1, $2, 'outbound', $3, $4, $5, $6, 'draft') RETURNING *`,
    [organizationId, loadId, kind, subject, bodyText, ctx.broker_email],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.draft_prepared',
    subject_type: 'broker_communication',
    subject_id: row!.id,
    details: { kind, load_id: loadId },
  });
  return row!;
}

/** Send a draft for approval in the Approval Center. */
export async function requestCommunicationApproval(
  organizationId: string,
  userId: string,
  userEmail: string,
  communicationId: string,
): Promise<{ communication: BrokerCommunicationRow; approval_id: string }> {
  const communication = await getCommunication(organizationId, communicationId);
  if (!communication) throw notFound('Communication not found');
  if (communication.direction !== 'outbound') {
    throw conflict('Only an outbound draft can be sent for approval.');
  }
  if (communication.status !== 'draft') {
    throw conflict(
      `Communication is '${communication.status}'. Only a draft can be sent for approval.`,
    );
  }
  if (communication.approval_id) {
    const pending = await queryOne<{ status: string }>(
      `SELECT status FROM approvals WHERE id = $1 AND organization_id = $2`,
      [communication.approval_id, organizationId],
    );
    if (pending?.status === 'pending') {
      throw conflict('This communication already has a pending approval.');
    }
  }
  const result = await withTransaction(async (tx) => {
    const approval = await tx.query<{ id: string }>(
      `INSERT INTO approvals
         (organization_id, subject_type, subject_id, workflow_execution_id,
          agent_execution_id, requested_by, payload, payload_version, status)
       VALUES ($1, 'broker_communication', $2, NULL, NULL, $3, $4, 1, 'pending')
       RETURNING id`,
      [
        organizationId,
        communicationId,
        userEmail,
        JSON.stringify({
          communication_id: communicationId,
          load_id: communication.load_id,
          kind: communication.kind,
          subject: communication.subject,
          recipient: communication.recipient,
          body_text: communication.body_text,
        }),
      ],
    );
    const updated = await tx.query<BrokerCommunicationRow>(
      `UPDATE broker_communications
       SET status = 'pending_approval', approval_id = $3, updated_at = now()
       WHERE id = $1 AND organization_id = $2 RETURNING *`,
      [communicationId, organizationId, approval.rows[0].id],
    );
    return { communication: updated.rows[0], approval_id: approval.rows[0].id as string };
  });
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.approval_requested',
    subject_type: 'broker_communication',
    subject_id: communicationId,
    details: { approval_id: result.approval_id },
  });
  return result;
}

/**
 * Execute an approved broker communication — called from the approval
 * decide path (routes/v1/approvals.ts). The mailer runs in log mode:
 * the message is recorded, never sent. The row becomes 'logged'.
 */
export async function executeBrokerCommunication(
  organizationId: string,
  userId: string,
  communicationId: string,
): Promise<{ status: string; recipient: string | null; transport: string }> {
  const communication = await getCommunication(organizationId, communicationId);
  if (!communication) throw notFound('Communication not found');
  if (communication.status !== 'pending_approval') {
    throw conflict(`Communication is '${communication.status}', not pending_approval.`);
  }
  if (!communication.recipient) {
    throw conflict('Communication has no recipient.');
  }
  await sendEmail({
    to: communication.recipient,
    subject: communication.subject,
    body: communication.body_text,
  });
  const updated = await queryOne<BrokerCommunicationRow>(
    `UPDATE broker_communications
     SET status = 'logged', decided_by = $3, decided_at = now(), logged_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [communicationId, organizationId, userId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.sent_logged',
    subject_type: 'broker_communication',
    subject_id: communicationId,
    details: { recipient: communication.recipient, subject: communication.subject },
  });
  return {
    status: updated!.status,
    recipient: communication.recipient,
    transport: 'log',
  };
}

/** Mark a communication rejected — called from the approval decide path. */
export async function markCommunicationRejected(
  organizationId: string,
  userId: string,
  communicationId: string,
): Promise<void> {
  const communication = await getCommunication(organizationId, communicationId);
  if (!communication || communication.status !== 'pending_approval') return;
  await query(
    `UPDATE broker_communications
     SET status = 'rejected', decided_by = $3, decided_at = now(), updated_at = now()
     WHERE id = $1 AND organization_id = $2`,
    [communicationId, organizationId, userId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.rejected',
    subject_type: 'broker_communication',
    subject_id: communicationId,
    details: {},
  });
}

export async function cancelDraft(
  organizationId: string,
  userId: string,
  communicationId: string,
): Promise<BrokerCommunicationRow> {
  const communication = await getCommunication(organizationId, communicationId);
  if (!communication) throw notFound('Communication not found');
  if (communication.direction !== 'outbound' || communication.status !== 'draft') {
    throw conflict(`Communication is '${communication.status}' and cannot be cancelled.`);
  }
  const updated = await queryOne<BrokerCommunicationRow>(
    `UPDATE broker_communications SET status = 'cancelled', updated_at = now()
     WHERE id = $1 AND organization_id = $2 RETURNING *`,
    [communicationId, organizationId],
  );
  await audit({
    organization_id: organizationId,
    actor_type: 'user',
    actor_id: userId,
    action: 'communications.cancelled',
    subject_type: 'broker_communication',
    subject_id: communicationId,
    details: {},
  });
  return updated!;
}
