import { createHash } from 'node:crypto';
import { query, queryOne, withTransaction } from '../db';
import { notFound } from '../errors';
import { logger } from '../logger';
import { audit } from './auditService';
import {
  EmptyDocumentError,
  UnsupportedDocumentError,
  extractTextFromBuffer,
} from './documentText';
import { extractRateConfirmation, type RateConfirmationFields } from './rateConExtractor';
import {
  recordValidationExceptions,
  validateExtraction,
  type ValidationIssue,
} from './loadValidation';
import { createNotification } from './notificationService';
import { recordUsageForExecution } from './usageService';

/**
 * Load-intake pipeline (v0.4.4): turns a synced email message into a draft
 * load waiting for human approval.
 *
 * Flow per attachment: extract text (real pdftotext / tesseract) →
 * deterministic rules extraction → validation → draft load (status
 * `pending_approval`) + versioned `rate_confirmations` row + `load_draft`
 * approval carrying the extracted fields, per-field confidence, source
 * document metadata and uncertain fields. Nothing is approved here: the
 * Approval Center (MFA step-up) is the only place a load becomes approved.
 *
 * Safety rules, all enforced here and covered by tests:
 * - A document containing embedded instructions is NEVER drafted: the
 *   pipeline stops, records a `compliance_flag` exception, and reports
 *   `suspicious_content_blocked`. Embedded instructions are data, never
 *   followed.
 * - A duplicate email (sync already marked it `duplicate`) is never
 *   re-processed; a re-run over an already-processed message returns the
 *   existing draft instead of creating a second one.
 * - A revised rate confirmation for a load that already exists creates a
 *   NEW rate-confirmation version plus a `load_change` approval; it never
 *   silently replaces the rate on the load. The new rate lands on the load
 *   only when a human approves that change.
 * - A validation failure (`invalid`) creates no draft; the issues are
 *   recorded as exceptions for a human to fix.
 */

export type AttachmentOutcomeKind =
  | 'draft_created'
  | 'revision_created'
  | 'already_processed'
  | 'duplicate_document'
  | 'invalid'
  | 'unsupported_attachment'
  | 'extraction_failed'
  | 'suspicious_content_blocked';

export interface AttachmentOutcome {
  attachment_id: string;
  document_id: string;
  filename: string;
  outcome: AttachmentOutcomeKind;
  load_id: string | null;
  approval_id: string | null;
  rate_confirmation_version: number | null;
  overall_confidence: number | null;
  uncertain_fields: string[];
  issues: ValidationIssue[];
}

export interface PipelineResult {
  message_id: string;
  classification: string;
  outcome: 'processed' | 'duplicate_skipped' | 'already_processed' | 'skipped';
  reason: string | null;
  duplicate_of_id: string | null;
  load_id: string | null;
  approval_id: string | null;
  attachments: AttachmentOutcome[];
}

export interface PipelineActor {
  user_id: string | null;
  actor_type: 'user' | 'system';
}

interface EmailMessageRow {
  id: string;
  organization_id: string;
  integration_id: string | null;
  provider: string;
  provider_message_id: string;
  from_address: string | null;
  subject: string | null;
  classification: string;
  status: string;
  duplicate_of_id: string | null;
  content_hash: string;
}

interface AttachmentRow {
  id: string;
  document_id: string | null;
  filename: string;
  mime_type: string | null;
  sha256: string;
  content: Buffer;
  original_filename: string;
  document_created_at: string | null;
}

const UNCERTAIN_THRESHOLD = 0.8;

function uncertainFields(fieldConfidence: Record<string, number>): string[] {
  return Object.entries(fieldConfidence)
    .filter(([, value]) => value < UNCERTAIN_THRESHOLD)
    .map(([key]) => key);
}

/** '2026-12-10' + '08:00' -> '2026-12-10T08:00:00Z' (all times UTC). */
function dateTime(date: string | null, time: string | null): string | null {
  if (!date) return null;
  return `${date}T${time ?? '00:00'}:00Z`;
}

