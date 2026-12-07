import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  buildMotiveAuthUrl,
  connectApiKey,
  disconnectConnection,
  getConnection,
  handleMotiveCallback,
  listConnections,
  listPositions,
  listSyncRuns,
  runSync,
  serializeConnection,
} from '../../services/trackingService';

/**
 * Tracking routes (v0.7.0): Samsara / Motive connections, sync runs,
 * vehicle positions.
 *
 * No live provider account is connected by these routes alone: connect
 * stores a customer-supplied token/key encrypted, authorize refuses
 * honestly (503) until MOTIVE_CLIENT_ID is set, and sync runs against
 * the provider only for a connected organization. Positions are
 * provider facts, not load events (v0.7.1 links them to loads).
 */

export const trackingRouter = Router();
trackingRouter.use(requireAuth, tenantContext, idempotency);

const providerParam = z.enum(['samsara', 'motive']);

const connectSchema = z.object({
  api_key: z.string().min(8).max(500),
});

trackingRouter.get(
  '/tracking/connections',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const connections = await listConnections(req.user!.organization_id);
    res.status(200).json({ data: connections.map(serializeConnection) });
  },
);

trackingRouter.get(
  '/tracking/connections/:provider',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    const connection = await getConnection(req.user!.organization_id, provider);
    if (!connection) throw notFound(`${provider} connection not found`);
    res.status(200).json({ data: serializeConnection(connection) });
  },
);

trackingRouter.post(
  '/tracking/connections/:provider/connect',
  requirePermission('tracking:manage'),
  validateBody(connectSchema),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    const body = req.body as { api_key: string };
    const connection = await connectApiKey(
      req.user!.organization_id,
      req.user!.id,
      provider,
      body.api_key,
    );
    res.status(201).json({ data: serializeConnection(connection) });
  },
);

trackingRouter.post(
  '/tracking/connections/:provider/disconnect',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    await disconnectConnection(req.user!.organization_id, req.user!.id, provider);
    res.status(200).json({ data: { disconnected: true, provider } });
  },
);

trackingRouter.get(
  '/tracking/connections/:provider/authorize',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    if (provider !== 'motive') {
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message:
            'Samsara connects with an API token, not OAuth. POST an api_key to /connect instead.',
        },
      });
      return;
    }
    const { authorization_url } = buildMotiveAuthUrl(req.user!.organization_id);
    res.status(200).json({ data: { authorization_url } });
  },
);

trackingRouter.post(
  '/tracking/connections/:provider/sync',
  requirePermission('tracking:manage'),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    const result = await runSync(req.user!.organization_id, req.user!.id, provider);
    res.status(200).json({ data: result });
  },
);

trackingRouter.get(
  '/tracking/connections/:provider/sync-runs',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const provider = providerParam.parse(req.params.provider);
    const connection = await getConnection(req.user!.organization_id, provider);
    if (!connection) throw notFound(`${provider} connection not found`);
    const limit = Math.min(
      Math.max(Number.parseInt(String(req.query.limit ?? '20'), 10) || 20, 1),
      100,
    );
    const runs = await listSyncRuns(req.user!.organization_id, connection.id, limit);
    res.status(200).json({ data: runs });
  },
);

trackingRouter.get(
  '/tracking/positions/:vehicleExternalId',
  requirePermission('tracking:view'),
  async (req: Request, res: Response) => {
    const limit = Math.min(
      Math.max(Number.parseInt(String(req.query.limit ?? '50'), 10) || 50, 1),
      200,
    );
    const positions = await listPositions(
      req.user!.organization_id,
      req.params.vehicleExternalId,
      limit,
    );
    res.status(200).json({ data: positions });
  },
);

// --- Motive OAuth callback (exported: app.ts mounts it BEFORE /v1) ---
// Same pattern as the email/QBO callbacks: unauthenticated, signed
// state token (10 min, JWT_SECRET) is its authentication.

export async function motiveCallbackHandler(req: Request, res: Response): Promise<void> {
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const result = await handleMotiveCallback(code, state);
  res.status(200).json({ data: result });
}
