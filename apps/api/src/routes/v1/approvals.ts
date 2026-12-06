import type { PoolClient } from 'pg';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne, withTransaction } from '../../db';
import { conflict, forbidden, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import { createNotification } from '../../services/notificationService';
import {
  executeBrokerCommunication,
  markCommunicationRejected,
} from '../../services/brokerCommunicationService';
import {
  executeDriverMessage,
  markDriverMessageRejected,
} from '../../services/driverCommunicationService';
import {
  executeFollowup,
  markFollowupRejected,
} from '../../services/paymentFollowupService';
import { applyDispatchApproval, applyDispatchRejection } from '../../services/dispatchService';
import {
  executeSubmission,
  markSubmissionRejected,
  type ExecutionOutcome,
} from '../../services/invoiceSubmission';
import { checkDateOrder, checkRateArithmetic } from './loads';

/**
 * Approval Center (v0.3.4): pending approvals, detail with the subject
 * summary and supporting document metadata, approve/edit/reject with a
 * mandatory MFA step-up (financial-action MFA: a user without TOTP
 * enabled gets 403), decision history, approval policies, and manual
 * escalation. Timed auto-escalation is deferred (no scheduler runs in
 * Phase 2); escalation_after_hours is stored and honoured once the
 * Phase 3 runtime exists.
 *
 * Approvals are created by agents in Phase 3; in Phase 2 the queue is
 * empty until then. Deciding an approval has real downstream effects:
 * approve/edit marks a load_draft or invoice_draft subject 'approved'
 * (with approved_by/approved_at) when it is still draft or
 * pending_approval; rejecting creates an 'approval_rejected' exception
 * and moves a linked running workflow execution to 'exception'. The
 * workflow itself is NOT marked complete — further steps still need
 * the Phase 3 runtime.
 */
export const approvalsRouter = Router();

approvalsRouter.use(requireAuth, tenantContext, idempotency);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

async function auditAction(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

async function notifyOwners(
  req: Request,
  type: string,
  title: string,
  body: string,
  link: string,
): Promise<number> {
  const owners = await query<{ id: string }>(
    `SELECT u.id FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.organization_id = $1 AND r.name = 'Owner' AND u.deleted_at IS NULL`,
    [req.user!.organization_id],
  );
  for (const owner of owners) {
    await createNotification({
      organization_id: req.user!.organization_id,
      user_id: owner.id,
      type,
      title,
      body,
      link,
    });
  }
  return owners.length;
}

const SUBJECT_TYPES = [
  'load_draft',
  'invoice_draft',
  'outbound_email',
  'broker_communication',
  'invoice_submission',
  'load_change',
  'dispatch_assignment',
  'driver_message',
  'payment_followup',
] as const;

interface ApprovalRow {
  id: string;
  organization_id: string;
  subject_type: string;
  subject_id: string;
  workflow_execution_id: string | null;
  agent_execution_id: string | null;
  requested_by: string;
  payload: unknown;
  payload_version: number;
  status: string;
  decided_by: string | null;
  decided_by_name: string | null;
  decision: string | null;
  edits: unknown;
  decided_at: string | null;
  created_at: string;
  updated_at: string;
}

const APPROVAL_COLUMNS = `a.id, a.organization_id, a.subject_type, a.subject_id,
  a.workflow_execution_id, a.agent_execution_id, a.requested_by, a.payload,
  a.payload_version, a.status, a.decided_by,
  TRIM(u.first_name || ' ' || COALESCE(u.last_name, '')) AS decided_by_name,
  a.decision, a.edits, a.decided_at, a.created_at, a.updated_at
  FROM approvals a LEFT JOIN users u ON u.id = a.decided_by`;

// --- List and history (history before :id so 'history' is not a subject id) ---

approvalsRouter.get(
  '/approvals',
  requirePermission('approvals:view'),
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const subjectType = typeof req.query.subject_type === 'string' ? req.query.subject_type : null;
    const conditions: string[] = ['a.organization_id = $1'];
    const params: unknown[] = [req.user!.organization_id];
    if (status) {
      params.push(status);
      conditions.push(`a.status = $${params.length}`);
    }
    if (subjectType) {
      params.push(subjectType);
      conditions.push(`a.subject_type = $${params.length}`);
    }
    const where = `WHERE ${conditions.join(' AND ')}`;
    const rows = await query<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS} ${where}
     ORDER BY CASE WHEN a.status = 'pending' THEN 0 ELSE 1 END, a.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await queryOne<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM approvals a ${where}`,
      params,
    );
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
    });
  },
);

approvalsRouter.get(
  '/approvals/history',
  requirePermission('approvals:view'),
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const rows = await query<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS} WHERE a.organization_id = $1 AND a.status <> 'pending'
     ORDER BY a.decided_at DESC NULLS LAST, a.created_at DESC
     LIMIT $2 OFFSET $3`,
      [req.user!.organization_id, perPage, offset],
    );
    const totalRow = await queryOne<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM approvals WHERE organization_id = $1 AND status <> 'pending'`,
      [req.user!.organization_id],
    );
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
    });
  },
);

// --- One approval: payload, subject summary, supporting documents ---

approvalsRouter.get(
  '/approvals/:id',
  requirePermission('approvals:view'),
  async (req: Request, res: Response) => {
    const approval = await queryOne<ApprovalRow>(
      `SELECT ${APPROVAL_COLUMNS} WHERE a.id = $1 AND a.organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!approval) throw notFound('Approval not found');
    let subject: Record<string, unknown> | null = null;
    let documents: Record<string, unknown>[] = [];
    if (approval.subject_type === 'load_draft' || approval.subject_type === 'load_change') {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT id, load_number, status, broker_id, customer_id, driver_id, truck_id,
              equipment_type, commodity, weight_lbs, pickup_date, delivery_date,
              total_rate_cents, currency, created_at
       FROM loads WHERE id = $1 AND organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
      documents = await query<Record<string, unknown>>(
        `SELECT id, type, original_filename, mime_type, size_bytes, malware_scan_status, created_at
       FROM documents WHERE load_id = $1 AND organization_id = $2 AND deleted_at IS NULL ORDER BY created_at`,
        [approval.subject_id, req.user!.organization_id],
      );
    } else if (approval.subject_type === 'dispatch_assignment') {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT a.id, a.load_id, a.driver_id, a.truck_id, a.trailer_id, a.status,
                a.score, a.instructions, a.created_at,
                l.load_number, l.status AS load_status
         FROM dispatch_assignments a
         JOIN loads l ON l.id = a.load_id
         WHERE a.id = $1 AND a.organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
    } else if (approval.subject_type === 'broker_communication') {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT c.id, c.load_id, c.direction, c.kind, c.subject, c.status,
                c.recipient, c.created_at, l.load_number
         FROM broker_communications c
         LEFT JOIN loads l ON l.id = c.load_id
         WHERE c.id = $1 AND c.organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
    } else if (approval.subject_type === 'driver_message') {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT m.id, m.driver_id, m.load_id, m.kind, m.channel, m.subject,
                m.status, m.created_at, l.load_number,
                d.first_name || ' ' || d.last_name AS driver_name
         FROM driver_messages m
         LEFT JOIN loads l ON l.id = m.load_id
         LEFT JOIN drivers d ON d.id = m.driver_id
         WHERE m.id = $1 AND m.organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
    } else if (approval.subject_type === 'payment_followup') {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT f.id, f.invoice_id, f.load_id, f.kind, f.status, f.recipient,
                f.subject, f.body_text, f.scheduled_for, f.created_at,
                i.invoice_number, i.total_cents, i.currency, i.due_date, l.load_number
         FROM payment_followups f
         JOIN invoices i ON i.id = f.invoice_id
         LEFT JOIN loads l ON l.id = f.load_id
         WHERE f.id = $1 AND f.organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
    } else if (
      approval.subject_type === 'invoice_draft' ||
      approval.subject_type === 'invoice_submission'
    ) {
      subject = await queryOne<Record<string, unknown>>(
        `SELECT id, load_id, invoice_number, status, total_cents, currency, issue_date,
              due_date, submitted_via, created_at
       FROM invoices WHERE id = $1 AND organization_id = $2`,
        [approval.subject_id, req.user!.organization_id],
      );
      if (subject?.load_id) {
        documents = await query<Record<string, unknown>>(
          `SELECT id, type, original_filename, mime_type, size_bytes, malware_scan_status, created_at
         FROM documents WHERE load_id = $1 AND organization_id = $2 AND deleted_at IS NULL ORDER BY created_at`,
          [subject.load_id, req.user!.organization_id],
        );
      }
    }
    res.status(200).json({ data: { ...approval, subject, documents } });
  },
);

