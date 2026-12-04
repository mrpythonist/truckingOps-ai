import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { queryOne } from '../../db';
import { logger } from '../../logger';
import { validateBody } from '../../middleware/validate';

/**
 * Public contact and demo-request form (marketing site). No authentication:
 * these are pre-customer enquiries. The submission is stored and worked by
 * Platform Admins in the operations console (v0.3.6). No email is sent for
 * a submission in Phase 2 (no mail provider is wired); the request is
 * logged and stored only. Rate limiting comes from the /v1 router.
 */
export const contactRouter = Router();

const contactRequestSchema = z.object({
  type: z.enum(['contact', 'demo']),
  name: z.string().min(1).max(200),
  email: z.string().email().max(255),
  company: z.string().max(200).optional(),
  fleet_size: z.number().int().min(1).max(10000).optional(),
  message: z.string().max(5000).optional(),
});

contactRouter.post('/', validateBody(contactRequestSchema), async (req: Request, res: Response) => {
  const row = await queryOne<{ id: string; type: string; created_at: string }>(
    `INSERT INTO contact_requests (type, name, email, company, fleet_size, message)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, type, created_at`,
    [
      req.body.type,
      req.body.name,
      req.body.email,
      req.body.company ?? null,
      req.body.fleet_size ?? null,
      req.body.message ?? null,
    ],
  );
  logger.info(
    { contact_request_id: row?.id, type: req.body.type },
    'Contact request received (stored; no email sent — no mail provider wired)',
  );
  res.status(201).json({ contact_request: row });
});
