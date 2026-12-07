import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import {
  createFeedback,
  getIncidentWithUpdates,
  getPublishedKbArticle,
  listFeedback,
  listIncidents,
  listKbArticles,
} from '../../services/supportCenterService';

/**
 * Customer support center (v0.9.4).
 *
 * Public (no auth): published KB articles and service incidents —
 * the status page anyone can read. These live on
 * `publicSupportCenterRouter`, mounted directly on the app in app.ts:
 * root-mounted v1 routers apply requireAuth to every /v1/* path (the
 * same reason the OAuth callbacks are mounted outside /v1), so a
 * public route cannot live inside the /v1 router. Tenant: customer
 * feedback for their own organisation. Admin (routes/v1/admin.ts):
 * KB, incident, and feedback-status management.
 */
export const supportCenterRouter = Router();
export const publicSupportCenterRouter = Router();

// --- Public: knowledge base + status page (no authentication) ---

publicSupportCenterRouter.get('/kb', async (req: Request, res: Response) => {
  const category = typeof req.query.category === 'string' ? req.query.category : undefined;
  res.status(200).json({ data: await listKbArticles(true, category) });
});

publicSupportCenterRouter.get('/kb/:slug', async (req: Request, res: Response) => {
  res.status(200).json({ data: await getPublishedKbArticle(req.params.slug) });
});

publicSupportCenterRouter.get('/incidents', async (_req: Request, res: Response) => {
  res.status(200).json({ data: await listIncidents() });
});

publicSupportCenterRouter.get('/incidents/:id', async (req: Request, res: Response) => {
  res.status(200).json({ data: await getIncidentWithUpdates(req.params.id) });
});

// --- Tenant: customer feedback ---

supportCenterRouter.use(requireAuth, tenantContext, idempotency);

const feedbackSchema = z.object({
  type: z.enum(['feature_request', 'bug_report', 'general']),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(10000),
});

supportCenterRouter.post(
  '/feedback',
  validateBody(feedbackSchema),
  async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof feedbackSchema>;
    const row = await createFeedback(req.user!.organization_id, req.user!.id, body);
    res.status(201).json({ data: row });
  },
);

supportCenterRouter.get('/feedback', async (req: Request, res: Response) => {
  res.status(200).json({ data: await listFeedback(req.user!.organization_id) });
});
