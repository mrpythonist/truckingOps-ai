import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { INTENT_CATALOG, askAssistant, listQueries } from '../../services/assistantService';

/**
 * Natural language operations assistant routes (v0.8.3).
 *
 * DETERMINISTIC, NOT A FREE-FORM LLM: questions match an allowlisted
 * intent catalog; answers are computed from the tenant's own database
 * rows with parameterized queries. No model call, no API key, $0.
 * Every question is logged, answered or not, and every answer cites
 * its source rows.
 */

export const assistantRouter = Router();
assistantRouter.use(requireAuth, tenantContext, idempotency);

const askSchema = z.object({
  question: z.string().min(1).max(1000),
});

assistantRouter.post(
  '/assistant/ask',
  requirePermission('assistant:ask'),
  validateBody(askSchema),
  async (req: Request, res: Response) => {
    const result = await askAssistant(
      req.user!.organization_id,
      req.user!.id,
      req.user!.permissions,
      (req.body as { question: string }).question,
    );
    res.json({ data: result });
  },
);

assistantRouter.get(
  '/assistant/history',
  requirePermission('assistant:ask'),
  async (req: Request, res: Response) => {
    res.json({ data: await listQueries(req.user!.organization_id) });
  },
);

assistantRouter.get(
  '/assistant/supported',
  requirePermission('assistant:ask'),
  async (_req: Request, res: Response) => {
    res.json({ data: INTENT_CATALOG });
  },
);
