import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePlatformAdmin } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { notFound } from '../../errors';
import { audit } from '../../services/auditService';
import {
  compareTemplatePerformance,
  createTemplate,
  createVersion,
  deployToOrganization,
  deprecateVersion,
  getDeployment,
  getTemplate,
  listDeployments,
  listTemplates,
  listTemplateVersions,
  releaseVersion,
  setDeploymentStatus,
} from '../../services/marketplaceService';

/**
 * Agent Marketplace (Phase 11, v1.1.0). Platform Admin only. Templates
 * wrap catalog agents; versions are explicit releases; deployments pin
 * one released version to one organization. Every write is audited.
 * Performance figures come from real agent_executions rows; a
 * deployment with no runs reports zeros and nulls.
 */
export const marketplaceRouter = Router();

marketplaceRouter.use(requireAuth, tenantContext, idempotency, requirePlatformAdmin);

async function marketplaceAudit(
  req: Request,
  action: string,
  subjectType: string,
  subjectId: string,
  details?: Record<string, unknown>,
): Promise<void> {
  await audit({
    organization_id: null,
    user_id: req.user!.id,
    actor_type: 'admin',
    actor_id: req.user!.id,
    action,
    subject_type: subjectType,
    subject_id: subjectId,
    details,
    ip_address: req.ip,
  });
}

const templateSchema = z.object({
  agent_key: z.string().min(1).max(100),
  key: z.string().min(1).max(64),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  default_config: z.record(z.string(), z.unknown()).optional(),
});

const versionSchema = z.object({
  version: z.string().min(1).max(32),
  config: z.record(z.string(), z.unknown()).optional(),
  changelog: z.string().max(5000).nullable().optional(),
});

const deploySchema = z.object({
  template_version_id: z.string().uuid(),
  config_override: z.record(z.string(), z.unknown()).optional(),
});

const statusSchema = z.object({
  status: z.enum(['active', 'paused']),
});

/* Templates ---------------------------------------------------------- */

marketplaceRouter.post(
  '/marketplace/templates',
  validateBody(templateSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof templateSchema>;
    const template = await createTemplate(req.user!.id, body);
    await marketplaceAudit(req, 'marketplace.template.create', 'agent_template', template.id, {
      key: template.key,
      agent_key: template.agent_key,
    });
    res.status(201).json({ data: template });
  },
);

marketplaceRouter.get('/marketplace/templates', async (_req: Request, res: Response) => {
  res.status(200).json({ data: await listTemplates() });
});

marketplaceRouter.get(
  '/marketplace/templates/:id',
  async (req: Request, res: Response) => {
    const template = await getTemplate(req.params.id);
    if (!template) throw notFound('Agent template not found');
    const versions = await listTemplateVersions(req.params.id);
    res.status(200).json({ data: { ...template, versions } });
  },
);

/* Template versions --------------------------------------------------- */

marketplaceRouter.post(
  '/marketplace/templates/:id/versions',
  validateBody(versionSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof versionSchema>;
    const version = await createVersion(req.params.id, req.user!.id, body);
    await marketplaceAudit(req, 'marketplace.version.create', 'agent_template_version', version.id, {
      template_id: req.params.id,
      version: version.version,
    });
    res.status(201).json({ data: version });
  },
);

marketplaceRouter.post(
  '/marketplace/templates/:id/versions/:versionId/release',
  async (req: Request, res: Response) => {
    const version = await releaseVersion(req.params.id, req.params.versionId, req.user!.id);
    await marketplaceAudit(req, 'marketplace.version.release', 'agent_template_version', version.id, {
      template_id: req.params.id,
      version: version.version,
    });
    res.status(200).json({ data: version });
  },
);

marketplaceRouter.post(
  '/marketplace/templates/:id/versions/:versionId/deprecate',
  async (req: Request, res: Response) => {
    const version = await deprecateVersion(req.params.id, req.params.versionId, req.user!.id);
    await marketplaceAudit(req, 'marketplace.version.deprecate', 'agent_template_version', version.id, {
      template_id: req.params.id,
      version: version.version,
    });
    res.status(200).json({ data: version });
  },
);

/* Deployments --------------------------------------------------------- */

marketplaceRouter.post(
  '/marketplace/organizations/:organizationId/deployments',
  validateBody(deploySchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof deploySchema>;
    // organization_id is a URL parameter, not a body field: tenantContext
    // rejects a body organization_id that differs from the admin's
    // session organization (same lesson as Phase 10 pilot measurements).
    const deployment = await deployToOrganization(req.params.organizationId, req.user!.id, {
      template_version_id: body.template_version_id,
      config_override: body.config_override,
    });
    await marketplaceAudit(req, 'marketplace.deployment.create', 'agent_deployment', deployment.id, {
      organization_id: req.params.organizationId,
      template_id: deployment.template_id,
      version: deployment.version,
    });
    res.status(201).json({ data: deployment });
  },
);

marketplaceRouter.get('/marketplace/deployments', async (req: Request, res: Response) => {
  const organizationId =
    typeof req.query.organization_id === 'string' && req.query.organization_id.length > 0
      ? req.query.organization_id
      : undefined;
  res.status(200).json({ data: await listDeployments(organizationId) });
});

marketplaceRouter.post(
  '/marketplace/deployments/:id/status',
  validateBody(statusSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof statusSchema>;
    const deployment = await setDeploymentStatus(req.params.id, body.status);
    await marketplaceAudit(req, 'marketplace.deployment.status', 'agent_deployment', deployment.id, {
      organization_id: deployment.organization_id,
      status: body.status,
    });
    res.status(200).json({ data: deployment });
  },
);

/* Performance comparison ---------------------------------------------- */

marketplaceRouter.get(
  '/marketplace/templates/:id/performance',
  async (req: Request, res: Response) => {
    const result = await compareTemplatePerformance(req.params.id);
    res.status(200).json({ data: result });
  },
);
