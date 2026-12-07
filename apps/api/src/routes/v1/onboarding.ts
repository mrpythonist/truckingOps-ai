import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  acceptInvitation,
  completeStep,
  createInvitation,
  getOrCreateChecklist,
  listInvitations,
  revokeInvitation,
  skipStep,
} from '../../services/onboardingService';

/**
 * Customer onboarding (v0.9.0): the nine-step readiness checklist and
 * user invitations. Steps complete only against live data (see
 * services/onboardingService.ts); nothing is marked done on a say-so.
 * Invitation acceptance is unauthenticated — the token is the credential
 * — so it lives outside the requireAuth block below.
 */
export const onboardingRouter = Router();

const acceptSchema = z.object({
  token: z.string().min(1).max(200),
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  password: z.string().min(12).max(200),
});

onboardingRouter.post(
  '/invitations/accept',
  validateBody(acceptSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof acceptSchema>;
    const result = await acceptInvitation(
      body.token,
      body.first_name,
      body.last_name,
      body.password,
    );
    res.status(201).json({ data: result });
  },
);

onboardingRouter.use(requireAuth, tenantContext, idempotency);

onboardingRouter.get(
  '/checklist',
  requirePermission('onboarding:view'),
  async (req: Request, res: Response) => {
    const checklist = await getOrCreateChecklist(req.user!.organization_id, req.user!.id);
    res.status(200).json({ data: checklist });
  },
);

const stepBodySchema = z.object({ notes: z.string().max(1000).optional() });

onboardingRouter.post(
  '/checklist/steps/:step/complete',
  requirePermission('onboarding:manage'),
  validateBody(stepBodySchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof stepBodySchema>;
    const checklist = await completeStep(
      req.user!.organization_id,
      req.user!.id,
      req.params.step,
      body.notes,
    );
    res.status(200).json({ data: checklist });
  },
);

onboardingRouter.post(
  '/checklist/steps/:step/skip',
  requirePermission('onboarding:manage'),
  validateBody(stepBodySchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof stepBodySchema>;
    const checklist = await skipStep(
      req.user!.organization_id,
      req.user!.id,
      req.params.step,
      body.notes,
    );
    res.status(200).json({ data: checklist });
  },
);

const inviteSchema = z.object({
  email: z.string().email().max(255),
  role: z.string().min(1).max(100),
});

onboardingRouter.post(
  '/invitations',
  requirePermission('onboarding:manage'),
  validateBody(inviteSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof inviteSchema>;
    const { invitation, token } = await createInvitation(
      req.user!.organization_id,
      req.user!.id,
      body.email,
      body.role,
    );
    // The token is returned once, at creation. It is never stored and
    // never returned again; the caller passes it to the invitee.
    res.status(201).json({ data: { ...invitation, token } });
  },
);

onboardingRouter.get(
  '/invitations',
  requirePermission('onboarding:view'),
  async (req: Request, res: Response) => {
    const invitations = await listInvitations(req.user!.organization_id);
    res.status(200).json({ data: invitations });
  },
);

onboardingRouter.post(
  '/invitations/:id/revoke',
  requirePermission('onboarding:manage'),
  async (req: Request, res: Response) => {
    const invitation = await revokeInvitation(
      req.user!.organization_id,
      req.user!.id,
      req.params.id,
    );
    res.status(200).json({ data: invitation });
  },
);