// --- Decide: approve, edit, or reject. MFA step-up is mandatory. ---

const decideSchema = z.object({
  decision: z.enum(['approved', 'edited', 'rejected']),
  edits: z.record(z.unknown()).optional(),
  note: z.string().max(2000).optional(),
});

/**
 * Whitelisted load fields a human may correct when approving with edits
 * (v0.4.4). Anything outside this list is rejected: the approval payload
 * is not a free-form load editor. Association ids must belong to the
 * caller's organization. Rate arithmetic and date order are re-checked on
 * the merged values, exactly as on load creation.
 */
const loadEditsSchema = z
  .object({
    commodity: z.string().max(500).nullable().optional(),
    weight_lbs: z.number().int().positive().nullable().optional(),
    pieces: z.number().int().positive().nullable().optional(),
    equipment_type: z.string().max(200).nullable().optional(),
    pickup_date: z.string().datetime({ offset: true }).nullable().optional(),
    delivery_date: z.string().datetime({ offset: true }).nullable().optional(),
    line_haul_cents: z.number().int().nonnegative().nullable().optional(),
    fuel_surcharge_cents: z.number().int().nonnegative().nullable().optional(),
    accessorial_cents: z.number().int().nonnegative().nullable().optional(),
    total_rate_cents: z.number().int().nonnegative().nullable().optional(),
    currency: z.string().length(3).nullable().optional(),
    payment_terms_days: z.number().int().positive().nullable().optional(),
    broker_id: z.string().uuid().nullable().optional(),
    customer_id: z.string().uuid().nullable().optional(),
    driver_id: z.string().uuid().nullable().optional(),
    truck_id: z.string().uuid().nullable().optional(),
  })
  .strict();

