import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  createIntegration,
  deleteIntegration,
  getIntegration,
  listIntegrations,
  testIntegration,
} from '../../services/customIntegrationsService';
import { notFound } from '../../errors';

/**
 * v1.7.0 Custom integration support.
 *
 * Tenant-scoped custom integrations: a named connection to a customer
 * system with a base URL, an auth type, and a secret *reference* —
 * never a secret value. Reads use `enterprise:view`; writes use
 * `enterprise:manage` (Owner only). All writes are audited.
 */

const router = Router();

router.use(requireAuth);
router.use(tenantContext);
router.use(requirePermission('enterprise:view'));

const integrationSchema = z.object({
  name: z.string().min(1).max(200),
  provider_key: z.string().min(1).max(64),
  base_url: z.string().min(1).max(2000),
  auth_type: z.enum(['none', 'api_key', 'bearer', 'basic']),
  secret_ref: z.string().max(200).nullable().optional(),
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

router.post('/', requirePermission('enterprise:manage'), validateBody(integrationSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof integrationSchema>;
  const integration = await createIntegration(req.user!.organization_id, req.user!.id, input);
  await auditManaged(req, 'enterprise.custom_integration.created', 'custom_integration', integration.id, {
    provider_key: integration.provider_key,
    auth_type: integration.auth_type,
  });
  res.status(201).json({ integration });
});

router.get('/', async (req: Request, res: Response) => {
  res.json({ integrations: await listIntegrations(req.user!.organization_id) });
});

router.get('/:integrationId', async (req: Request, res: Response) => {
  const integration = await getIntegration(req.user!.organization_id, req.params.integrationId);
  if (!integration) throw notFound('Custom integration not found');
  res.json({ integration });
});

router.delete('/:integrationId', requirePermission('enterprise:manage'), async (req: Request, res: Response) => {
  await deleteIntegration(req.user!.organization_id, req.params.integrationId);
  await auditManaged(req, 'enterprise.custom_integration.deleted', 'custom_integration', req.params.integrationId);
  res.status(204).send();
});

router.post('/:integrationId/test', requirePermission('enterprise:manage'), async (req: Request, res: Response) => {
  const result = await testIntegration(req.user!.organization_id, req.params.integrationId);
  await auditManaged(req, 'enterprise.custom_integration.tested', 'custom_integration', result.integration.id, {
    reachable: result.reachable,
    status_code: result.status_code,
    ms: result.ms,
  });
  res.json(result);
});

export const customIntegrationsRouter = router;
export default router;
