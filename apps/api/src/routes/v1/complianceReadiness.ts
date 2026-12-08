import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import {
  attestControl,
  FRAMEWORK_KEYS,
  getAssessment,
  listAssessments,
  runAssessment,
  type ControlStatus,
  type Framework,
} from '../../services/complianceReadinessService';
import { notFound } from '../../errors';

/**
 * v1.7.0 Compliance readiness assessments.
 *
 * Tenant-scoped readiness checklists against security frameworks
 * (SOC 2, ISO 27001, GDPR, HIPAA). A readiness assessment is NOT a
 * certification, an audit, or a claim of compliance: each control
 * reports met / partial / not met / not assessed with its evidence,
 * and human changes are recorded as attestations. Reads use
 * `enterprise:view`; running an assessment and attesting a control
 * use `enterprise:manage` (Owner only). All writes are audited.
 */

const router = Router();

router.use(requireAuth);
router.use(tenantContext);
router.use(requirePermission('enterprise:view'));

const attestSchema = z.object({
  status: z.enum(['met', 'partial', 'not_met', 'not_assessed']),
  note: z.string().min(1).max(2000),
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

router.get('/frameworks', async (_req: Request, res: Response) => {
  res.json({
    frameworks: FRAMEWORK_KEYS,
    disclaimer:
      'A readiness assessment is a checklist against a framework, not a certification, an audit, or a claim of compliance.',
  });
});

router.post('/:framework/run', requirePermission('enterprise:manage'), async (req: Request, res: Response) => {
  const framework = req.params.framework as Framework;
  if (!FRAMEWORK_KEYS.includes(framework)) throw notFound('Framework not found');
  const assessment = await runAssessment(req.user!.organization_id, req.user!.id, framework);
  await auditManaged(req, 'enterprise.compliance_assessment.run', 'compliance_assessment', assessment.id, {
    framework,
    status: assessment.status,
  });
  res.status(201).json({ assessment });
});

router.get('/', async (req: Request, res: Response) => {
  const framework =
    typeof req.query.framework === 'string' && FRAMEWORK_KEYS.includes(req.query.framework as Framework)
      ? (req.query.framework as Framework)
      : undefined;
  res.json({ assessments: await listAssessments(req.user!.organization_id, framework) });
});

router.get('/:assessmentId', async (req: Request, res: Response) => {
  const assessment = await getAssessment(req.user!.organization_id, req.params.assessmentId);
  if (!assessment) throw notFound('Compliance assessment not found');
  res.json({ assessment });
});

router.patch('/:assessmentId/controls/:controlKey', requirePermission('enterprise:manage'), validateBody(attestSchema), async (req: Request, res: Response) => {
  const input = req.body as z.infer<typeof attestSchema>;
  const assessment = await attestControl(
    req.user!.organization_id,
    req.user!.id,
    req.params.assessmentId,
    req.params.controlKey,
    { status: input.status as ControlStatus, note: input.note },
  );
  await auditManaged(req, 'enterprise.compliance_control.attested', 'compliance_assessment', assessment.id, {
    control: req.params.controlKey,
    status: input.status,
  });
  res.json({ assessment });
});

export const complianceReadinessRouter = router;
export default router;