type LoadEdits = z.infer<typeof loadEditsSchema>;

const ASSOCIATION_TABLES: Record<string, string> = {
  broker_id: 'brokers',
  customer_id: 'customers',
  driver_id: 'drivers',
  truck_id: 'trucks',
};

async function applyLoadEdits(
  client: PoolClient,
  organizationId: string,
  loadId: string,
  edits: LoadEdits,
): Promise<Record<string, unknown>> {
  for (const [field, table] of Object.entries(ASSOCIATION_TABLES)) {
    const value = edits[field as keyof LoadEdits];
    if (typeof value === 'string') {
      const row = await client.query(
        `SELECT id FROM ${table} WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
        [value, organizationId],
      );
      if (row.rowCount === 0) {
        throw validationError(`${field} does not belong to this organization`);
      }
    }
  }
  const current = await client.query(
    `SELECT pickup_date, delivery_date, line_haul_cents, fuel_surcharge_cents,
            accessorial_cents, total_rate_cents
     FROM loads WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
    [loadId, organizationId],
  );
  if (current.rowCount === 0) throw notFound('Load not found');
  const row = current.rows[0] as Record<string, unknown>;
  const merged = { ...row, ...edits };
  checkDateOrder(
    (merged.pickup_date ?? null) as string | Date | null,
    (merged.delivery_date ?? null) as string | Date | null,
  );
  checkRateArithmetic(
    (merged.line_haul_cents ?? null) as number | null,
    (merged.fuel_surcharge_cents ?? null) as number | null,
    (merged.accessorial_cents ?? null) as number | null,
    (merged.total_rate_cents ?? null) as number | null,
  );
  const fields: string[] = [];
  const params: unknown[] = [];
  const set = (sql: string, value: unknown): void => {
    params.push(value);
    fields.push(`${sql} = $${params.length}`);
  };
  for (const [key, value] of Object.entries(edits)) {
    set(key, value);
  }
  if (fields.length === 0) return row;
  params.push(loadId);
  const updated = await client.query(
    `UPDATE loads SET ${fields.join(', ')}, updated_at = now()
     WHERE id = $${params.length} RETURNING *`,
    params,
  );
  return updated.rows[0] as Record<string, unknown>;
}

/**
 * Apply an approved rate revision (v0.4.4): the pipeline stored the new
 * rate on a versioned `rate_confirmations` row but left the load's own
 * columns untouched. Approving the `load_change` applies those columns.
 * The load status is deliberately NOT touched here: the load's own
 * `load_draft` approval still decides whether it becomes approved.
 */
async function applyRateRevision(
  client: PoolClient,
  organizationId: string,
  loadId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const fields = payload.extracted_fields as Record<string, unknown> | undefined;
  if (!fields) return;
  const fuel = (fields.fuel_surcharge_cents as number | null) ?? 0;
  const accessorial = (fields.accessorial_cents as number | null) ?? 0;
  const total = fields.total_rate_cents as number | null;
  const lineHaul =
    (fields.line_haul_cents as number | null) ??
    (total !== null ? Math.max(0, total - fuel - accessorial) : null);
  await client.query(
    `UPDATE loads SET line_haul_cents = $1, fuel_surcharge_cents = $2,
       accessorial_cents = $3, total_rate_cents = $4, currency = $5,
       payment_terms_days = $6, updated_at = now()
     WHERE id = $7 AND organization_id = $8 AND deleted_at IS NULL`,
    [
      lineHaul,
      fuel,
      accessorial,
      total,
      (fields.currency as string | null) ?? 'USD',
      (fields.payment_terms_days as number | null) ?? null,
      loadId,
      organizationId,
    ],
  );
}

approvalsRouter.post(
  '/approvals/:id/decide',
  requirePermission('approvals:decide'),
  validateBody(decideSchema),
  async (req: Request, res: Response) => {
    if (!req.user!.totp_enabled) {
      throw forbidden('MFA is required to decide approvals. Enable MFA first.');
    }
    const body = req.body as z.infer<typeof decideSchema>;
    if (body.decision === 'edited' && !body.edits) {
      throw validationError('An edited decision requires an "edits" object.');
    }
    const approval = await queryOne<ApprovalRow>(
      `SELECT * FROM approvals WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!approval) throw notFound('Approval not found');
    if (approval.status !== 'pending') {
      throw conflict(`Approval has already been decided (${approval.status}).`);
    }
    const orgId = req.user!.organization_id;
    // Financial approval policies (v0.6.6): an enabled policy for this
    // subject type can require a role. The policy CRUD existed since
    // v0.3.4 but the decide path ignored it — stored policies had no
    // effect. A missing or disabled policy means anyone with
    // approvals:decide (and MFA) may decide, as before.
    const policy = await queryOne<{
      required_role_id: string | null;
      required_role_name: string | null;
    }>(
      `SELECT p.required_role_id, r.name AS required_role_name
       FROM approval_policies p LEFT JOIN roles r ON r.id = p.required_role_id
       WHERE p.organization_id = $1 AND p.subject_type = $2 AND p.enabled = TRUE`,
      [orgId, approval.subject_type],
    );
    if (policy?.required_role_id && req.user!.role_id !== policy.required_role_id) {
      throw forbidden(
        `This approval requires the ${policy.required_role_name ?? 'required'} role.`,
      );
    }
    // For load subjects, an 'edited' decision must carry whitelisted,
    // valid edits; anything else is rejected before the decision lands.
    let loadEdits: LoadEdits | null = null;
    const isLoadSubject =
      approval.subject_type === 'load_draft' || approval.subject_type === 'load_change';
    if (body.decision === 'edited' && isLoadSubject) {
      const parsed = loadEditsSchema.safeParse(body.edits ?? {});
      if (!parsed.success) {
        throw validationError(
          `Invalid load edits: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
        );
      }
      loadEdits = parsed.data;
    }
    // Invoice approvals do not support edits: the edits would be stored
    // on the approval but never applied to the invoice. The approver
    // approves, rejects, or returns the draft for changes instead.
    const isInvoiceSubject =
      approval.subject_type === 'invoice_draft' || approval.subject_type === 'invoice_submission';
    if (body.decision === 'edited' && isInvoiceSubject) {
      throw validationError(
        'Invoice approvals do not support edits: approve the draft, reject it, or return it to draft for changes.',
      );
    }
    // Dispatch approvals do not support edits either: an edit stored
    // on the approval would never reach the assignment or the load.
    if (body.decision === 'edited' && approval.subject_type === 'dispatch_assignment') {
      throw validationError(
        'Dispatch approvals do not support edits: approve the assignment, reject it, or cancel it and create a new one.',
      );
    }
    // Broker communication approvals do not support edits either: an
    // edit stored on the approval would never reach the draft.
    if (body.decision === 'edited' && approval.subject_type === 'broker_communication') {
      throw validationError(
        'Broker communication approvals do not support edits: approve the draft, reject it, or cancel it and draft a new one.',
      );
    }
    // Driver message approvals do not support edits either: an edit
    // stored on the approval would never reach the message.
    if (body.decision === 'edited' && approval.subject_type === 'driver_message') {
      throw validationError(
        'Driver message approvals do not support edits: approve the message, reject it, or cancel it and create a new one.',
      );
    }
    // Payment follow-up approvals do not support edits either: the
    // follow-up text is generated from invoice facts, and an edit stored
    // on the approval would never reach the follow-up.
    if (body.decision === 'edited' && approval.subject_type === 'payment_followup') {
      throw validationError(
        'Payment follow-up approvals do not support edits: approve the follow-up, reject it, or cancel it and prepare a new one.',
      );
    }
    const result = await withTransaction(async (client) => {
      const decided = await client.query(
        `UPDATE approvals SET status = $1, decided_by = $2, decision = $3,
             edits = $4, decided_at = now(), updated_at = now()
         WHERE id = $5 RETURNING id, status, decision, decided_at`,
        [
          body.decision,
          req.user!.id,
          body.decision,
          body.edits ? JSON.stringify(body.edits) : null,
          approval.id,
        ],
      );
      let rateRevisionApplied = false;
      if (body.decision === 'approved' || body.decision === 'edited') {
        if (approval.subject_type === 'load_draft') {
          if (loadEdits) {
            await applyLoadEdits(client, orgId, approval.subject_id, loadEdits);
          }
          await client.query(
            `UPDATE loads SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now()
             WHERE id = $2 AND organization_id = $3 AND status IN ('draft', 'pending_approval')`,
            [req.user!.id, approval.subject_id, orgId],
          );
        } else if (approval.subject_type === 'load_change') {
          const payload = (approval.payload ?? {}) as Record<string, unknown>;
          if (payload.kind === 'rate_revision') {
            await applyRateRevision(client, orgId, approval.subject_id, payload);
            rateRevisionApplied = true;
          }
          if (loadEdits) {
            await applyLoadEdits(client, orgId, approval.subject_id, loadEdits);
          }
          // No status change: the load's own load_draft approval decides
          // whether it becomes approved.
        } else if (approval.subject_type === 'invoice_draft') {
          await client.query(
            `UPDATE invoices SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now()
             WHERE id = $2 AND organization_id = $3 AND status IN ('draft', 'pending_approval')`,
            [req.user!.id, approval.subject_id, orgId],
          );
        } else if (approval.subject_type === 'dispatch_assignment') {
          // Approval IS the dispatch authorization: the assignment and
          // the load move together in this transaction. A load that is
          // not 'approved' rolls the whole decision back (see
          // dispatchService.applyDispatchApproval).
          await applyDispatchApproval(client, orgId, req.user!.id, approval.subject_id);
        }
        // invoice_submission: the invoice is already approved; the
        // submission itself executes after this transaction commits
        // (see below) — approval is not delivery.
      } else {
        // Rejecting creates an exception for the workflow to handle.
        const loadId =
          approval.subject_type === 'load_draft' || approval.subject_type === 'load_change'
            ? approval.subject_id
            : approval.subject_type === 'dispatch_assignment'
              ? ((
                  await client.query<{ load_id: string }>(
                    `SELECT load_id FROM dispatch_assignments WHERE id = $1 AND organization_id = $2`,
                    [approval.subject_id, orgId],
                  )
                ).rows[0]?.load_id ?? null)
              : approval.subject_type === 'broker_communication'
                ? ((
                    await client.query<{ load_id: string | null }>(
                      `SELECT load_id FROM broker_communications WHERE id = $1 AND organization_id = $2`,
                      [approval.subject_id, orgId],
                    )
                  ).rows[0]?.load_id ?? null)
                : approval.subject_type === 'driver_message'
                  ? ((
                      await client.query<{ load_id: string | null }>(
                        `SELECT load_id FROM driver_messages WHERE id = $1 AND organization_id = $2`,
                        [approval.subject_id, orgId],
                      )
                    ).rows[0]?.load_id ?? null)
                  : approval.subject_type === 'payment_followup'
                    ? ((
                        await client.query<{ load_id: string | null }>(
                          `SELECT load_id FROM payment_followups WHERE id = $1 AND organization_id = $2`,
                          [approval.subject_id, orgId],
                        )
                      ).rows[0]?.load_id ?? null)
                    : null;
        if (approval.subject_type === 'dispatch_assignment') {
          await applyDispatchRejection(client, orgId, req.user!.id, approval.subject_id);
        }
        const invoiceId =
          approval.subject_type === 'invoice_draft' ||
          approval.subject_type === 'invoice_submission'
            ? approval.subject_id
            : approval.subject_type === 'payment_followup'
              ? ((
                  await client.query<{ invoice_id: string }>(
                    `SELECT invoice_id FROM payment_followups WHERE id = $1 AND organization_id = $2`,
                    [approval.subject_id, orgId],
                  )
                ).rows[0]?.invoice_id ?? null)
              : null;
        const exception = await client.query(
          `INSERT INTO exceptions (organization_id, load_id, invoice_id, workflow_execution_id,
              type, severity, status, title, detail)
           VALUES ($1, $2, $3, $4, 'approval_rejected', 'medium', 'open',
             $5, $6) RETURNING id`,
          [
            orgId,
            loadId,
            invoiceId,
            approval.workflow_execution_id,
            `Approval rejected: ${approval.subject_type}`,
            JSON.stringify({ approval_id: approval.id, note: body.note ?? null }),
          ],
        );
        if (approval.workflow_execution_id) {
          await client.query(
            `UPDATE workflow_executions SET status = 'exception', error = 'Approval was rejected.',
             updated_at = now()
             WHERE id = $1 AND organization_id = $2 AND status IN ('running', 'awaiting_approval')`,
            [approval.workflow_execution_id, orgId],
          );
        }
        return {
          decided: decided.rows[0],
          exception_id: exception.rows[0].id as string,
          rate_revision_applied: false,
          applied_edits: null,
        };
      }
      return {
        decided: decided.rows[0],
        exception_id: null as string | null,
        rate_revision_applied: rateRevisionApplied,
        applied_edits: loadEdits,
      };
    });
    await auditAction(req, 'approval.decide', 'approval', approval.id, {
      decision: body.decision,
      subject_type: approval.subject_type,
      exception_id: result.exception_id,
      note: body.note ?? null,
      applied_edits: loadEdits,
      rate_revision_applied: result.rate_revision_applied,
    });
    // An approved invoice_submission executes after the decision
    // commits: the approval is not the delivery. Execution talks to
    // QuickBooks or the mailer, so it cannot run inside the decision
    // transaction; a failure is recorded on the submission (failed,
    // retriable) and reported here, not hidden.
    let submissionExecution: (ExecutionOutcome & { submission_id: string }) | null = null;
    let communicationExecution: {
      communication_id: string;
      status: string;
      recipient: string | null;
      transport: string;
      error?: string;
    } | null = null;
    if (approval.subject_type === 'broker_communication') {
      const communicationId = (approval.payload as Record<string, unknown> | null)
        ?.communication_id as string | undefined;
      if (communicationId) {
        if (body.decision === 'approved') {
          try {
            const outcome = await executeBrokerCommunication(orgId, req.user!.id, communicationId);
            communicationExecution = { communication_id: communicationId, ...outcome };
          } catch (err) {
            communicationExecution = {
              communication_id: communicationId,
              status: 'failed',
              recipient: null,
              transport: 'log',
              error: err instanceof Error ? err.message : 'Unknown communication error',
            };
          }
        } else if (body.decision === 'rejected') {
          await markCommunicationRejected(orgId, req.user!.id, communicationId);
        }
      }
    }
    let driverMessageExecution: {
      message_id: string;
      status: string;
      recipient: string;
      transport: string;
      channel: string;
      error?: string;
    } | null = null;
    if (approval.subject_type === 'driver_message') {
      const messageId = (approval.payload as Record<string, unknown> | null)?.message_id as
        string | undefined;
      if (messageId) {
        if (body.decision === 'approved') {
          try {
            const outcome = await executeDriverMessage(orgId, req.user!.id, messageId);
            driverMessageExecution = { message_id: messageId, ...outcome };
          } catch (err) {
            driverMessageExecution = {
              message_id: messageId,
              status: 'failed',
              recipient: '',
              transport: 'log',
              channel: '',
              error: err instanceof Error ? err.message : 'Unknown message error',
            };
          }
        } else if (body.decision === 'rejected') {
          await markDriverMessageRejected(orgId, req.user!.id, messageId);
        }
      }
    }
    let followupExecution: {
      followup_id: string;
      status: string;
      recipient: string;
      transport: string;
      error?: string;
    } | null = null;
    if (approval.subject_type === 'payment_followup') {
      const followupId = (approval.payload as Record<string, unknown> | null)?.followup_id as
        string | undefined;
      if (followupId) {
        if (body.decision === 'approved') {
          try {
            const outcome = await executeFollowup(orgId, req.user!.id, followupId);
            followupExecution = { followup_id: followupId, ...outcome };
          } catch (err) {
            followupExecution = {
              followup_id: followupId,
              status: 'failed',
              recipient: '',
              transport: 'log',
              error: err instanceof Error ? err.message : 'Unknown follow-up error',
            };
          }
        } else if (body.decision === 'rejected') {
          await markFollowupRejected(orgId, req.user!.id, followupId);
        }
      }
    }
    if (approval.subject_type === 'invoice_submission') {
      const submissionId = (approval.payload as Record<string, unknown> | null)?.submission_id as
        string | undefined;
      if (submissionId) {
        if (body.decision === 'approved') {
          try {
            const outcome = await executeSubmission(orgId, req.user!.id, submissionId);
            submissionExecution = { submission_id: submissionId, ...outcome };
          } catch (err) {
            submissionExecution = {
              submission_id: submissionId,
              status: 'failed',
              external_reference: null,
              transport: null,
              error: err instanceof Error ? err.message : 'Unknown submission error',
            };
          }
        } else if (body.decision === 'rejected') {
          await markSubmissionRejected(orgId, submissionId);
        }
      }
    }
    if (result.exception_id) {
      // A rejection creates an exception; the Owners are notified in-app
      // (v0.3.5: exception notifications).
      await notifyOwners(
        req,
        'exception_created',
        `Approval rejected: ${approval.subject_type}`,
        `An approval requested by ${approval.requested_by} was rejected.${body.note ? ` Note: ${body.note}` : ''}`,
        `/exceptions/${result.exception_id}`,
      );
    }
    res.status(200).json({
      data:
        followupExecution || approval.subject_type === 'payment_followup'
          ? { ...result, followup_execution: followupExecution }
          : submissionExecution || approval.subject_type === 'invoice_submission'
            ? { ...result, submission_execution: submissionExecution }
            : communicationExecution || approval.subject_type === 'broker_communication'
              ? { ...result, communication_execution: communicationExecution }
              : driverMessageExecution || approval.subject_type === 'driver_message'
                ? { ...result, driver_message_execution: driverMessageExecution }
                : result,
    });
  },
);

