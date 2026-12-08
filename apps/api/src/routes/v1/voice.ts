import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { notFound } from '../../errors';
import { audit } from '../../services/auditService';
import {
  approveWorkflow,
  createWorkflow,
  getCall,
  getOutcomeSummary,
  getWorkflow,
  listCalls,
  listWorkflows,
  recordCall,
  retireWorkflow,
  updateCall,
} from '../../services/voiceService';

/**
 * Voice and Communication Operations (Phase 11, v1.4.0).
 *
 * Workflows are approved by a Platform Admin; calls are recorded by
 * the tenant (`communications:view` / `communications:manage`).
 * This is call record-keeping, not a telephony integration: the
 * platform places no calls and holds no phone numbers. A summary
 * requires recorded consent.
 */
export const voiceAdminRouter = Router();
voiceAdminRouter.use(requireAuth, tenantContext, idempotency, requirePlatformAdmin);

const workflowSchema = z.object({
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  purpose: z.enum(['driver_call', 'broker_call', 'general']),
  script: z.record(z.string(), z.unknown()).optional(),
  guardrails: z.string().max(5000).nullable().optional(),
});

voiceAdminRouter.post(
  '/voice/workflows',
  validateBody(workflowSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof workflowSchema>;
    const workflow = await createWorkflow(body);
    await audit({
      organization_id: null,
      user_id: req.user!.id,
      actor_type: 'admin',
      actor_id: req.user!.id,
      action: 'voice.workflow.create',
      subject_type: 'voice_workflow',
      subject_id: workflow.id,
      details: { key: workflow.key, purpose: workflow.purpose },
      ip_address: req.ip,
    });
    res.status(201).json({ data: workflow });
  },
);

voiceAdminRouter.get('/voice/workflows', async (_req: Request, res: Response) => {
  res.status(200).json({ data: await listWorkflows() });
});

voiceAdminRouter.post('/voice/workflows/:id/approve', async (req: Request, res: Response) => {
  const workflow = await approveWorkflow(req.params.id, req.user!.id);
  await audit({
    organization_id: null,
    user_id: req.user!.id,
    actor_type: 'admin',
    actor_id: req.user!.id,
    action: 'voice.workflow.approve',
    subject_type: 'voice_workflow',
    subject_id: workflow.id,
    details: { key: workflow.key },
    ip_address: req.ip,
  });
  res.status(200).json({ data: workflow });
});

voiceAdminRouter.post('/voice/workflows/:id/retire', async (req: Request, res: Response) => {
  const workflow = await retireWorkflow(req.params.id, req.user!.id);
  await audit({
    organization_id: null,
    user_id: req.user!.id,
    actor_type: 'admin',
    actor_id: req.user!.id,
    action: 'voice.workflow.retire',
    subject_type: 'voice_workflow',
    subject_id: workflow.id,
    details: { key: workflow.key },
    ip_address: req.ip,
  });
  res.status(200).json({ data: workflow });
});

/* Tenant: approved workflows + call records ---------------------------- */

export const voiceRouter = Router();
voiceRouter.use(requireAuth, tenantContext, idempotency);

voiceRouter.get(
  '/voice/workflows',
  requirePermission('communications:view'),
  async (_req: Request, res: Response) => {
    res.status(200).json({ data: await listWorkflows('approved') });
  },
);

const callSchema = z.object({
  workflow_id: z.string().uuid().nullable().optional(),
  direction: z.enum(['inbound', 'outbound']),
  party_type: z.enum(['driver', 'broker', 'other']),
  party_name: z.string().min(1).max(200),
  phone: z.string().min(1).max(20),
  consent_recorded: z.boolean().optional(),
  consent_method: z.enum(['verbal', 'written', 'none']).optional(),
  summary: z.string().max(10000).nullable().optional(),
  outcome: z.enum(['resolved', 'follow_up', 'escalated', 'no_answer', 'voicemail', 'other']),
  duration_seconds: z.number().int().min(0).nullable().optional(),
  load_id: z.string().uuid().nullable().optional(),
});

voiceRouter.post(
  '/voice/calls',
  requirePermission('communications:manage'),
  validateBody(callSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof callSchema>;
    const call = await recordCall(req.user!.organization_id, req.user!.id, body);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'voice.call.record',
      subject_type: 'voice_call',
      subject_id: call.id,
      details: { party_type: call.party_type, outcome: call.outcome },
      ip_address: req.ip,
    });
    res.status(201).json({ data: call });
  },
);

voiceRouter.get(
  '/voice/calls',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const outcome =
      typeof req.query.outcome === 'string' &&
      ['resolved', 'follow_up', 'escalated', 'no_answer', 'voicemail', 'other'].includes(
        req.query.outcome,
      )
        ? (req.query.outcome as 'resolved' | 'follow_up' | 'escalated' | 'no_answer' | 'voicemail' | 'other')
        : undefined;
    const partyType =
      typeof req.query.party_type === 'string' && req.query.party_type.length > 0
        ? req.query.party_type
        : undefined;
    const loadId =
      typeof req.query.load_id === 'string' && req.query.load_id.length > 0
        ? req.query.load_id
        : undefined;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
    res.status(200).json({
      data: await listCalls(req.user!.organization_id, {
        outcome,
        party_type: partyType,
        load_id: loadId,
        limit,
      }),
    });
  },
);

voiceRouter.get(
  '/voice/calls/:id',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    const call = await getCall(req.user!.organization_id, req.params.id);
    if (!call) throw notFound('Voice call not found');
    res.status(200).json({ data: call });
  },
);

const callUpdateSchema = z.object({
  summary: z.string().max(10000).nullable().optional(),
  outcome: z.enum(['resolved', 'follow_up', 'escalated', 'no_answer', 'voicemail', 'other']).optional(),
  duration_seconds: z.number().int().min(0).nullable().optional(),
});

voiceRouter.patch(
  '/voice/calls/:id',
  requirePermission('communications:manage'),
  validateBody(callUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof callUpdateSchema>;
    const call = await updateCall(req.user!.organization_id, req.params.id, body);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'voice.call.update',
      subject_type: 'voice_call',
      subject_id: call.id,
      details: { outcome: call.outcome },
      ip_address: req.ip,
    });
    res.status(200).json({ data: call });
  },
);

voiceRouter.get(
  '/voice/outcomes',
  requirePermission('communications:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await getOutcomeSummary(req.user!.organization_id) });
  },
);
