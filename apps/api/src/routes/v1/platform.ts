import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  createOrchestration,
  deleteOrchestration,
  getOrchestration,
  getOrganizationProducts,
  getPlatformOverview,
  getPricePreview,
  getQuotaReport,
  getQuotas,
  listOrchestrationRuns,
  listOrchestrations,
  listProducts,
  runOrchestration,
  setProductEnabled,
  setQuota,
  updateProductConfig,
  QUOTA_RESOURCES,
  type QuotaResource,
} from '../../services/platformService';
import { notFound } from '../../errors';

/**
 * v2.0.0 Multi-Product Agentic Operations Platform.
 *
 * The platform console: product catalog and per-tenant enablement,
 * resource quotas, cross-product orchestrations, tiered pricing
 * previews, and one consolidated overview. Owner-only
 * (`organization:manage` for reads and writes). All writes are
 * audited. Quotas are reported against live counts; nothing here
 * blocks a tenant silently.
 */

const router = Router();

router.use(requireAuth);
router.use(tenantContext);
router.use(requirePermission('organization:manage'));

const configSchema = z.object({
  config: z.record(z.string(), z.unknown()),
});

const orchestrationSchema = z.object({
  name: z.string().min(1).max(200),
  steps: z.array(
    z.object({ product_key: z.string().min(1), action: z.string().min(1) }),
  ).min(1).max(20),
});

const quotaSchema = z.object({
  limit: z.number().min(0),
});

async function auditManaged(req: Request, action: string, resourceType: string, resourceId: string | null, details?: Record<string, unknown>): Promise<void> {
  await audit({
    organization_id: req.user!.organization_id,
    user_id: req.user!.id,
    actor_type: 'user',
    actor_id: req.user!.id,
    action,
    subject_type: resourceType,
    subject_id: resourceId,
    details: details ?? null,
  });
}

/* Products ---------------------------------------------------------------- */

router.get('/products', async (req: Request, res: Response) => {
  res.json({ products: await getOrganizationProducts(req.user!.organization_id) });
});

router.get('/products/catalog', async (_req: Request, res: Response) => {
  res.json({ products: await listProducts() });
});

router.post('/products/:key/enable', async (req: Request, res: Response) => {
  const product = await setProductEnabled(
    req.user!.organization_id,
    req.user!.id,
    req.user!.permissions,
    req.params.key,
    true,
  );
  await auditManaged(req, 'platform.product.enabled', 'organization_product', req.params.key, {
    product_key: product.key,
  });
  res.json({ product });
});

router.post('/products/:key/disable', async (req: Request, res: Response) => {
  const product = await setProductEnabled(
    req.user!.organization_id,
    req.user!.id,
    req.user!.permissions,
    req.params.key,
    false,
  );
  await auditManaged(req, 'platform.product.disabled', 'organization_product', req.params.key, {
    product_key: product.key,
  });
  res.json({ product });
});

router.patch('/products/:key/config', validateBody(configSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof configSchema>;
  const product = await updateProductConfig(req.user!.organization_id, req.params.key, input.config);
  await auditManaged(req, 'platform.product.config_updated', 'organization_product', req.params.key, {
    product_key: product.key,
  });
  res.json({ product });
});

/* Quotas ------------------------------------------------------------------- */

router.get('/quotas', async (req: Request, res: Response) => {
  res.json({ quotas: await getQuotas(req.user!.organization_id) });
});

router.get('/quotas/report', async (req: Request, res: Response) => {
  res.json({ quotas: await getQuotaReport(req.user!.organization_id) });
});

router.put('/quotas/:resource', validateBody(quotaSchema), async (req: Request, res: Response) => {
  const resource = req.params.resource as QuotaResource;
  if (!QUOTA_RESOURCES.includes(resource)) throw notFound('Quota resource not found');
  const input = req.body as z.infer<typeof quotaSchema>;
  const quota = await setQuota(req.user!.organization_id, req.user!.id, resource, input.limit);
  await auditManaged(req, 'platform.quota.updated', 'tenant_quota', resource, {
    resource,
    limit: quota.limit,
  });
  res.json({ quota });
});

/* Orchestrations ------------------------------------------------------------- */

router.post('/orchestrations', validateBody(orchestrationSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof orchestrationSchema>;
  const orchestration = await createOrchestration(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'platform.orchestration.created', 'orchestration', orchestration.id, {
    name: orchestration.name,
    steps: orchestration.steps.length,
  });
  res.status(201).json({ orchestration });
});

router.get('/orchestrations', async (req: Request, res: Response) => {
  res.json({ orchestrations: await listOrchestrations(req.user!.organization_id) });
});

router.get('/orchestrations/:id', async (req: Request, res: Response) => {
  const orchestration = await getOrchestration(req.user!.organization_id, req.params.id);
  if (!orchestration) throw notFound('Orchestration not found');
  res.json({ orchestration });
});

router.delete('/orchestrations/:id', async (req: Request, res: Response) => {
  await deleteOrchestration(req.user!.organization_id, req.params.id);
  await auditManaged(req, 'platform.orchestration.deleted', 'orchestration', req.params.id);
  res.status(204).send();
});

router.post('/orchestrations/:id/run', async (req: Request, res: Response) => {
  const run = await runOrchestration(req.user!.organization_id, req.params.id);
  await auditManaged(req, 'platform.orchestration.run', 'orchestration_run', run.id, {
    orchestration_id: req.params.id,
    status: run.status,
  });
  res.status(201).json({ run });
});

router.get('/orchestrations/:id/runs', async (req: Request, res: Response) => {
  res.json({ runs: await listOrchestrationRuns(req.user!.organization_id, req.params.id) });
});

/* Billing preview ------------------------------------------------------------- */

router.get('/billing/price-preview', async (req: Request, res: Response) => {
  res.json(await getPricePreview(req.user!.organization_id));
});

/* Overview --------------------------------------------------------------------- */

router.get('/overview', async (req: Request, res: Response) => {
  res.json(await getPlatformOverview(req.user!.organization_id));
});

export const platformRouter = router;
export default router;
