import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  cancelDraft,
  classifyInbound,
  getCommunication,
  getLoadContext,
  listCommunications,
  prepareDraft,
  requestCommunicationApproval,
  type CommunicationKind,
} from '../../services/brokerCommunicationService';

/**
 * Broker communication routes (v0.7.3): inbound classification, load
 * context, draft preparation, approval requests, history.
 *
 * Drafts are drafts: nothing is sent from these routes. An approved
 * draft is sent (log-mode only) from the Approval Center after the
 * MFA step-up. Unusual broker requests are escalated as exceptions
 * and never answered with a commitment.
 */

export const brokerCommunicationRouter = Router();
brokerCommunicationRouter.use(requireAuth, tenantContext, idempotency);

const draftSchema = z.object({
  load_id: z.string().uuid(),
  kind: z.enum([
    'status_update',
    'pickup_confirmation',
    'delivery_confirmation',
    'missing_information',
  ]),
});

const classifySchema = z.object({
  email_message_id: z.string().uuid(),
});

brokerCommunicationRouter.get(
  '/communications/broker',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const loadId =
      typeof req.query.load_id === 'string' && req.query.load_id.length > 0
        ? req.query.load_id
        : undefined;
    const direction =
      typeof req.query.direction === 'string' && req.query.direction.length > 0
        ? req.query.direction
        : undefined;
    const rows = await listCommunications(req.user!.organization_id, loadId, direction);
    res.status(200).json({ data: rows });
  },
);

brokerCommunicationRouter.get(
  '/communications/broker/:id',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const row = await getCommunication(req.user!.organization_id, req.params.id);
    if (!row) throw notFound('Communication not found');
    res.status(200).json({ data: row });
  },
);

brokerCommunicationRouter.get(
  '/loads/:id/communication-context',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const ctx = await getLoadContext(req.user!.organization_id, req.params.id);
    res.status(200).json({ data: ctx });
  },
);

brokerCommunicationRouter.post(
  '/communications/broker/classify-inbound',
  requirePermission('communications:manage'),
  validateBody(classifySchema),
  async (req: Request, res: Response) => {
    const body = req.body as { email_message_id: string };
    const row = await classifyInbound(
      req.user!.organization_id,
      req.user!.id,
      body.email_message_id,
    );
    res.status(201).json({ data: row });
  },
);

brokerCommunicationRouter.post(
  '/communications/broker/drafts',
  requirePermission('communications:manage'),
  validateBody(draftSchema),
  async (req: Request, res: Response) => {
    const body = req.body as { load_id: string; kind: CommunicationKind };
    const row = await prepareDraft(
      req.user!.organization_id,
      req.user!.id,
      body.load_id,
      body.kind,
    );
    res.status(201).json({ data: row });
  },
);

brokerCommunicationRouter.post(
  '/communications/broker/:id/request-approval',
  requirePermission('communications:manage'),
  async (req: Request, res: Response) => {
    const result = await requestCommunicationApproval(
      req.user!.organization_id,
      req.user!.id,
      req.user!.email,
      req.params.id,
    );
    res.status(200).json({ data: result });
  },
);

brokerCommunicationRouter.post(
  '/communications/broker/:id/cancel',
  requirePermission('communications:manage'),
  async (req: Request, res: Response) => {
    const row = await cancelDraft(req.user!.organization_id, req.user!.id, req.params.id);
    res.status(200).json({ data: row });
  },
);
