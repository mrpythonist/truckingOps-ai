import { Router, type Request, type Response } from 'express';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import {
  getOrCreateConfig,
  getSupportHistory,
  listAssignments,
  listSlaEvents,
} from '../../services/serviceManagementService';

/**
 * Service management (v0.9.1), tenant side: a customer reads its own
 * managed-service configuration, supervision assignments, SLA status,
 * and support history. Configuration changes and assignment work are
 * Platform Admin actions in routes/v1/admin.ts.
 */
export const serviceManagementRouter = Router();

serviceManagementRouter.use(requireAuth, tenantContext, idempotency);

serviceManagementRouter.get(
  '/service/config',
  requirePermission('service:view'),
  async (req: Request, res: Response) => {
    const config = await getOrCreateConfig(req.user!.organization_id);
    res.status(200).json({ data: config });
  },
);

serviceManagementRouter.get(
  '/service/assignments',
  requirePermission('service:view'),
  async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const rows = await listAssignments(req.user!.organization_id, status);
    res.status(200).json({ data: rows });
  },
);

serviceManagementRouter.get(
  '/service/sla-events',
  requirePermission('service:view'),
  async (req: Request, res: Response) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const rows = await listSlaEvents(req.user!.organization_id, status);
    res.status(200).json({ data: rows });
  },
);

serviceManagementRouter.get(
  '/service/support-history',
  requirePermission('service:view'),
  async (req: Request, res: Response) => {
    const rows = await getSupportHistory(req.user!.organization_id);
    res.status(200).json({ data: rows });
  },
);
