import { Router, type Request, type Response } from 'express';
import { getQueueCounts } from '../../services/queue';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { query } from '../../db';

/** Queue monitoring and audit history. Platform admin and audit viewers only. */
export const adminRouter = Router();

adminRouter.use(requireAuth, tenantContext, idempotency);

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
