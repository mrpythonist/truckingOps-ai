import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

/**
 * Activity and notifications (v0.3.5). The activity feed is a unified,
 * tenant-scoped view over real rows only: audit log entries, workflow
 * executions, approval decisions, and exceptions. Nothing is fabricated:
 * an empty feed means nothing has happened yet. Notifications are rows in
 * `notifications`; a user sees their own plus org-wide ones. Email is
 * logged only (EMAIL_MODE=log) via services/notificationService.ts —
 * no provider is wired.
 */
export const activityRouter = Router();

activityRouter.use(requireAuth, tenantContext, idempotency);

function pagination(req: Request): { page: number; perPage: number; offset: number } {
  const page = Math.max(1, Number(req.query.page ?? 1) || 1);
  const perPage = Math.min(100, Math.max(1, Number(req.query.per_page ?? 25) || 25));
  return { page, perPage, offset: (page - 1) * perPage };
}

// --- Activity feed ---

activityRouter.get(
  '/activity',
  requirePermission('activity:view'),
  async (req: Request, res: Response) => {
    const { page, perPage, offset } = pagination(req);
    const kind = typeof req.query.kind === 'string' ? req.query.kind : null;
    const orgId = req.user!.organization_id;
    const rows = await query<Record<string, unknown>>(
      `SELECT * FROM (
       SELECT 'audit' AS kind, a.id, a.action AS title, a.subject_type, a.subject_id::text AS subject_id,
              a.actor_id::text AS actor_id, NULL::text AS status, a.created_at
       FROM audit_logs a WHERE a.organization_id = $1
       UNION ALL
       SELECT 'workflow_execution' AS kind, e.id,
              ('Workflow ' || w.key || ' ' || e.status) AS title,
              'workflow_execution' AS subject_type, e.id::text AS subject_id,
              NULL::text AS actor_id, e.status, e.created_at
       FROM workflow_executions e JOIN workflows w ON w.id = e.workflow_id
       WHERE e.organization_id = $1
       UNION ALL
       SELECT 'approval' AS kind, ap.id,
              ('Approval ' || ap.subject_type || ' ' || ap.status) AS title,
              'approval' AS subject_type, ap.id::text AS subject_id,
              ap.decided_by::text AS actor_id, ap.status, COALESCE(ap.decided_at, ap.created_at) AS created_at
       FROM approvals ap WHERE ap.organization_id = $1
       UNION ALL
       SELECT 'exception' AS kind, ex.id, ex.title,
              'exception' AS subject_type, ex.id::text AS subject_id,
              ex.assigned_to::text AS actor_id, ex.status, ex.created_at
       FROM exceptions ex WHERE ex.organization_id = $1
     ) feed
     WHERE ($2::text IS NULL OR kind = $2)
     ORDER BY created_at DESC
     LIMIT $3 OFFSET $4`,
      [orgId, kind, perPage, offset],
    );
    const totalRow = await queryOne<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM (
       SELECT id FROM audit_logs WHERE organization_id = $1
       UNION ALL SELECT id FROM workflow_executions WHERE organization_id = $1
       UNION ALL SELECT id FROM approvals WHERE organization_id = $1
       UNION ALL SELECT id FROM exceptions WHERE organization_id = $1
     ) all_rows`,
      [orgId],
    );
    res.status(200).json({
      data: rows,
      pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
    });
  },
);

// --- Notifications ---

activityRouter.get('/notifications', async (req: Request, res: Response) => {
  const { page, perPage, offset } = pagination(req);
  const unreadOnly = req.query.unread === 'true';
  const conditions: string[] = ['organization_id = $1', '(user_id = $2 OR user_id IS NULL)'];
  const params: unknown[] = [req.user!.organization_id, req.user!.id];
  if (unreadOnly) conditions.push('read_at IS NULL');
  const where = `WHERE ${conditions.join(' AND ')}`;
  const rows = await query<Record<string, unknown>>(
    `SELECT id, organization_id, user_id, type, title, body, link, read_at, created_at
     FROM notifications ${where}
     ORDER BY read_at IS NULL DESC, created_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, perPage, offset],
  );
  const totalRow = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM notifications ${where}`,
    params,
  );
  res.status(200).json({
    data: rows,
    pagination: { page, per_page: perPage, total: Number(totalRow?.count ?? 0) },
  });
});

activityRouter.post('/notifications/:id/read', async (req: Request, res: Response) => {
  const row = await queryOne<{ id: string }>(
    `UPDATE notifications SET read_at = now()
     WHERE id = $1 AND organization_id = $2 AND (user_id = $3 OR user_id IS NULL) AND read_at IS NULL
     RETURNING id`,
    [req.params.id, req.user!.organization_id, req.user!.id],
  );
  if (!row) {
    const exists = await queryOne<{ id: string }>(
      `SELECT id FROM notifications WHERE id = $1 AND organization_id = $2 AND (user_id = $3 OR user_id IS NULL)`,
      [req.params.id, req.user!.organization_id, req.user!.id],
    );
    if (!exists) throw notFound('Notification not found');
    return res.status(200).json({ data: { id: exists.id, already_read: true } });
  }
  res.status(200).json({ data: { id: row.id, read: true } });
});

// --- Notification preferences ---

const DEFAULT_PREFS = { email_enabled: true, in_app_enabled: true, types: {} };

activityRouter.get('/notification-preferences', async (req: Request, res: Response) => {
  const prefs = await queryOne<{ email_enabled: boolean; in_app_enabled: boolean; types: unknown }>(
    `SELECT email_enabled, in_app_enabled, types FROM notification_preferences
     WHERE user_id = $1 AND organization_id = $2`,
    [req.user!.id, req.user!.organization_id],
  );
  res.status(200).json({ data: prefs ?? DEFAULT_PREFS });
});

const prefsSchema = z.object({
  email_enabled: z.boolean().optional(),
  in_app_enabled: z.boolean().optional(),
  types: z
    .record(z.object({ email: z.boolean().optional(), in_app: z.boolean().optional() }))
    .optional(),
});

activityRouter.patch(
  '/notification-preferences',
  validateBody(prefsSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof prefsSchema>;
    if (Object.keys(body).length === 0) throw validationError('Nothing to update.');
    const existing = await queryOne<{
      email_enabled: boolean;
      in_app_enabled: boolean;
      types: unknown;
    }>(
      `SELECT email_enabled, in_app_enabled, types FROM notification_preferences
       WHERE user_id = $1 AND organization_id = $2`,
      [req.user!.id, req.user!.organization_id],
    );
    const merged = {
      email_enabled: body.email_enabled ?? existing?.email_enabled ?? true,
      in_app_enabled: body.in_app_enabled ?? existing?.in_app_enabled ?? true,
      types: body.types ?? existing?.types ?? {},
    };
    const row = await queryOne<Record<string, unknown>>(
      `INSERT INTO notification_preferences (user_id, organization_id, email_enabled, in_app_enabled, types)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (user_id, organization_id) DO UPDATE
         SET email_enabled = EXCLUDED.email_enabled,
             in_app_enabled = EXCLUDED.in_app_enabled,
             types = EXCLUDED.types,
             updated_at = now()
       RETURNING email_enabled, in_app_enabled, types`,
      [
        req.user!.id,
        req.user!.organization_id,
        merged.email_enabled,
        merged.in_app_enabled,
        JSON.stringify(merged.types),
      ],
    );
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'notification_preferences.update',
      subject_type: 'user',
      subject_id: req.user!.id,
      details: merged,
      ip_address: req.ip,
    });
    res.status(200).json({ data: row });
  },
);
