import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  completeOnboardingStep,
  createAdapter,
  getIntegrationHealth,
  getOnboarding,
  listAdapters,
  listAdaptersForOrganization,
  listSyncRuns,
  recordSyncRun,
  updateAdapter,
} from '../../services/tmsEcosystemService';

/**
 * Advanced TMS Ecosystem (Phase 11, v1.2.0).
 *
 * Admin router: the adapter registry (what exists, what is planned).
 * Tenant router: sync-run recording, integration health computed from
 * those runs, and standardized onboarding checklists. Health is never
 * asserted — an adapter with no runs reports 'unknown'.
 */

async function auditWrite(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id ?? null,
    user_id: req.user!.id,
    actor_type: req.user!.is_platform_admin ? 'admin' : 'user',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

/* Admin: adapter registry -------------------------------------------- */

export const tmsAdminRouter = Router();
tmsAdminRouter.use(requireAuth, tenantContext, idempotency, requirePlatformAdmin);

const adapterSchema = z.object({
  key: z.string().min(1).max(64),
  provider: z.string().min(1).max(200),
  category: z.enum(['email', 'accounting', 'telematics', 'tms', 'webhook', 'other']),
  capability: z.string().min(1).max(2000),
  status: z.enum(['active', 'beta', 'planned', 'retired']).optional(),
  config_schema: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(5000).nullable().optional(),
});

const adapterUpdateSchema = z.object({
  status: z.enum(['active', 'beta', 'planned', 'retired']).optional(),
  capability: z.string().min(1).max(2000).optional(),
  notes: z.string().max(5000).nullable().optional(),
});

tmsAdminRouter.get('/integrations/adapters', async (_req: Request, res: Response) => {
  res.status(200).json({ data: await listAdapters() });
});

tmsAdminRouter.post(
  '/integrations/adapters',
  validateBody(adapterSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof adapterSchema>;
    const adapter = await createAdapter(req.user!.id, body);
    await auditWrite(req, 'tms.adapter.create', 'integration_adapter', adapter.id, {
      key: adapter.key,
      status: adapter.status,
    });
    res.status(201).json({ data: adapter });
  },
);

tmsAdminRouter.patch(
  '/integrations/adapters/:key',
  validateBody(adapterUpdateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof adapterUpdateSchema>;
    const adapter = await updateAdapter(req.params.key, body);
    await auditWrite(req, 'tms.adapter.update', 'integration_adapter', adapter.id, {
      key: adapter.key,
      status: adapter.status,
    });
    res.status(200).json({ data: adapter });
  },
);

/* Tenant: sync runs, health, onboarding -------------------------------- */

export const tmsTenantRouter = Router();
tmsTenantRouter.use(requireAuth, tenantContext, idempotency);

tmsTenantRouter.get(
  '/integrations/adapters',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    res
      .status(200)
      .json({ data: await listAdaptersForOrganization(req.user!.organization_id) });
  },
);

const syncRunSchema = z.object({
  adapter_key: z.string().min(1).max(64),
  status: z.enum(['running', 'success', 'partial', 'failed']),
  records_synced: z.number().int().min(0).optional(),
  records_failed: z.number().int().min(0).optional(),
  error: z.string().max(5000).nullable().optional(),
  started_at: z.string().optional(),
  finished_at: z.string().nullable().optional(),
});

tmsTenantRouter.post(
  '/integrations/sync-runs',
  requirePermission('integrations:manage'),
  validateBody(syncRunSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof syncRunSchema>;
    const run = await recordSyncRun(req.user!.organization_id, req.user!.id, body);
    await auditWrite(req, 'tms.sync_run.record', 'integration_sync_run', run.id, {
      adapter_key: run.adapter_key,
      status: run.status,
    });
    res.status(201).json({ data: run });
  },
);

tmsTenantRouter.get(
  '/integrations/sync-runs',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const adapterKey =
      typeof req.query.adapter_key === 'string' && req.query.adapter_key.length > 0
        ? req.query.adapter_key
        : undefined;
    const limit = Math.min(100, Math.max(1, Number(req.query.limit ?? 25) || 25));
    res.status(200).json({
      data: await listSyncRuns(req.user!.organization_id, adapterKey, limit),
    });
  },
);

tmsTenantRouter.get(
  '/integrations/health',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    res.status(200).json({ data: await getIntegrationHealth(req.user!.organization_id) });
  },
);

tmsTenantRouter.get(
  '/integrations/onboarding/:adapterKey',
  requirePermission('integrations:view'),
  async (req: Request, res: Response) => {
    const state = await getOnboarding(req.user!.organization_id, req.params.adapterKey);
    res.status(200).json({ data: state });
  },
);

const stepSchema = z.object({ status: z.enum(['done', 'skipped']) });

tmsTenantRouter.post(
  '/integrations/onboarding/:adapterKey/steps/:stepKey',
  requirePermission('integrations:manage'),
  validateBody(stepSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof stepSchema>;
    const state = await completeOnboardingStep(
      req.user!.organization_id,
      req.user!.id,
      req.params.adapterKey,
      req.params.stepKey,
      body.status,
    );
    await auditWrite(req, 'tms.onboarding.step', 'integration_onboarding_step', req.params.adapterKey, {
      adapter_key: req.params.adapterKey,
      step_key: req.params.stepKey,
      status: body.status,
    });
    res.status(200).json({ data: state });
  },
);
