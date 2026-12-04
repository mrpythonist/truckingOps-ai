import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { notFound } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';

export const organizationsRouter = Router();

// Order matters: authentication first (sets req.user), then tenant
// resolution, then idempotency. Router-level middleware registered in
// app.ts runs before any per-route requireAuth, so it cannot see req.user.
organizationsRouter.use(requireAuth, tenantContext, idempotency);

const updateOrgSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  legal_name: z.string().max(200).nullable().optional(),
  mc_number: z.string().max(20).nullable().optional(),
  dot_number: z.string().max(20).nullable().optional(),
  phone: z.string().max(30).nullable().optional(),
  email: z.string().email().max(255).nullable().optional(),
  timezone: z.string().max(60).optional(),
});

organizationsRouter.get('/me', async (req: Request, res: Response) => {
  const org = await queryOne<Record<string, unknown>>(
    `SELECT id, name, legal_name, mc_number, dot_number, phone, email, timezone,
            status, onboarding_status, created_at, updated_at
     FROM organizations WHERE id = $1 AND deleted_at IS NULL`,
    [req.user!.organization_id],
  );
  if (!org) throw notFound('Organization not found');
  res.status(200).json({ organization: org });
});

organizationsRouter.patch(
  '/me',
  requirePermission('organization:manage'),
  validateBody(updateOrgSchema),
  async (req: Request, res: Response) => {
    const fields = req.body as Record<string, unknown>;
    const sets: string[] = [];
    const values: unknown[] = [];
    for (const [key, value] of Object.entries(fields)) {
      values.push(value);
      sets.push(`${key} = $${values.length}`);
    }
    if (sets.length === 0) {
      res.status(200).json({ organization: await currentOrg(req.user!.organization_id) });
      return;
    }
    values.push(req.user!.organization_id);
    const org = await queryOne<Record<string, unknown>>(
      `UPDATE organizations SET ${sets.join(', ')}, updated_at = now()
       WHERE id = $${values.length} AND deleted_at IS NULL RETURNING
       id, name, legal_name, mc_number, dot_number, phone, email, timezone,
       status, onboarding_status, created_at, updated_at`,
      values,
    );
    if (!org) throw notFound('Organization not found');
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'organization.update',
      subject_type: 'organization',
      subject_id: req.user!.organization_id,
      details: { changed_fields: Object.keys(fields) },
      ip_address: req.ip,
    });
    res.status(200).json({ organization: org });
  },
);

async function currentOrg(organizationId: string): Promise<Record<string, unknown> | null> {
  return queryOne<Record<string, unknown>>(
    `SELECT id, name, legal_name, mc_number, dot_number, phone, email, timezone,
            status, onboarding_status, created_at, updated_at
     FROM organizations WHERE id = $1 AND deleted_at IS NULL`,
    [organizationId],
  );
}

export async function listOrgUsers(req: Request, res: Response): Promise<void> {
  const rows = await query<Record<string, unknown>>(
    `SELECT u.id, u.email, u.first_name, u.last_name, r.name AS role, u.status,
            u.email_verified_at, u.last_login_at, u.created_at
     FROM users u JOIN roles r ON r.id = u.role_id
     WHERE u.organization_id = $1 AND u.deleted_at IS NULL
     ORDER BY u.created_at ASC`,
    [req.user!.organization_id],
  );
  res.status(200).json({ data: rows });
}
