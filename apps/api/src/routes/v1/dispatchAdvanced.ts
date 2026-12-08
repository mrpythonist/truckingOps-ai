import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  getAdvancedRecommendations,
  getDispatchProfile,
  listConflicts,
  resolveConflict,
  scanConflicts,
  updateDispatchProfile,
} from '../../services/dispatchAdvancedService';

/**
 * Advanced Dispatch Operations (Phase 11, v1.3.0): configurable
 * scoring profiles, profile-aware recommendations with a score
 * breakdown, and operational conflict detection.
 *
 * A recommendation is still advice, not a decision: assignments are
 * created through the base dispatch routes and still require human
 * approval before a load is dispatched.
 */
export const dispatchAdvancedRouter = Router();
dispatchAdvancedRouter.use(requireAuth, tenantContext, idempotency);

async function dispatchAudit(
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

/* Dispatch profile ----------------------------------------------------- */

dispatchAdvancedRouter.get(
  '/dispatch/profile',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await getDispatchProfile(req.user!.organization_id) });
  },
);

const profileSchema = z.object({
  live_load_penalty: z.number().int().min(0).max(50).optional(),
  no_trailer_penalty: z.number().int().min(0).max(50).optional(),
  unknown_trailer_penalty: z.number().int().min(0).max(50).optional(),
  max_live_loads_per_driver: z.number().int().min(1).max(10).optional(),
  require_trailer: z.boolean().optional(),
  max_recommendations: z.number().int().min(1).max(20).optional(),
});

dispatchAdvancedRouter.put(
  '/dispatch/profile',
  requirePermission('dispatch:manage'),
  validateBody(profileSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof profileSchema>;
    const profile = await updateDispatchProfile(req.user!.organization_id, req.user!.id, body);
    await dispatchAudit(req, 'dispatch.profile.update', 'dispatch_profile', req.user!.organization_id, {
      live_load_penalty: profile.live_load_penalty,
      require_trailer: profile.require_trailer,
    });
    res.status(200).json({ data: profile });
  },
);

/* Profile-aware recommendations ---------------------------------------- */

dispatchAdvancedRouter.get(
  '/dispatch/recommendations/:loadId/advanced',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    const result = await getAdvancedRecommendations(req.user!.organization_id, req.params.loadId);
    res.status(200).json({ data: result });
  },
);

/* Conflict detection ---------------------------------------------------- */

dispatchAdvancedRouter.post(
  '/dispatch/conflicts/scan',
  requirePermission('dispatch:manage'),
  async (req: Request, res: Response) => {
    const result = await scanConflicts(req.user!.organization_id);
    await dispatchAudit(req, 'dispatch.conflicts.scan', 'dispatch_conflict_scan', req.user!.organization_id, {
      created: result.created,
      open: result.open.length,
    });
    res.status(200).json({ data: result });
  },
);

dispatchAdvancedRouter.get(
  '/dispatch/conflicts',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    const status =
      req.query.status === 'open' || req.query.status === 'resolved'
        ? req.query.status
        : undefined;
    res.status(200).json({ data: await listConflicts(req.user!.organization_id, status) });
  },
);

dispatchAdvancedRouter.post(
  '/dispatch/conflicts/:id/resolve',
  requirePermission('dispatch:manage'),
  async (req: Request, res: Response) => {
    const resolved = await resolveConflict(req.user!.organization_id, req.params.id, req.user!.id);
    await dispatchAudit(req, 'dispatch.conflict.resolve', 'dispatch_conflict', resolved.id, {
      conflict_type: resolved.conflict_type,
    });
    res.status(200).json({ data: resolved });
  },
);
