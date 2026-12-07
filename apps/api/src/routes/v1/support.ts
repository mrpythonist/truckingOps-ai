import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { notFound } from '../../errors';
import { requireAuth } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

/**
 * Customer support tickets (v0.3.6, tenant side): a user creates tickets
 * for their own organization, lists them, and replies. Platform Admins
 * read and reply from the admin side (routes/v1/admin.ts). A reply from
 * a customer moves an 'in_progress' ticket back to 'open' so operators
 * see it needs attention; a reply from an admin moves 'open' to
 * 'waiting_customer'.
 */
export const supportRouter = Router();

supportRouter.use(requireAuth, tenantContext, idempotency);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

async function auditAction(
  req: Request,
  action: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: 'support_ticket',
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

const ticketSchema = z.object({
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
  category: z
    .enum(['general', 'onboarding', 'integration', 'billing', 'incident', 'feedback'])
    .optional(),
});

supportRouter.post(
  '/support-tickets',
  validateBody(ticketSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof ticketSchema>;
    const ticket = await queryOne<Record<string, unknown>>(
      `INSERT INTO support_tickets (organization_id, created_by, subject, priority, category)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [
        req.user!.organization_id,
        req.user!.id,
        body.subject,
        body.priority ?? 'medium',
        body.category ?? null,
      ],
    );
    await query(
      `INSERT INTO support_ticket_messages (ticket_id, author_id, author_type, body)
       VALUES ($1, $2, 'customer', $3)`,
      [ticket!.id, req.user!.id, body.body],
    );
    await auditAction(req, 'support_ticket.create', ticket!.id as string, {
      subject: body.subject,
    });
    res.status(201).json({ data: ticket });
  },
);

supportRouter.get('/support-tickets', async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const status = typeof req.query.status === 'string' ? req.query.status : null;
  const conditions: string[] = ['t.organization_id = $1'];
  const params: unknown[] = [req.user!.organization_id];
  if (status) {
    params.push(status);
    conditions.push(`t.status = $${params.length}`);
  }
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = await query<Record<string, unknown>>(
    `SELECT t.id, t.subject, t.status, t.priority, t.created_at, t.updated_at,
            (SELECT COUNT(*)::int FROM support_ticket_messages m WHERE m.ticket_id = t.id) AS messages
     FROM support_tickets t ${where} ORDER BY t.created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM support_tickets t ${where}`,
    params,
  );
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

supportRouter.get('/support-tickets/:id', async (req: Request, res: Response) => {
  const ticket = await queryOne<Record<string, unknown>>(
    `SELECT * FROM support_tickets WHERE id = $1 AND organization_id = $2`,
    [req.params.id, req.user!.organization_id],
  );
  if (!ticket) throw notFound('Support ticket not found');
  const messages = await query<Record<string, unknown>>(
    `SELECT m.id, m.author_id, m.author_type, m.body, m.created_at,
            u.email AS author_email
     FROM support_ticket_messages m LEFT JOIN users u ON u.id = m.author_id
     WHERE m.ticket_id = $1 ORDER BY m.created_at`,
    [req.params.id],
  );
  res.status(200).json({ data: { ...ticket, messages } });
});

const replySchema = z.object({ body: z.string().min(1).max(10000) });

supportRouter.post(
  '/support-tickets/:id/reply',
  validateBody(replySchema),
  async (req: Request, res: Response) => {
    const ticket = await queryOne<{ id: string; status: string }>(
      `SELECT id, status FROM support_tickets WHERE id = $1 AND organization_id = $2`,
      [req.params.id, req.user!.organization_id],
    );
    if (!ticket) throw notFound('Support ticket not found');
    const body = req.body as z.infer<typeof replySchema>;
    const message = await queryOne<Record<string, unknown>>(
      `INSERT INTO support_ticket_messages (ticket_id, author_id, author_type, body)
       VALUES ($1, $2, 'customer', $3) RETURNING *`,
      [req.params.id, req.user!.id, body.body],
    );
    await query(
      `UPDATE support_tickets SET status = CASE WHEN status = 'in_progress' THEN 'open' ELSE status END,
        updated_at = now() WHERE id = $1`,
      [req.params.id],
    );
    await auditAction(req, 'support_ticket.reply', req.params.id, {
      message_id: message!.id as string,
    });
    res.status(201).json({ data: message });
  },
);
