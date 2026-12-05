import { Router, type Request, type Response } from 'express';
import {
  dismissDiscrepancy,
  listDiscrepancies,
  resolveDiscrepancy,
} from '../../services/documentMatching';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';

/**
 * Discrepancy queue (v0.5.3): the human work items that document
 * matching surfaced. Resolving or dismissing one is a human decision
 * and is audit-logged.
 */
export const discrepanciesRouter = Router();

discrepanciesRouter.use(requireAuth, tenantContext);

discrepanciesRouter.get(
  '/',
  requirePermission('documents:view'),
  async (req: Request, res: Response) => {
    const rows = await listDiscrepancies(req.user!.organization_id, {
      load_id: typeof req.query.load_id === 'string' ? req.query.load_id : undefined,
      document_id: typeof req.query.document_id === 'string' ? req.query.document_id : undefined,
      status: typeof req.query.status === 'string' ? req.query.status : undefined,
      type: typeof req.query.type === 'string' ? req.query.type : undefined,
    });
    res.status(200).json({
      data: rows.map((d) => ({
        id: d.id,
        document_id: d.document_id,
        load_id: d.load_id,
        type: d.type,
        severity: d.severity,
        status: d.status,
        details: d.details,
        created_at: d.created_at,
        resolved_at: d.resolved_at,
      })),
    });
  },
);

discrepanciesRouter.post(
  '/:id/resolve',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const row = await resolveDiscrepancy(req.user!.organization_id, req.params.id, req.user!.id);
    res.status(200).json({ data: { id: row.id, status: row.status } });
  },
);

discrepanciesRouter.post(
  '/:id/dismiss',
  requirePermission('documents:process'),
  idempotency,
  async (req: Request, res: Response) => {
    const row = await dismissDiscrepancy(req.user!.organization_id, req.params.id, req.user!.id);
    res.status(200).json({ data: { id: row.id, status: row.status } });
  },
);
