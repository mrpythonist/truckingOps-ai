import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  cancelAssignment,
  createAssignment,
  getAssignment,
  listAssignmentEvents,
  listAssignments,
  recommendForLoad,
  requestDispatchApproval,
} from '../../services/dispatchService';
import { getDispatchProfile } from '../../services/dispatchAdvancedService';

/**
 * Dispatch routes (v0.7.2): recommendations, assignments, approval
 * requests, history.
 *
 * A recommendation is advice, not a decision: creating an assignment
 * only records it, and the load moves to 'dispatched' only when a
 * human approves the assignment in the Approval Center (MFA step-up).
 * There is no endpoint that dispatches a load directly.
 */

export const dispatchRouter = Router();
dispatchRouter.use(requireAuth, tenantContext, idempotency);

const createSchema = z.object({
  driver_id: z.string().uuid(),
  truck_id: z.string().uuid(),
  trailer_id: z.string().uuid().nullable().optional(),
  recommended_by: z.enum(['dispatch_agent', 'user']).optional(),
  instructions: z.string().max(5000).nullable().optional(),
});

dispatchRouter.get(
  '/dispatch/recommendations/:loadId',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    const profile = await getDispatchProfile(req.user!.organization_id);
    const result = await recommendForLoad(req.user!.organization_id, req.params.loadId, profile);
    res.status(200).json({ data: result });
  },
);

dispatchRouter.post(
  '/dispatch/assignments',
  requirePermission('dispatch:manage'),
  validateBody(createSchema.extend({ load_id: z.string().uuid() })),
  async (req: Request, res: Response) => {
    const body = req.body as {
      load_id: string;
      driver_id: string;
      truck_id: string;
      trailer_id?: string | null;
      recommended_by?: 'dispatch_agent' | 'user';
      instructions?: string | null;
    };
    const profile = await getDispatchProfile(req.user!.organization_id);
    const assignment = await createAssignment(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      body.load_id,
      {
        driver_id: body.driver_id,
        truck_id: body.truck_id,
        trailer_id: body.trailer_id ?? null,
        recommended_by: body.recommended_by,
        instructions: body.instructions ?? null,
      },
      profile,
    );
    res.status(201).json({ data: assignment });
  },
);

dispatchRouter.get(
  '/dispatch/assignments',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    const loadId =
      typeof req.query.load_id === 'string' && req.query.load_id.length > 0
        ? req.query.load_id
        : undefined;
    const assignments = await listAssignments(req.user!.organization_id, loadId);
    res.status(200).json({ data: assignments });
  },
);

dispatchRouter.get(
  '/dispatch/assignments/:id',
  requirePermission('dispatch:view'),
  async (req: Request, res: Response) => {
    const assignment = await getAssignment(req.user!.organization_id, req.params.id);
    if (!assignment) throw notFound('Dispatch assignment not found');
    const events = await listAssignmentEvents(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: { ...assignment, events } });
  },
);

dispatchRouter.post(
  '/dispatch/assignments/:id/request-approval',
  requirePermission('dispatch:manage'),
  async (req: Request, res: Response) => {
    const result = await requestDispatchApproval(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
    );
    res.status(200).json({ data: result });
  },
);

dispatchRouter.post(
  '/dispatch/assignments/:id/cancel',
  requirePermission('dispatch:manage'),
  async (req: Request, res: Response) => {
    const assignment = await cancelAssignment(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(200).json({ data: assignment });
  },
);
