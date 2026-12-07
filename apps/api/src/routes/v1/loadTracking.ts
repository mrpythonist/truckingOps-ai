import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  acknowledgeAlert,
  evaluateLoad,
  getLatestPosition,
  getLoadTracking,
  linkVehicle,
  listAlerts,
  listLoadEvents,
  resolveAlert,
  setManualEta,
} from '../../services/loadTrackingService';

/**
 * Load tracking routes (v0.7.1): link a load to a provider vehicle,
 * evaluate its tracking state, manage alerts, read history.
 *
 * Positions are provider facts; an alert is a human-reviewable flag,
 * never an automatic status change on the load itself (except the
 * load_tracking status, which is monitoring metadata, not the load
 * lifecycle). Nothing here dispatches, approves, or messages anyone.
 */

export const loadTrackingRouter = Router();
loadTrackingRouter.use(requireAuth, tenantContext, idempotency);

const linkSchema = z.object({
  vehicle_external_id: z.string().min(1).max(200),
});

const etaSchema = z.object({
  eta_at: z.string().datetime({ offset: true }),
});

loadTrackingRouter.get(
  '/loads/:id/tracking',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const tracking = await getLoadTracking(req.user!.organization_id, req.params.id);
    if (!tracking) throw notFound('Load tracking not found: link a vehicle first');
    const position = await getLatestPosition(
      req.user!.organization_id,
      tracking.vehicle_external_id,
    );
    const alerts = await listAlerts(req.user!.organization_id, req.params.id, 'open');
    const acknowledged = await listAlerts(req.user!.organization_id, req.params.id, 'acknowledged');
    res.status(200).json({
      data: {
        ...tracking,
        latest_position: position,
        open_alerts: alerts,
        acknowledged_alerts: acknowledged,
      },
    });
  },
);

loadTrackingRouter.post(
  '/loads/:id/tracking/link',
  requirePermission('tracking:manage'),
  validateBody(linkSchema),
  async (req: Request, res: Response) => {
    const body = req.body as { vehicle_external_id: string };
    const tracking = await linkVehicle(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body.vehicle_external_id,
    );
    res.status(201).json({ data: tracking });
  },
);

loadTrackingRouter.post(
  '/loads/:id/tracking/eta',
  requirePermission('tracking:manage'),
  validateBody(etaSchema),
  async (req: Request, res: Response) => {
    const body = req.body as { eta_at: string };
    const tracking = await setManualEta(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
      body.eta_at,
    );
    res.status(200).json({ data: tracking });
  },
);

loadTrackingRouter.post(
  '/loads/:id/tracking/evaluate',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const result = await evaluateLoad(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: result });
  },
);

loadTrackingRouter.get(
  '/loads/:id/tracking/alerts',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const status =
      typeof req.query.status === 'string' && req.query.status.length > 0
        ? req.query.status
        : undefined;
    const alerts = await listAlerts(req.user!.organization_id, req.params.id, status);
    res.status(200).json({ data: alerts });
  },
);

loadTrackingRouter.get(
  '/loads/:id/tracking/events',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const events = await listLoadEvents(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: events });
  },
);

loadTrackingRouter.post(
  '/tracking/alerts/:alertId/acknowledge',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const alert = await acknowledgeAlert(
      req.user!.organization_id,
      req.user!.id,
      req.params.alertId,
    );
    res.status(200).json({ data: alert });
  },
);

loadTrackingRouter.post(
  '/tracking/alerts/:alertId/resolve',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const alert = await resolveAlert(req.user!.organization_id, req.user!.id, req.params.alertId);
    res.status(200).json({ data: alert });
  },
);