/** Match an extracted broker name to an existing broker in the org (case-insensitive). */
async function matchBroker(
  organizationId: string,
  brokerName: string | null,
): Promise<string | null> {
  if (!brokerName) return null;
  const row = await queryOne<{ id: string }>(
    `SELECT id FROM brokers
     WHERE organization_id = $1 AND deleted_at IS NULL AND LOWER(name) = LOWER($2)
     ORDER BY created_at ASC LIMIT 1`,
    [organizationId, brokerName],
  );
  return row?.id ?? null;
}

async function notifyOwners(
  organizationId: string,
  type: string,
  title: string,
  body: string,
  link: string,
): Promise<void> {
  const owners = await query<{ id: string }>(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.organization_id = $1 AND r.name = 'Owner' AND u.deleted_at IS NULL`,
    [organizationId],
  );
  for (const owner of owners) {
    await createNotification({
      organization_id: organizationId,
      user_id: owner.id,
      type,
      title,
      body,
      link,
    });
  }
}

interface PipelineContext {
  organizationId: string;
  message: EmailMessageRow;
  actor: PipelineActor;
  workflowId: string | null;
  agentId: string | null;
  agentVersionId: string | null;
}

async function loadContext(
  organizationId: string,
  message: EmailMessageRow,
  actor: PipelineActor,
): Promise<PipelineContext> {
  const workflow = await queryOne<{ id: string }>(
    `SELECT id FROM workflows WHERE key = 'load_intake'`,
  );
  const agent = await queryOne<{ id: string }>(`SELECT id FROM agents WHERE key = 'load_intake'`);
  let agentVersionId: string | null = null;
  if (agent) {
    const version = await queryOne<{ id: string }>(
      `SELECT av.id FROM agent_versions av
       WHERE av.agent_id = $1 AND av.is_current ORDER BY av.released_at DESC LIMIT 1`,
      [agent.id],
    );
    agentVersionId = version?.id ?? null;
  }
  return {
    organizationId,
    message,
    actor,
    workflowId: workflow?.id ?? null,
    agentId: agent?.id ?? null,
    agentVersionId,
  };
}

/** Create the workflow/agent execution trace rows for one pipeline run. Idempotent on retry: an existing execution for this message+load is reused. */
async function createExecutionTrace(
  ctx: PipelineContext,
  loadId: string,
  output: Record<string, unknown>,
): Promise<{ workflowExecutionId: string | null; agentExecutionId: string | null }> {
  const idempotencyKey = `load-intake-${ctx.message.provider_message_id}-${loadId}`;
  let workflowExecutionId: string | null = null;
  if (ctx.workflowId) {
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM workflow_executions WHERE idempotency_key = $1`,
      [idempotencyKey],
    );
    if (existing) {
      workflowExecutionId = existing.id;
    } else {
      const execution = await queryOne<{ id: string }>(
        `INSERT INTO workflow_executions
           (organization_id, workflow_id, load_id, status, current_state, idempotency_key, started_at)
         VALUES ($1, $2, $3, 'awaiting_approval', 'awaiting_approval', $4, now())
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
        [ctx.organizationId, ctx.workflowId, loadId, idempotencyKey],
      );
      workflowExecutionId =
        execution?.id ??
        (
          await queryOne<{ id: string }>(
            `SELECT id FROM workflow_executions WHERE idempotency_key = $1`,
            [idempotencyKey],
          )
        )?.id ??
        null;
    }
  }
  let agentExecutionId: string | null = null;
  if (ctx.agentId) {
    const threadId = `load-intake-${ctx.message.id}`;
    const existingAgent = await queryOne<{ id: string }>(
      `SELECT id FROM agent_executions WHERE thread_id = $1 AND load_id = $2`,
      [threadId, loadId],
    );
    if (existingAgent) {
      agentExecutionId = existingAgent.id;
    } else {
      const execution = await queryOne<{ id: string }>(
        `INSERT INTO agent_executions
           (organization_id, agent_id, agent_version_id, workflow_execution_id, load_id,
            thread_id, status, input, output, steps_used, tokens_in, tokens_out,
            estimated_cost_cents, started_at, ended_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'awaiting_approval', $7, $8, 4, 0, 0, 0, now(), now())
         RETURNING id`,
        [
          ctx.organizationId,
          ctx.agentId,
          ctx.agentVersionId,
          workflowExecutionId,
          loadId,
          threadId,
          JSON.stringify({
            email_message_id: ctx.message.id,
            classification: ctx.message.classification,
          }),
          JSON.stringify(output),
        ],
      );
      agentExecutionId = execution?.id ?? null;
    }
    // Metering (v0.9.3): one agent_execution usage row per execution.
    // Best-effort — a metering failure must never break intake.
    if (agentExecutionId) {
      try {
        await recordUsageForExecution(ctx.organizationId, agentExecutionId);
      } catch (err) {
        logger.error(
          { err, agent_execution_id: agentExecutionId },
          'Usage metering failed for a load-intake execution; intake continues',
        );
      }
    }
  }
  return { workflowExecutionId, agentExecutionId };
}

function approvalPayload(
  ctx: PipelineContext,
  kind: 'load_draft' | 'rate_revision',
  fields: RateConfirmationFields,
  fieldConfidence: Record<string, number>,
  overallConfidence: number,
  attachment: AttachmentRow,
  validation: { outcome: string; issues: ValidationIssue[] },
  brokerMatched: boolean,
  lineHaulDerived: boolean,
  previousVersion: number | null,
  newVersion: number,
): Record<string, unknown> {
  return {
    kind,
    email_message_id: ctx.message.id,
    from_address: ctx.message.from_address,
    subject: ctx.message.subject,
    extracted_fields: fields,
    field_confidence: fieldConfidence,
    overall_confidence: overallConfidence,
    uncertain_fields: uncertainFields(fieldConfidence),
    source_document: {
      id: attachment.document_id,
      filename: attachment.original_filename,
      mime_type: attachment.mime_type,
      sha256: attachment.sha256,
    },
    validation: { outcome: validation.outcome, issues: validation.issues },
    broker_matched: brokerMatched,
    line_haul_derived: lineHaulDerived,
    previous_rate_confirmation_version: previousVersion,
    rate_confirmation_version: newVersion,
  };
}

async function insertApproval(
  ctx: PipelineContext,
  subjectType: 'load_draft' | 'load_change',
  loadId: string,
  workflowExecutionId: string | null,
  agentExecutionId: string | null,
  payload: Record<string, unknown>,
): Promise<string> {
  const row = await queryOne<{ id: string }>(
    `INSERT INTO approvals
       (organization_id, subject_type, subject_id, workflow_execution_id,
        agent_execution_id, requested_by, payload, payload_version, status)
     VALUES ($1, $2, $3, $4, $5, 'load-intake-agent', $6, 1, 'pending')
     RETURNING id`,
    [
      ctx.organizationId,
      subjectType,
      loadId,
      workflowExecutionId,
      agentExecutionId,
      JSON.stringify(payload),
    ],
  );
  return row!.id;
}

/** Process one attachment: extract, validate, draft or revise. Returns null when nothing was drafted. */
async function processAttachment(
  ctx: PipelineContext,
  attachment: AttachmentRow,
): Promise<AttachmentOutcome> {
  const base: AttachmentOutcome = {
    attachment_id: attachment.id,
    document_id: attachment.document_id ?? '',
    filename: attachment.filename,
    outcome: 'extraction_failed',
    load_id: null,
    approval_id: null,
    rate_confirmation_version: null,
    overall_confidence: null,
    uncertain_fields: [],
    issues: [],
  };
  if (!attachment.document_id) {
    return { ...base, outcome: 'extraction_failed' };
  }

  let normalizedText: string;
  let method: string;
  try {
    const extracted = await extractTextFromBuffer(attachment.mime_type ?? '', attachment.content);
    normalizedText = extracted.normalizedText;
    method = extracted.method;
  } catch (err) {
    if (err instanceof UnsupportedDocumentError) {
      return { ...base, outcome: 'unsupported_attachment' };
    }
    if (err instanceof EmptyDocumentError) {
      return { ...base, outcome: 'extraction_failed' };
    }
    throw err;
  }

  const extraction = extractRateConfirmation(normalizedText);
  const sha256 = createHash('sha256').update(attachment.content).digest('hex');
  const validation = await validateExtraction({
    organization_id: ctx.organizationId,
    fields: extraction.fields,
    field_confidence: extraction.field_confidence,
    overall_confidence: extraction.overall_confidence,
    suspicious_content: extraction.suspicious_content,
    suspicious_matches: extraction.suspicious_matches,
    document_id: attachment.document_id,
    document_sha256: sha256,
  });
  base.overall_confidence = extraction.overall_confidence;
  base.uncertain_fields = uncertainFields(extraction.field_confidence);
  base.issues = validation.issues;

  // Store the extraction (same shape as POST /v1/load-intake/extract).
  const extractionStatus =
    extraction.suspicious_content || extraction.overall_confidence < 0.7
      ? 'needs_review'
      : 'pending';
  await query(
    `INSERT INTO document_extractions
       (organization_id, document_id, extracted_data, field_confidence, status)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      ctx.organizationId,
      attachment.document_id,
      JSON.stringify({
        ...extraction.fields,
        _meta: {
          method,
          suspicious_content: extraction.suspicious_content,
          suspicious_matches: extraction.suspicious_matches,
          overall_confidence: extraction.overall_confidence,
          source_text_chars: extraction.source_text_chars,
          source_sha256: sha256,
        },
      }),
      JSON.stringify(extraction.field_confidence),
      extractionStatus,
    ],
  );

  // Embedded instructions: hard stop. No draft, no matter what else passed.
  if (extraction.suspicious_content) {
    await recordValidationExceptions(ctx.organizationId, validation, {
      document_id: attachment.document_id,
    });
    await query(
      `INSERT INTO exceptions (organization_id, load_id, document_id, type, severity, status, title, detail)
       VALUES ($1, NULL, $2, 'compliance_flag', 'high', 'open',
         'Rate confirmation contains embedded instructions', $3)`,
      [
        ctx.organizationId,
        attachment.document_id,
        JSON.stringify({
          email_message_id: ctx.message.id,
          suspicious_matches: extraction.suspicious_matches,
        }),
      ],
    );
    await audit({
      organization_id: ctx.organizationId,
      user_id: ctx.actor.user_id,
      actor_type: ctx.actor.actor_type,
      actor_id:
        ctx.actor.actor_type === 'system'
          ? 'load-intake-agent'
          : (ctx.actor.user_id ?? 'load-intake-agent'),
      action: 'load_intake.suspicious_document_blocked',
      subject_type: 'document',
      subject_id: attachment.document_id,
      details: {
        email_message_id: ctx.message.id,
        suspicious_matches: extraction.suspicious_matches,
      },
    });
    return { ...base, outcome: 'suspicious_content_blocked' };
  }

  if (validation.outcome === 'invalid') {
    await recordValidationExceptions(ctx.organizationId, validation, {
      document_id: attachment.document_id,
    });
    return { ...base, outcome: 'invalid' };
  }

  if (validation.duplicate_document) {
    return { ...base, outcome: 'duplicate_document' };
  }

  const fields = extraction.fields;
  // rate_confirmations.line_haul_cents is NOT NULL: when the broker sent a
  // total but no line haul, derive it (total minus the other components)
  // and say so in the payload — never invent a component out of thin air.
  const fuel = fields.fuel_surcharge_cents ?? 0;
  const accessorial = fields.accessorial_cents ?? 0;
  const total = fields.total_rate_cents ?? 0;
  const lineHaulDerived = fields.line_haul_cents === null;
  const lineHaul = fields.line_haul_cents ?? Math.max(0, total - fuel - accessorial);

  const brokerId = await matchBroker(ctx.organizationId, fields.broker_name);
  const pickupAt = dateTime(fields.pickup_date, fields.pickup_time);
  const deliveryAt = dateTime(fields.delivery_date, fields.delivery_time);

  // Revision: a load with this number already exists. New version + new
  // approval; the load itself is untouched until a human approves.
  if (validation.duplicate_loads.length > 0) {
    const existingLoad = validation.duplicate_loads[0];
    const existingVersion = await queryOne<{ document_id: string | null }>(
      `SELECT document_id FROM rate_confirmations
       WHERE organization_id = $1 AND load_id = $2 AND document_id = $3 LIMIT 1`,
      [ctx.organizationId, existingLoad.id, attachment.document_id],
    );
    if (existingVersion) {
      return { ...base, outcome: 'already_processed', load_id: existingLoad.id };
    }
    const versionRow = await queryOne<{ max_version: number }>(
      `SELECT COALESCE(MAX(version), 0) AS max_version FROM rate_confirmations
       WHERE organization_id = $1 AND load_id = $2`,
      [ctx.organizationId, existingLoad.id],
    );
    const newVersion = (versionRow?.max_version ?? 0) + 1;
    const { workflowExecutionId, agentExecutionId } = await createExecutionTrace(
      ctx,
      existingLoad.id,
      { outcome: 'revision_created', rate_confirmation_version: newVersion },
    );
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE rate_confirmations SET is_current = FALSE
         WHERE organization_id = $1 AND load_id = $2`,
        [ctx.organizationId, existingLoad.id],
      );
      await client.query(
        `INSERT INTO rate_confirmations
           (organization_id, load_id, document_id, broker_id, rate_con_number,
            line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
            currency, payment_terms_days, version, is_current, extracted_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, TRUE, now())`,
        [
          ctx.organizationId,
          existingLoad.id,
          attachment.document_id,
          brokerId,
          fields.rate_con_number,
          lineHaul,
          fuel,
          accessorial,
          total,
          'USD',
          fields.payment_terms_days,
          newVersion,
        ],
      );
    });
    const payload = approvalPayload(
      ctx,
      'rate_revision',
      fields,
      extraction.field_confidence,
      extraction.overall_confidence,
      attachment,
      validation,
      brokerId !== null,
      lineHaulDerived,
      newVersion - 1,
      newVersion,
    );
    const approvalId = await insertApproval(
      ctx,
      'load_change',
      existingLoad.id,
      workflowExecutionId,
      agentExecutionId,
      payload,
    );
    await audit({
      organization_id: ctx.organizationId,
      user_id: ctx.actor.user_id,
      actor_type: ctx.actor.actor_type,
      actor_id:
        ctx.actor.actor_type === 'system'
          ? 'load-intake-agent'
          : (ctx.actor.user_id ?? 'load-intake-agent'),
      action: 'load_intake.revision_created',
      subject_type: 'load',
      subject_id: existingLoad.id,
      details: {
        approval_id: approvalId,
        rate_confirmation_version: newVersion,
        email_message_id: ctx.message.id,
        document_id: attachment.document_id,
        overall_confidence: extraction.overall_confidence,
      },
    });
    await notifyOwners(
      ctx.organizationId,
      'approval_requested',
      `Revised rate confirmation needs approval: ${fields.load_number ?? 'load'}`,
      `Broker ${fields.broker_name ?? 'unknown'} sent a revised rate confirmation (v${newVersion}, total $${(total / 100).toFixed(2)}). The load is unchanged until you approve it.`,
      `/approvals/${approvalId}`,
    );
    return {
      ...base,
      outcome: 'revision_created',
      load_id: existingLoad.id,
      approval_id: approvalId,
      rate_confirmation_version: newVersion,
    };
  }

  // New draft load.
  const load = await queryOne<{ id: string }>(
    `INSERT INTO loads
       (organization_id, broker_id, load_number, status, equipment_type, commodity,
        weight_lbs, pieces, pickup_date, delivery_date, line_haul_cents,
        fuel_surcharge_cents, accessorial_cents, total_rate_cents, currency,
        payment_terms_days, source_message_id, source_document_id,
        extraction_confidence, idempotency_key, created_by)
     VALUES ($1, $2, $3, 'pending_approval', $4, $5, $6, $7, $8, $9, $10, $11, $12,
       $13, $14, $15, $16, $17, $18, $19, $20)
     RETURNING id`,
    [
      ctx.organizationId,
      brokerId,
      fields.load_number,
      fields.equipment_type,
      fields.commodity,
      fields.weight_lbs,
      fields.pieces,
      pickupAt,
      deliveryAt,
      lineHaul,
      fuel,
      accessorial,
      total,
      'USD',
      fields.payment_terms_days,
      ctx.message.provider_message_id,
      attachment.document_id,
      JSON.stringify(extraction.field_confidence),
      `load-intake-${attachment.document_id}`,
      ctx.actor.user_id,
    ],
  );
  const loadId = load!.id;
  await withTransaction(async (client) => {
    if (pickupAt) {
      await client.query(
        `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, address, appointment_at)
         VALUES ($1, $2, 'pickup', 1, $3, $4)`,
        [
          ctx.organizationId,
          loadId,
          JSON.stringify({ city: fields.pickup_city, state: fields.pickup_state }),
          pickupAt,
        ],
      );
    }
    if (deliveryAt) {
      await client.query(
        `INSERT INTO load_stops (organization_id, load_id, stop_type, sequence, address, appointment_at)
         VALUES ($1, $2, 'delivery', 1, $3, $4)`,
        [
          ctx.organizationId,
          loadId,
          JSON.stringify({ city: fields.delivery_city, state: fields.delivery_state }),
          deliveryAt,
        ],
      );
    }
    await client.query(
      `INSERT INTO rate_confirmations
         (organization_id, load_id, document_id, broker_id, rate_con_number,
          line_haul_cents, fuel_surcharge_cents, accessorial_cents, total_rate_cents,
          currency, payment_terms_days, version, is_current, extracted_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 1, TRUE, now())`,
      [
        ctx.organizationId,
        loadId,
        attachment.document_id,
        brokerId,
        fields.rate_con_number,
        lineHaul,
        fuel,
        accessorial,
        total,
        'USD',
        fields.payment_terms_days,
      ],
    );
    await client.query(`UPDATE documents SET load_id = $1 WHERE id = $2 AND organization_id = $3`, [
      loadId,
      attachment.document_id,
      ctx.organizationId,
    ]);
  });
  const { workflowExecutionId, agentExecutionId } = await createExecutionTrace(ctx, loadId, {
    outcome: 'draft_created',
    rate_confirmation_version: 1,
  });
  const payload = approvalPayload(
    ctx,
    'load_draft',
    fields,
    extraction.field_confidence,
    extraction.overall_confidence,
    attachment,
    validation,
    brokerId !== null,
    lineHaulDerived,
    null,
    1,
  );
  const approvalId = await insertApproval(
    ctx,
    'load_draft',
    loadId,
    workflowExecutionId,
    agentExecutionId,
    payload,
  );
  await audit({
    organization_id: ctx.organizationId,
    user_id: ctx.actor.user_id,
    actor_type: ctx.actor.actor_type,
    actor_id:
      ctx.actor.actor_type === 'system'
        ? 'load-intake-agent'
        : (ctx.actor.user_id ?? 'load-intake-agent'),
    action: 'load_intake.draft_created',
    subject_type: 'load',
    subject_id: loadId,
    details: {
      approval_id: approvalId,
      email_message_id: ctx.message.id,
      document_id: attachment.document_id,
      overall_confidence: extraction.overall_confidence,
      validation_outcome: validation.outcome,
    },
  });
  await notifyOwners(
    ctx.organizationId,
    'approval_requested',
    `Load draft needs approval: ${fields.load_number ?? 'load'}`,
    `Broker ${fields.broker_name ?? 'unknown'} — total $${(total / 100).toFixed(2)}, ${fields.pickup_city ?? ''} to ${fields.delivery_city ?? ''}. Review the extracted fields before approving.`,
    `/approvals/${approvalId}`,
  );
  return {
    ...base,
    outcome: 'draft_created',
    load_id: loadId,
    approval_id: approvalId,
    rate_confirmation_version: 1,
  };
}

/** Process one synced email message through the load-intake pipeline. */
export async function processEmailMessage(
  organizationId: string,
  messageId: string,
  actor: PipelineActor,
): Promise<PipelineResult> {
  const message = await queryOne<EmailMessageRow>(
    `SELECT id, organization_id, integration_id, provider, provider_message_id,
            from_address, subject, classification, status, duplicate_of_id, content_hash
     FROM email_messages WHERE id = $1 AND organization_id = $2`,
    [messageId, organizationId],
  );
  if (!message) throw notFound('Email message not found');

  // The sync already flagged this as a re-send: never re-process it.
  if (message.status === 'duplicate') {
    return {
      message_id: message.id,
      classification: message.classification,
      outcome: 'duplicate_skipped',
      reason: 'Message is a duplicate of an earlier message',
      duplicate_of_id: message.duplicate_of_id,
      load_id: null,
      approval_id: null,
      attachments: [],
    };
  }

  // Idempotent re-run: return the draft created the first time.
  if (message.status === 'processed') {
    const load = await queryOne<{ id: string }>(
      `SELECT id FROM loads WHERE organization_id = $1 AND source_message_id = $2 AND deleted_at IS NULL
       ORDER BY created_at ASC LIMIT 1`,
      [organizationId, message.provider_message_id],
    );
    let approvalId: string | null = null;
    if (load) {
      const approval = await queryOne<{ id: string }>(
        `SELECT id FROM approvals WHERE organization_id = $1 AND subject_id = $2
         AND subject_type IN ('load_draft', 'load_change') ORDER BY created_at DESC LIMIT 1`,
        [organizationId, load.id],
      );
      approvalId = approval?.id ?? null;
    }
    return {
      message_id: message.id,
      classification: message.classification,
      outcome: 'already_processed',
      reason: 'Message was already processed',
      duplicate_of_id: null,
      load_id: load?.id ?? null,
      approval_id: approvalId,
      attachments: [],
    };
  }

  if (message.classification !== 'rate_confirmation' && message.classification !== 'load_related') {
    await query(
      `UPDATE email_messages SET status = 'processed', updated_at = now() WHERE id = $1`,
      [message.id],
    );
    return {
      message_id: message.id,
      classification: message.classification,
      outcome: 'skipped',
      reason: `Classification '${message.classification}' is not load-related`,
      duplicate_of_id: null,
      load_id: null,
      approval_id: null,
      attachments: [],
    };
  }

  const attachments = await query<AttachmentRow>(
    `SELECT ea.id, ea.document_id, ea.filename, ea.mime_type, ea.sha256, ea.content,
            d.original_filename, d.created_at AS document_created_at
     FROM email_attachments ea LEFT JOIN documents d ON d.id = ea.document_id
     WHERE ea.organization_id = $1 AND ea.email_message_id = $2 ORDER BY ea.created_at ASC`,
    [organizationId, message.id],
  );
  if (attachments.length === 0) {
    await query(
      `UPDATE email_messages SET status = 'processed', updated_at = now() WHERE id = $1`,
      [message.id],
    );
    return {
      message_id: message.id,
      classification: message.classification,
      outcome: 'skipped',
      reason: 'Message has no attachments to extract from',
      duplicate_of_id: null,
      load_id: null,
      approval_id: null,
      attachments: [],
    };
  }

  const ctx = await loadContext(organizationId, message, actor);
  const outcomes: AttachmentOutcome[] = [];
  for (const attachment of attachments) {
    try {
      outcomes.push(await processAttachment(ctx, attachment));
    } catch (err) {
      logger.error(
        { err, message_id: message.id, attachment_id: attachment.id },
        'Load-intake pipeline failed on an attachment',
      );
      outcomes.push({
        attachment_id: attachment.id,
        document_id: attachment.document_id ?? '',
        filename: attachment.filename,
        outcome: 'extraction_failed',
        load_id: null,
        approval_id: null,
        rate_confirmation_version: null,
        overall_confidence: null,
        uncertain_fields: [],
        issues: [],
      });
    }
  }
  await query(`UPDATE email_messages SET status = 'processed', updated_at = now() WHERE id = $1`, [
    message.id,
  ]);
  const firstDraft = outcomes.find(
    (o) => o.outcome === 'draft_created' || o.outcome === 'revision_created',
  );
  return {
    message_id: message.id,
    classification: message.classification,
    outcome: 'processed',
    reason: null,
    duplicate_of_id: null,
    load_id: firstDraft?.load_id ?? null,
    approval_id: firstDraft?.approval_id ?? null,
    attachments: outcomes,
  };
}