// --- Manual escalation (timed auto-escalation is deferred to Phase 3) ---

approvalsRouter.post(
  '/approvals/:id/escalate',
  requirePermission('approvals:decide'),
  async (req: Request, res: Response) => {
    const approval = await queryOne<ApprovalRow>(
      `SELECT * FROM approvals WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!approval) throw notFound('Approval not found');
    if (approval.status !== 'pending') {
      throw conflict(
        `Only a pending approval can be escalated (current status: ${approval.status}).`,
      );
    }
    const notified = await notifyOwners(
      req,
      'approval_escalated',
      `Approval escalated: ${approval.subject_type}`,
      `An approval requested by ${approval.requested_by} is still pending and was escalated.`,
      `/approvals/${approval.id}`,
    );
    await auditAction(req, 'approval.escalate', 'approval', approval.id, {
      subject_type: approval.subject_type,
      notified_owners: notified,
    });
    res.status(200).json({ data: { escalated: true, notified_owners: notified } });
  },
);

// --- Approval policies ---

const policySchema = z.object({
  subject_type: z.enum(SUBJECT_TYPES),
  required_role_id: z.string().uuid().nullable().optional(),
  escalation_after_hours: z.number().int().positive().nullable().optional(),
  enabled: z.boolean().optional(),
});

approvalsRouter.get(
  '/approval-policies',
  requirePermission('approvals:view'),
  async (req: Request, res: Response) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT p.id, p.organization_id, p.subject_type, p.required_role_id, r.name AS required_role_name,
            p.escalation_after_hours, p.enabled, p.created_at, p.updated_at
     FROM approval_policies p LEFT JOIN roles r ON r.id = p.required_role_id
     WHERE p.organization_id = $1 ORDER BY p.subject_type`,
      [req.user!.organization_id],
    );
    res.status(200).json({ data: rows });
  },
);

