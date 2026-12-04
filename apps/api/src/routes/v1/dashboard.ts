import { Router, type Request, type Response } from 'express';
import { query, queryOne } from '../../db';
import { requireAuth } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';

/**
 * Customer dashboard: real counts from the tenant's own data only.
 * Nothing here is fabricated: an empty tenant gets zeros and empty lists.
 */
export const dashboardRouter = Router();

dashboardRouter.use(requireAuth, tenantContext, idempotency);

dashboardRouter.get('/', async (req: Request, res: Response) => {
  const orgId = req.user!.organization_id;

  const loadsByStatus = await query<{ status: string; count: string }>(
    `SELECT status, COUNT(*)::text AS count FROM loads
     WHERE organization_id = $1 AND deleted_at IS NULL GROUP BY status`,
    [orgId],
  );
  const pendingApprovals = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM approvals WHERE organization_id = $1 AND status = 'pending'`,
    [orgId],
  );
  const openExceptions = await query<{
    id: string;
    type: string;
    severity: string;
    title: string;
    created_at: string;
  }>(
    `SELECT id, type, severity, title, created_at FROM exceptions
     WHERE organization_id = $1 AND status = 'open' ORDER BY created_at DESC LIMIT 10`,
    [orgId],
  );
  const openExceptionCount = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM exceptions WHERE organization_id = $1 AND status = 'open'`,
    [orgId],
  );
  const recentLoads = await query<{
    id: string;
    load_number: string | null;
    status: string;
    total_rate_cents: number | null;
    created_at: string;
  }>(
    `SELECT id, load_number, status, total_rate_cents, created_at FROM loads
     WHERE organization_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 10`,
    [orgId],
  );
  const overdueInvoices = await queryOne<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM invoices
     WHERE organization_id = $1 AND status IN ('due', 'overdue') AND due_date < CURRENT_DATE AND deleted_at IS NULL`,
    [orgId],
  );
  const recentActivity = await query<{
    action: string;
    subject_type: string | null;
    created_at: string;
  }>(
    `SELECT action, subject_type, created_at FROM audit_logs
     WHERE organization_id = $1 ORDER BY created_at DESC LIMIT 10`,
    [orgId],
  );

  res.status(200).json({
    loads_by_status: Object.fromEntries(loadsByStatus.map((r) => [r.status, Number(r.count)])),
    pending_approvals: Number(pendingApprovals?.count ?? 0),
    open_exceptions: Number(openExceptionCount?.count ?? 0),
    open_exceptions_list: openExceptions,
    overdue_invoices: Number(overdueInvoices?.count ?? 0),
    recent_loads: recentLoads,
    recent_activity: recentActivity,
  });
});
