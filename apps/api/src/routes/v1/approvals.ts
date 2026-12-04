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
    const result = await withTransaction(async (client) => {
      const decided = await client.query(
        `UPDATE approvals SET status = $1, decided_by = $2, decision = $3,
             edits = $4, decided_at = now(), updated_at = now()
         WHERE id = $5 RETURNING id, status, decided_at`,
        [
          body.decision,
          req.user!.id,
          body.note ?? null,
          body.edits ? JSON.stringify(body.edits) : null,
          approval.id,
        ],
      );
      if (body.decision === 'approved' || body.decision === 'edited') {
        if (approval.subject_type === 'load_draft' || approval.subject_type === 'load_change') {
          await client.query(
            `UPDATE loads SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now()
             WHERE id = $2 AND organization_id = $3 AND status IN ('draft', 'pending_approval')`,
            [req.user!.id, approval.subject_id, orgId],
          );
        } else if (
          approval.subject_type === 'invoice_draft' ||
          approval.subject_type === 'invoice_submission'
        ) {
          await client.query(
            `UPDATE invoices SET status = 'approved', approved_by = $1, approved_at = now(), updated_at = now()
             WHERE id = $2 AND organization_id = $3 AND status IN ('draft', 'pending_approval')`,
            [req.user!.id, approval.subject_id, orgId],
          );
        }
      } else {
        // Rejecting creates an exception for the workflow to handle.
        const loadId =
          approval.subject_type === 'load_draft' || approval.subject_type === 'load_change'
            ? approval.subject_id
            : null;
        const invoiceId =
          approval.subject_type === 'invoice_draft' ||
          approval.subject_type === 'invoice_submission'
            ? approval.subject_id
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
        return { decided: decided.rows[0], exception_id: exception.rows[0].id as string };
      }
      return { decided: decided.rows[0], exception_id: null as string | null };
    });
    await auditAction(req, 'approval.decide', 'approval', approval.id, {
      decision: body.decision,
      subject_type: approval.subject_type,
      exception_id: result.exception_id,
    });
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
    res.status(200).json({ data: result });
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