approvalsRouter.post(
  '/approval-policies',
  requirePermission('approvals:configure'),
  validateBody(policySchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof policySchema>;
    if (body.required_role_id) {
      const role = await queryOne<{ id: string }>(
        `SELECT id FROM roles WHERE id = $1 AND organization_id IS NULL`,
        [body.required_role_id],
      );
      if (!role) throw validationError('required_role_id must be a platform role.');
    }
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM approval_policies WHERE organization_id = $1 AND subject_type = $2`,
      [req.user!.organization_id, body.subject_type],
    );
    if (existing) throw conflict('A policy for this subject type already exists.');
    const row = await queryOne<Record<string, unknown>>(
      `INSERT INTO approval_policies (organization_id, subject_type, required_role_id,
          escalation_after_hours, enabled)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [
        req.user!.organization_id,
        body.subject_type,
        body.required_role_id ?? null,
        body.escalation_after_hours ?? null,
        body.enabled ?? true,
      ],
    );
    await auditAction(req, 'approval_policy.create', 'approval_policy', row!.id as string, {
      subject_type: body.subject_type,
    });
    res.status(201).json({ data: row });
  },
);

approvalsRouter.patch(
  '/approval-policies/:id',
  requirePermission('approvals:configure'),
  validateBody(policySchema.partial()),
  async (req: Request, res: Response) => {
    const body = req.body as Partial<z.infer<typeof policySchema>>;
    const existing = await queryOne<Record<string, unknown>>(
      `SELECT * FROM approval_policies WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!existing) throw notFound('Approval policy not found');
    if (body.required_role_id !== undefined && body.required_role_id !== null) {
      const role = await queryOne<{ id: string }>(
        `SELECT id FROM roles WHERE id = $1 AND organization_id IS NULL`,
        [body.required_role_id],
      );
      if (!role) throw validationError('required_role_id must be a platform role.');
    }
    const fields: string[] = [];
    const params: unknown[] = [];
    const set = (sql: string, value: unknown): void => {
      params.push(value);
      fields.push(`${sql} = $${params.length}`);
    };
    if (body.subject_type !== undefined) set('subject_type', body.subject_type);
    if (body.required_role_id !== undefined) set('required_role_id', body.required_role_id);
    if (body.escalation_after_hours !== undefined)
      set('escalation_after_hours', body.escalation_after_hours);
    if (body.enabled !== undefined) set('enabled', body.enabled);
    if (fields.length === 0) throw validationError('Nothing to update.');
    const dup = await queryOne<{ id: string }>(
      `SELECT id FROM approval_policies WHERE organization_id = $1 AND subject_type = $2 AND id <> $3`,
      [req.user!.organization_id, body.subject_type ?? existing.subject_type, req.params.id],
    );
    if (dup) throw conflict('A policy for this subject type already exists.');
    params.push(req.params.id);
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE approval_policies SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $${params.length} RETURNING *`,
      params,
    );
    await auditAction(req, 'approval_policy.update', 'approval_policy', req.params.id, {});
    res.status(200).json({ data: row });
  },
);

approvalsRouter.delete(
  '/approval-policies/:id',
  requirePermission('approvals:configure'),
  async (req: Request, res: Response) => {
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM approval_policies WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!existing) throw notFound('Approval policy not found');
    await query(`DELETE FROM approval_policies WHERE id = $1`, [req.params.id]);
    await auditAction(req, 'approval_policy.delete', 'approval_policy', req.params.id, {});
    res.status(200).json({ data: { deleted: true } });
  },
);
