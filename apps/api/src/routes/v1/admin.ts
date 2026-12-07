import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { enqueueJob, getQueueCounts, type JobType } from '../../services/queue';
import { recoverStaleExecutions, STALE_EXECUTION_THRESHOLD_MINUTES } from '../../services/recoveryService';
import {
  createAssignment,
  evaluateSla,
  getQueueOverview,
  listAssignments,
  listConfigs,
  listSlaEvents,
  setAssignmentStatus,
  updateConfig,
} from '../../services/serviceManagementService';
import { setOnboardingFee, setPlanOverageRate } from '../../services/billingService';
import { getCostRates, setCostRate, setUsageLimit } from '../../services/usageService';
import {
  addIncidentUpdate,
  createIncident,
  createKbArticle,
  listFeedback,
  listKbArticles,
  setFeedbackStatus,
  setKbArticleStatus,
  updateIncident,
  updateKbArticle,
} from '../../services/supportCenterService';
import { requireAuth, requirePermission, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { query, queryOne } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

/** Queue monitoring and audit history. Platform admin and audit viewers only. */
export const adminRouter = Router();

adminRouter.use(requireAuth, tenantContext, idempotency);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

async function adminAudit(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: null,
    user_id: req.user!.id,
    actor_type: 'admin',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

adminRouter.get(
  '/contact-requests',
  requirePermission('admin:tenants:view'),
  async (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
    const offset = (page - 1) * perPage;
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const where = status ? `WHERE status = $1` : '';
    const params: unknown[] = status ? [status] : [];
    const rows = await query<Record<string, unknown>>(
      `SELECT id, type, name, email, company, fleet_size, message, status, created_at, updated_at
       FROM contact_requests ${where} ORDER BY created_at DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM contact_requests ${where}`,
      params,
    );
    const total = Number(totalRow[0]?.count ?? 0);
    await audit({
      organization_id: null,
      user_id: req.user!.id,
      actor_type: 'admin',
      actor_id: req.user!.id,
      action: 'admin.contact_requests.view',
      details: { page, status },
      ip_address: req.ip,
    });
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

// --- Internal Operations Console (v0.3.6): Platform Admin only, every read/write audited ---

adminRouter.get('/tenants', requirePlatformAdmin, async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (status) {
    params.push(status);
    conditions.push(`o.status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await query<Record<string, unknown>>(
    `SELECT o.id, o.name, o.legal_name, o.mc_number, o.dot_number, o.email, o.phone,
            o.status, o.onboarding_status, o.created_at,
            (SELECT COUNT(*)::int FROM users u WHERE u.organization_id = o.id AND u.deleted_at IS NULL) AS users,
            (SELECT COUNT(*)::int FROM support_tickets t WHERE t.organization_id = o.id AND t.status IN ('open', 'in_progress', 'waiting_customer')) AS open_tickets,
            s.plan AS subscription_plan, s.status AS subscription_status
     FROM organizations o
     LEFT JOIN subscriptions s ON s.organization_id = o.id
     ${where} ORDER BY o.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM organizations o ${where}`,
    params,
  );
  await adminAudit(req, 'admin.tenants.view', 'organization', 'list', { page, status });
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

adminRouter.get('/tenants/:id', requirePlatformAdmin, async (req: Request, res: Response) => {
  const org = await queryOne<Record<string, unknown>>(
    `SELECT o.*, s.plan AS subscription_plan, s.status AS subscription_status,
            s.monthly_price_cents, s.current_period_start, s.current_period_end
     FROM organizations o LEFT JOIN subscriptions s ON s.organization_id = o.id
     WHERE o.id = $1`,
    [req.params.id],
  );
  if (!org) throw notFound('Tenant not found');
  const users = await query<Record<string, unknown>>(
    `SELECT u.id, u.email, u.first_name, u.last_name, r.name AS role, u.totp_enabled,
            u.email_verified_at, u.created_at
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.organization_id = $1 AND u.deleted_at IS NULL ORDER BY u.created_at`,
    [req.params.id],
  );
  const usage = await query<Record<string, unknown>>(
    `SELECT metric, SUM(quantity)::text AS total FROM usage_records
     WHERE organization_id = $1 GROUP BY metric ORDER BY metric`,
    [req.params.id],
  );
  const executions = await queryOne<{ total: string; failed: string; completed: string }>(
    `SELECT COUNT(*)::text AS total,
            COUNT(*) FILTER (WHERE status IN ('failed', 'exception'))::text AS failed,
            COUNT(*) FILTER (WHERE status = 'completed')::text AS completed
     FROM workflow_executions WHERE organization_id = $1`,
    [req.params.id],
  );
  await adminAudit(req, 'admin.tenants.view', 'organization', req.params.id, {});
  res.status(200).json({ data: { ...org, users, usage, executions } });
});

const tenantPatchSchema = z.object({
  status: z.enum(['active', 'suspended', 'cancelled']).optional(),
  onboarding_status: z.enum(['pending', 'in_progress', 'complete']).optional(),
});

adminRouter.patch(
  '/tenants/:id',
  requirePlatformAdmin,
  validateBody(tenantPatchSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof tenantPatchSchema>;
    const existing = await queryOne<{ id: string; status: string; onboarding_status: string }>(
      `SELECT id, status, onboarding_status FROM organizations WHERE id = $1`,
      [req.params.id],
    );
    if (!existing) throw notFound('Tenant not found');
    if (Object.keys(body).length === 0) throw validationError('Nothing to update.');
    const fields: string[] = [];
    const params: unknown[] = [];
    const set = (sql: string, value: unknown): void => {
      params.push(value);
      fields.push(`${sql} = $${params.length}`);
    };
    if (body.status !== undefined) set('status', body.status);
    if (body.onboarding_status !== undefined) set('onboarding_status', body.onboarding_status);
    params.push(req.params.id);
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE organizations SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $${params.length} RETURNING *`,
      params,
    );
    await adminAudit(req, 'admin.tenants.update', 'organization', req.params.id, {
      from: { status: existing.status, onboarding_status: existing.onboarding_status },
      to: body,
    });
    res.status(200).json({ data: row });
  },
);

adminRouter.get('/executions', requirePlatformAdmin, async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (status) {
    params.push(status);
    conditions.push(`e.status = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await query<Record<string, unknown>>(
    `SELECT e.id, e.organization_id, o.name AS organization_name, w.key AS workflow_key,
            e.load_id, e.status, e.error, e.started_at, e.ended_at, e.created_at
     FROM workflow_executions e
     JOIN organizations o ON o.id = e.organization_id
     JOIN workflows w ON w.id = e.workflow_id
     ${where}
     ORDER BY CASE WHEN e.status IN ('failed', 'exception') THEN 0 ELSE 1 END, e.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM workflow_executions e ${where}`,
    params,
  );
  await adminAudit(req, 'admin.executions.view', 'workflow_execution', 'list', { page, status });
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

// --- Support tickets (admin side) ---

adminRouter.get('/support-tickets', requirePlatformAdmin, async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const orgId = typeof req.query.organization_id === 'string' ? req.query.organization_id : null;
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (status) {
    params.push(status);
    conditions.push(`t.status = $${params.length}`);
  }
  if (orgId) {
    params.push(orgId);
    conditions.push(`t.organization_id = $${params.length}`);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await query<Record<string, unknown>>(
    `SELECT t.id, t.organization_id, o.name AS organization_name, t.created_by,
            t.assigned_to, t.subject, t.status, t.priority, t.created_at, t.updated_at,
            (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS messages
     FROM support_tickets t JOIN organizations o ON o.id = t.organization_id
     ${where} ORDER BY t.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM support_tickets t ${where}`,
    params,
  );
  await adminAudit(req, 'admin.support_tickets.view', 'support_ticket', 'list', { page, status });
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

adminRouter.get(
  '/support-tickets/:id',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const ticket = await queryOne<Record<string, unknown>>(
      `SELECT t.*, o.name AS organization_name FROM support_tickets t
     JOIN organizations o ON o.id = t.organization_id WHERE t.id = $1`,
      [req.params.id],
    );
    if (!ticket) throw notFound('Support ticket not found');
    const messages = await query<Record<string, unknown>>(
      `SELECT m.id, m.author_id, m.author_type, m.body, m.created_at,
            u.email AS author_email
     FROM support_ticket_messages m LEFT JOIN users u ON u.id = m.author_id
     WHERE m.ticket_id = $1 ORDER BY m.created_at`,
      [req.params.id],
    );
    await adminAudit(req, 'admin.support_tickets.view', 'support_ticket', req.params.id, {});
    res.status(200).json({ data: { ...ticket, messages } });
  },
);

const ticketReplySchema = z.object({ body: z.string().min(1).max(10000) });

adminRouter.post(
  '/support-tickets/:id/reply',
  requirePlatformAdmin,
  validateBody(ticketReplySchema),
  async (req: Request, res: Response) => {
    const ticket = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM support_tickets WHERE id = $1`,
      [req.params.id],
    );
    if (!ticket) throw notFound('Support ticket not found');
    const body = req.body as z.infer<typeof ticketReplySchema>;
    const message = await queryOne<Record<string, unknown>>(
      `INSERT INTO support_ticket_messages (ticket_id, author_id, author_type, body)
       VALUES ($1, $2, 'platform_admin', $3) RETURNING *`,
      [req.params.id, req.user!.id, body.body],
    );
    await query(
      `UPDATE support_tickets SET status = CASE WHEN status = 'open' THEN 'waiting_customer' ELSE status END,
        updated_at = now() WHERE id = $1`,
      [req.params.id],
    );
    await adminAudit(req, 'admin.support_tickets.reply', 'support_ticket', req.params.id, {
      message_id: message!.id as string,
    });
    res.status(201).json({ data: message });
  },
);

const ticketPatchSchema = z.object({
  status: z.enum(['open', 'in_progress', 'waiting_customer', 'resolved', 'closed']).optional(),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  assigned_to: z.string().uuid().nullable().optional(),
});

adminRouter.patch(
  '/support-tickets/:id',
  requirePlatformAdmin,
  validateBody(ticketPatchSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof ticketPatchSchema>;
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM support_tickets WHERE id = $1`,
      [req.params.id],
    );
    if (!existing) throw notFound('Support ticket not found');
    if (Object.keys(body).length === 0) throw validationError('Nothing to update.');
    if (body.assigned_to) {
      const assignee = await queryOne<{ id: string }>(
        `SELECT id FROM users WHERE id = $1 AND deleted_at IS NULL`,
        [body.assigned_to],
      );
      if (!assignee) throw validationError('assigned_to must be an existing user.');
    }
    const fields: string[] = [];
    const params: unknown[] = [];
    const set = (sql: string, value: unknown): void => {
      params.push(value);
      fields.push(`${sql} = $${params.length}`);
    };
    if (body.status !== undefined) set('status', body.status);
    if (body.priority !== undefined) set('priority', body.priority);
    if (body.assigned_to !== undefined) set('assigned_to', body.assigned_to);
    params.push(req.params.id);
    const row = await queryOne<Record<string, unknown>>(
      `UPDATE support_tickets SET ${fields.join(', ')}, updated_at = now()
       WHERE id = $${params.length} RETURNING *`,
      params,
    );
    await adminAudit(req, 'admin.support_tickets.update', 'support_ticket', req.params.id, body);
    res.status(200).json({ data: row });
  },
);

// --- Internal notes on tenants ---

adminRouter.get('/tenants/:id/notes', requirePlatformAdmin, async (req: Request, res: Response) => {
  const org = await queryOne<{ id: string }>(`SELECT id FROM organizations WHERE id = $1`, [
    req.params.id,
  ]);
  if (!org) throw notFound('Tenant not found');
  const rows = await query<Record<string, unknown>>(
    `SELECT n.id, n.author_id, u.email AS author_email, n.title, n.body, n.created_at, n.updated_at
     FROM internal_notes n LEFT JOIN users u ON u.id = n.author_id
     WHERE n.organization_id = $1 ORDER BY n.created_at DESC`,
    [req.params.id],
  );
  await adminAudit(req, 'admin.notes.view', 'organization', req.params.id, {});
  res.status(200).json({ data: rows });
});

const noteSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
});

adminRouter.post(
  '/tenants/:id/notes',
  requirePlatformAdmin,
  validateBody(noteSchema),
  async (req: Request, res: Response) => {
    const org = await queryOne<{ id: string }>(`SELECT id FROM organizations WHERE id = $1`, [
      req.params.id,
    ]);
    if (!org) throw notFound('Tenant not found');
    const body = req.body as z.infer<typeof noteSchema>;
    const row = await queryOne<Record<string, unknown>>(
      `INSERT INTO internal_notes (organization_id, author_id, title, body)
       VALUES ($1, $2, $3, $4) RETURNING *`,
      [req.params.id, req.user!.id, body.title, body.body],
    );
    await adminAudit(req, 'admin.notes.create', 'internal_note', row!.id as string, {
      organization_id: req.params.id,
    });
    res.status(201).json({ data: row });
  },
);

adminRouter.delete('/notes/:id', requirePlatformAdmin, async (req: Request, res: Response) => {
  const note = await queryOne<{ id: string; organization_id: string }>(
    `SELECT id, organization_id FROM internal_notes WHERE id = $1`,
    [req.params.id],
  );
  if (!note) throw notFound('Internal note not found');
  await query(`DELETE FROM internal_notes WHERE id = $1`, [req.params.id]);
  await adminAudit(req, 'admin.notes.delete', 'internal_note', req.params.id, {
    organization_id: note.organization_id,
  });
  res.status(200).json({ data: { deleted: true } });
});

adminRouter.get('/queue', requirePermission('audit:view'), async (_req: Request, res: Response) => {
  const counts = await getQueueCounts();
  res.status(200).json({ queue: 'truckingops', counts });
});

// --- Dead-letter queue (v0.9.7) ---

interface DeadLetterRow {
  id: string;
  organization_id: string | null;
  job_type: string;
  job_id: string;
  payload: Record<string, unknown>;
  error: string;
  attempts: number;
  status: string;
  failed_at: string;
  retried_at: string | null;
  retried_job_id: string | null;
  created_at: string;
  updated_at: string;
}

const DEAD_LETTER_COLUMNS = `id, organization_id, job_type, job_id, payload, error, attempts,
  status, failed_at, retried_at, retried_job_id, created_at, updated_at`;

adminRouter.get(
  '/dead-letter-jobs',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (status) {
      if (!['pending', 'retried', 'discarded'].includes(status)) {
        throw validationError('status must be pending, retried, or discarded');
      }
      params.push(status);
      conditions.push(`status = $${params.length}`);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = await query<DeadLetterRow>(
      `SELECT ${DEAD_LETTER_COLUMNS} FROM dead_letter_jobs
       ${where} ORDER BY failed_at DESC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, perPage, offset],
    );
    const totalRow = await queryOne<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM dead_letter_jobs ${where}`,
      params,
    );
    await adminAudit(req, 'admin.dead_letter_jobs.view', 'dead_letter_job', 'list', {
      page,
      status,
    });
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
    });
  },
);

adminRouter.post(
  '/dead-letter-jobs/:id/retry',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const row = await queryOne<DeadLetterRow>(
      `SELECT ${DEAD_LETTER_COLUMNS} FROM dead_letter_jobs WHERE id = $1`,
      [req.params.id],
    );
    if (!row) throw notFound('Dead-letter job not found');
    if (row.status !== 'pending') {
      throw conflict(`Dead-letter job is already ${row.status}`);
    }
    // Re-enqueue the original type + payload as a fresh job. If it
    // fails again it lands in the dead-letter table as a new row;
    // this row stays 'retried' with the new job id for traceability.
    const newJobId = await enqueueJob(row.job_type as JobType, row.payload);
    const updated = await queryOne<DeadLetterRow>(
      `UPDATE dead_letter_jobs
       SET status = 'retried', retried_at = now(), retried_job_id = $1, updated_at = now()
       WHERE id = $2 RETURNING ${DEAD_LETTER_COLUMNS}`,
      [newJobId, row.id],
    );
    await adminAudit(req, 'admin.dead_letter_jobs.retry', 'dead_letter_job', row.id, {
      job_type: row.job_type,
      retried_job_id: newJobId,
    });
    res.status(200).json({ data: updated });
  },
);

adminRouter.post(
  '/dead-letter-jobs/:id/discard',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const row = await queryOne<DeadLetterRow>(
      `SELECT ${DEAD_LETTER_COLUMNS} FROM dead_letter_jobs WHERE id = $1`,
      [req.params.id],
    );
    if (!row) throw notFound('Dead-letter job not found');
    if (row.status !== 'pending') {
      throw conflict(`Dead-letter job is already ${row.status}`);
    }
    const updated = await queryOne<DeadLetterRow>(
      `UPDATE dead_letter_jobs SET status = 'discarded', updated_at = now()
       WHERE id = $1 RETURNING ${DEAD_LETTER_COLUMNS}`,
      [row.id],
    );
    await adminAudit(req, 'admin.dead_letter_jobs.discard', 'dead_letter_job', row.id, {
      job_type: row.job_type,
    });
    res.status(200).json({ data: updated });
  },
);

// --- Maintenance (v0.9.7) ---

const recoverStaleSchema = z.object({
  threshold_minutes: z.number().int().min(5).max(1440).optional(),
});

adminRouter.post(
  '/maintenance/recover-stale',
  requirePlatformAdmin,
  validateBody(recoverStaleSchema),
  async (req: Request, res: Response) => {
    const threshold =
      (req.body as { threshold_minutes?: number }).threshold_minutes ??
      STALE_EXECUTION_THRESHOLD_MINUTES;
    const result = await recoverStaleExecutions(threshold);
    await adminAudit(req, 'admin.maintenance.recover_stale', 'maintenance', 'recover-stale', {
      threshold_minutes: threshold,
      ...result,
    });
    res.status(200).json({ data: { threshold_minutes: threshold, ...result } });
  },
);

// --- Service management (v0.9.1, admin side) ---

const serviceConfigSchema = z.object({
  supervision_queue: z.enum(['shared', 'priority', 'dedicated']).optional(),
  sla_response_hours: z.number().int().positive().optional(),
  sla_resolution_hours: z.number().int().positive().optional(),
  escalation_contact_email: z.string().email().max(255).nullable().optional(),
  notes: z.string().max(5000).nullable().optional(),
});

adminRouter.get('/service-configs', requirePlatformAdmin, async (_req: Request, res: Response) => {
  const rows = await listConfigs();
  res.status(200).json({ data: rows });
});

adminRouter.patch(
  '/service-configs/:organizationId',
  requirePlatformAdmin,
  validateBody(serviceConfigSchema),
  async (req: Request, res: Response) => {
    const org = await queryOne<{ id: string }>(
      `SELECT id FROM organizations WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.organizationId],
    );
    if (!org) throw notFound('Organization not found');
    const config = await updateConfig(
      req.params.organizationId,
      req.user!.id,
      req.body as z.infer<typeof serviceConfigSchema>,
    );
    await adminAudit(req, 'admin.service_config.update', 'service_config', config.id, {
      organization_id: req.params.organizationId,
    });
    res.status(200).json({ data: config });
  },
);

adminRouter.get(
  '/supervision-assignments',
  requirePlatformAdmin,
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const orgId =
      typeof req.query.organization_id === 'string' ? req.query.organization_id : undefined;
    let rows = await listAssignments(orgId ?? null, status);
    const total = rows.length;
    rows = rows.slice(offset, offset + perPage);
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);

const assignmentSchema = z.object({
  subject_type: z.enum([
    'exception',
    'approval',
    'support_ticket',
    'payment_followup',
    'compliance_task',
    'load',
    'invoice',
  ]),
  subject_id: z.string().uuid(),
  notes: z.string().max(5000).optional(),
});

adminRouter.post(
  '/organizations/:organizationId/supervision-assignments',
  requirePlatformAdmin,
  validateBody(assignmentSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof assignmentSchema>;
    const org = await queryOne<{ id: string }>(
      `SELECT id FROM organizations WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.organizationId],
    );
    if (!org) throw notFound('Organization not found');
    const { assignment, created } = await createAssignment(
      req.params.organizationId,
      req.user!.id,
      body.subject_type,
      body.subject_id,
      body.notes,
    );
    await adminAudit(
      req,
      'admin.supervision_assignment.create',
      'supervision_assignment',
      assignment.id,
      {
        organization_id: req.params.organizationId,
        created,
      },
    );
    res.status(created ? 201 : 200).json({ data: { ...assignment, created } });
  },
);

const assignmentUpdateSchema = z.object({
  status: z.enum(['pending', 'assigned', 'in_progress', 'resolved']).optional(),
  assigned_to: z.string().uuid().optional(),
});

adminRouter.patch(
  '/supervision-assignments/:id',
  requirePlatformAdmin,
  validateBody(assignmentUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof assignmentUpdateSchema>;
    const current = await queryOne<{ status: string }>(
      `SELECT status FROM supervision_assignments WHERE id = $1`,
      [req.params.id],
    );
    if (!current) throw notFound('Supervision assignment not found');
    const updated = await setAssignmentStatus(
      null,
      req.user!.id,
      req.params.id,
      body.status ?? current.status,
      body.assigned_to,
    );
    await adminAudit(
      req,
      'admin.supervision_assignment.update',
      'supervision_assignment',
      req.params.id,
      {
        status: updated.status,
      },
    );
    res.status(200).json({ data: updated });
  },
);

adminRouter.get('/sla-events', requirePlatformAdmin, async (req: Request, res: Response) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const orgId =
    typeof req.query.organization_id === 'string' ? req.query.organization_id : undefined;
  const rows = await listSlaEvents(orgId ?? null, status);
  res.status(200).json({ data: rows });
});

const slaEvaluateSchema = z.object({
  subject_type: z.enum([
    'exception',
    'approval',
    'support_ticket',
    'payment_followup',
    'compliance_task',
    'load',
    'invoice',
  ]),
  subject_id: z.string().uuid(),
  subject_created_at: z.string().datetime(),
  responded_at: z.string().datetime().nullable().optional(),
  resolved_at: z.string().datetime().nullable().optional(),
});

adminRouter.post(
  '/organizations/:organizationId/sla-events/evaluate',
  requirePlatformAdmin,
  validateBody(slaEvaluateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof slaEvaluateSchema>;
    const events = await evaluateSla(
      req.params.organizationId,
      body.subject_type,
      body.subject_id,
      new Date(body.subject_created_at),
      body.responded_at ? new Date(body.responded_at) : null,
      body.resolved_at ? new Date(body.resolved_at) : null,
    );
    res.status(200).json({ data: events });
  },
);

adminRouter.get(
  '/supervision-queue',
  requirePlatformAdmin,
  async (_req: Request, res: Response) => {
    const overview = await getQueueOverview();
    res.status(200).json({ data: overview });
  },
);

// --- Subscription and billing (v0.9.2, admin side) ---
// Prices are hypotheses; the overage rate and the onboarding fee start
// unset and are set here by the platform, never invented by the code.

const planRateSchema = z.object({
  overage_cents_per_load: z.number().int().nonnegative().nullable(),
});

adminRouter.patch(
  '/pricing-plans/:key',
  requirePlatformAdmin,
  validateBody(planRateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof planRateSchema>;
    const plan = await setPlanOverageRate(req.params.key, body.overage_cents_per_load);
    // The plan key is not a UUID, so it cannot be the audit subject_id
    // (audit_logs.subject_id is UUID); it travels in details instead.
    await audit({
      organization_id: null,
      user_id: req.user!.id,
      actor_type: 'admin',
      actor_id: req.user!.id,
      action: 'admin.pricing_plan.update',
      subject_type: 'pricing_plan',
      subject_id: null,
      details: { plan: plan.key, overage_cents_per_load: body.overage_cents_per_load },
      ip_address: req.ip,
    });
    res.status(200).json({ data: plan });
  },
);

const onboardingFeeSchema = z.object({
  onboarding_fee_cents: z.number().int().nonnegative().nullable(),
});

adminRouter.patch(
  '/subscriptions/:id',
  requirePlatformAdmin,
  validateBody(onboardingFeeSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof onboardingFeeSchema>;
    const subscription = await setOnboardingFee(req.params.id, body.onboarding_fee_cents);
    await adminAudit(req, 'admin.subscription.update', 'subscription', subscription.id, {
      onboarding_fee_cents: body.onboarding_fee_cents,
    });
    res.status(200).json({ data: subscription });
  },
);

// --- Usage and costs (v0.9.3, admin side) ---
// Rates are set only from measured pilot costs, never from a guess.

adminRouter.get('/cost-rates', requirePlatformAdmin, async (_req: Request, res: Response) => {
  res.status(200).json({ data: await getCostRates() });
});

const costRateSchema = z.object({
  metric: z.string().min(1).max(100),
  unit_cost_cents: z.number().int().nonnegative().nullable(),
});

adminRouter.post(
  '/cost-rates',
  requirePlatformAdmin,
  validateBody(costRateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof costRateSchema>;
    const rate = await setCostRate(body.metric, body.unit_cost_cents, req.user!.id);
    await audit({
      organization_id: null,
      user_id: req.user!.id,
      actor_type: 'admin',
      actor_id: req.user!.id,
      action: 'admin.cost_rate.update',
      subject_type: 'cost_rate',
      subject_id: null,
      details: { metric: body.metric, unit_cost_cents: body.unit_cost_cents },
      ip_address: req.ip,
    });
    res.status(200).json({ data: rate });
  },
);

const usageLimitSchema = z.object({
  metric: z.string().min(1).max(100),
  limit_quantity: z.number().positive(),
  alert_at_percent: z.number().int().min(1).max(100).optional(),
});

adminRouter.post(
  '/organizations/:organizationId/usage-limits',
  requirePlatformAdmin,
  validateBody(usageLimitSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof usageLimitSchema>;
    const org = await queryOne<{ id: string }>(
      `SELECT id FROM organizations WHERE id = $1 AND deleted_at IS NULL`,
      [req.params.organizationId],
    );
    if (!org) throw notFound('Organization not found');
    const limit = await setUsageLimit(
      req.params.organizationId,
      req.user!.id,
      body.metric,
      body.limit_quantity,
      body.alert_at_percent,
    );
    await adminAudit(req, 'admin.usage_limit.set', 'usage_limit', limit.id, {
      organization_id: req.params.organizationId,
      metric: body.metric,
    });
    res.status(201).json({ data: limit });
  },
);

// --- Support center (v0.9.4, admin side) ---
// No content is seeded: articles are written here, incidents only when
// a real service problem happens.

const kbArticleSchema = z.object({
  title: z.string().min(1).max(200),
  body: z.string().min(1).max(50000),
  category: z.string().min(1).max(50).optional(),
  slug: z.string().min(1).max(100).optional(),
});

adminRouter.post(
  '/kb-articles',
  requirePlatformAdmin,
  validateBody(kbArticleSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof kbArticleSchema>;
    const article = await createKbArticle(req.user!.id, body);
    await adminAudit(req, 'admin.kb_article.create', 'kb_article', article.id, {
      slug: article.slug,
    });
    res.status(201).json({ data: article });
  },
);

adminRouter.get('/kb-articles', requirePlatformAdmin, async (req: Request, res: Response) => {
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  res.status(200).json({ data: await listKbArticles(false, category) });
});

const kbUpdateSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  body: z.string().min(1).max(50000).optional(),
  category: z.string().min(1).max(50).optional(),
});

adminRouter.patch(
  '/kb-articles/:id',
  requirePlatformAdmin,
  validateBody(kbUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof kbUpdateSchema>;
    const article = await updateKbArticle(req.params.id, body);
    await adminAudit(req, 'admin.kb_article.update', 'kb_article', article.id, {});
    res.status(200).json({ data: article });
  },
);

const kbStatusSchema = z.object({ status: z.enum(['draft', 'published']) });

adminRouter.post(
  '/kb-articles/:id/status',
  requirePlatformAdmin,
  validateBody(kbStatusSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof kbStatusSchema>;
    const article = await setKbArticleStatus(req.params.id, body.status);
    await adminAudit(req, 'admin.kb_article.status', 'kb_article', article.id, {
      status: body.status,
    });
    res.status(200).json({ data: article });
  },
);

const incidentSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().min(1).max(10000),
  severity: z.enum(['minor', 'major', 'critical']).optional(),
});

adminRouter.post(
  '/incidents',
  requirePlatformAdmin,
  validateBody(incidentSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof incidentSchema>;
    const incident = await createIncident(req.user!.id, body);
    await adminAudit(req, 'admin.incident.create', 'service_incident', incident.id, {
      severity: incident.severity,
    });
    res.status(201).json({ data: incident });
  },
);

const incidentUpdateSchema = z.object({
  status: z.enum(['investigating', 'identified', 'monitoring', 'resolved']).optional(),
  severity: z.enum(['minor', 'major', 'critical']).optional(),
  title: z.string().min(1).max(200).optional(),
  description: z.string().min(1).max(10000).optional(),
});

adminRouter.patch(
  '/incidents/:id',
  requirePlatformAdmin,
  validateBody(incidentUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof incidentUpdateSchema>;
    const incident = await updateIncident(req.params.id, body);
    await adminAudit(req, 'admin.incident.update', 'service_incident', incident.id, {
      status: incident.status,
    });
    res.status(200).json({ data: incident });
  },
);

const incidentNoteSchema = z.object({ body: z.string().min(1).max(10000) });

adminRouter.post(
  '/incidents/:id/updates',
  requirePlatformAdmin,
  validateBody(incidentNoteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof incidentNoteSchema>;
    const update = await addIncidentUpdate(req.user!.id, req.params.id, body.body);
    await adminAudit(req, 'admin.incident.update_add', 'service_incident_update', update.id, {
      incident_id: req.params.id,
    });
    res.status(201).json({ data: update });
  },
);

adminRouter.get('/feedback', requirePlatformAdmin, async (_req: Request, res: Response) => {
  res.status(200).json({ data: await listFeedback(null) });
});

const feedbackStatusSchema = z.object({
  status: z.enum(['new', 'reviewed', 'planned', 'shipped', 'declined']),
  admin_note: z.string().max(5000).optional(),
});

adminRouter.patch(
  '/feedback/:id',
  requirePlatformAdmin,
  validateBody(feedbackStatusSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof feedbackStatusSchema>;
    const feedback = await setFeedbackStatus(req.params.id, body.status, body.admin_note);
    await adminAudit(req, 'admin.feedback.status', 'customer_feedback', feedback.id, {
      status: body.status,
    });
    res.status(200).json({ data: feedback });
  },
);

adminRouter.get(
  '/audit-logs',
  requirePermission('audit:view'),
  async (req: Request, res: Response) => {
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
    const offset = (page - 1) * perPage;
    const rows = await query<Record<string, unknown>>(
      `SELECT id, actor_type, actor_id, action, subject_type, subject_id, details, ip_address, created_at
     FROM audit_logs WHERE organization_id = $1 ORDER BY created_at DESC LIMIT $2 OFFSET $3`,
      [req.user!.organization_id, perPage, offset],
    );
    const totalRow = await query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM audit_logs WHERE organization_id = $1`,
      [req.user!.organization_id],
    );
    const total = Number(totalRow[0]?.count ?? 0);
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total, total_pages: Math.ceil(total / perPage) },
    });
  },
);
