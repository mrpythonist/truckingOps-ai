import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { getQueueCounts } from '../../services/queue';
import { requireAuth, requirePermission, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { query, queryOne } from '../../db';
import { notFound, validationError } from '../../errors';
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
