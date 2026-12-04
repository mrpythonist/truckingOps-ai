import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { query, queryOne } from '../../db';
import { conflict, notFound, validationError } from '../../errors';
import { requireAuth, requirePermission } from '../../middleware/auth';
import { idempotency } from '../../middleware/rateLimit';
import { tenantContext } from '../../middleware/tenant';
import { validateBody } from '../../middleware/validate';
import { audit } from '../../services/auditService';
import { hashPassword } from '../../services/tokenService';
import { listOrgUsers } from './organizations';

export const usersRouter = Router();

// Order matters: authentication first (sets req.user), then tenant
// resolution, then idempotency.
usersRouter.use(requireAuth, tenantContext, idempotency);

const createUserSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(12).max(128),
  first_name: z.string().min(1).max(100),
  last_name: z.string().min(1).max(100),
  role: z.enum(['Owner', 'Dispatcher', 'Office/AR Clerk', 'Safety']),
});

const changeRoleSchema = z.object({
  role: z.enum(['Owner', 'Dispatcher', 'Office/AR Clerk', 'Safety']),
});

usersRouter.get('/', requirePermission('users:manage'), listOrgUsers);

/**
 * Assignable users: id, name, and role for assignment pickers (exceptions,
 * approvals). Readable by anyone who can manage users or triage exceptions;
 * it exposes no more than the assignment UI needs.
 */
usersRouter.get(
  '/assignable',
  requirePermission('users:manage', 'exceptions:manage'),
  async (req: Request, res: Response) => {
    const rows = await query<Record<string, unknown>>(
      `SELECT u.id, u.email, u.first_name, u.last_name, r.name AS role
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.organization_id = $1 AND u.deleted_at IS NULL AND u.status = 'active'
       ORDER BY u.created_at ASC`,
      [req.user!.organization_id],
    );
    res.status(200).json({ data: rows });
  },
);

usersRouter.post(
  '/',
  requirePermission('users:manage'),
  validateBody(createUserSchema),
  async (req: Request, res: Response) => {
    const existing = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE organization_id = $1 AND email = $2 AND deleted_at IS NULL`,
      [req.user!.organization_id, req.body.email],
    );
    if (existing) throw conflict('A user with this email already exists in the organization');
    const role = await queryOne<{ id: string }>(
      `SELECT id FROM roles WHERE organization_id IS NULL AND name = $1`,
      [req.body.role],
    );
    if (!role) throw validationError('Unknown role');
    const user = await queryOne<Record<string, unknown>>(
      `INSERT INTO users (organization_id, email, password_hash, first_name, last_name, role_id)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id, email, first_name, last_name, status, created_at`,
      [
        req.user!.organization_id,
        req.body.email,
        await hashPassword(req.body.password),
        req.body.first_name,
        req.body.last_name,
        role.id,
      ],
    );
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'users.create',
      subject_type: 'user',
      subject_id: String(user!.id),
      details: { email: req.body.email, role: req.body.role },
      ip_address: req.ip,
    });
    res.status(201).json({ user });
  },
);

usersRouter.patch(
  '/:id/role',
  requirePermission('users:manage'),
  validateBody(changeRoleSchema),
  async (req: Request, res: Response) => {
    const target = await queryOne<{ id: string; role_id: string }>(
      `SELECT id, role_id FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [req.params.id, req.user!.organization_id],
    );
    if (!target) throw notFound('User not found in this organization');
    if (target.id === req.user!.id) throw validationError('You cannot change your own role');
    const role = await queryOne<{ id: string }>(
      `SELECT id FROM roles WHERE organization_id IS NULL AND name = $1`,
      [req.body.role],
    );
    if (!role) throw validationError('Unknown role');
    await query(`UPDATE users SET role_id = $1, updated_at = now() WHERE id = $2`, [
      role.id,
      target.id,
    ]);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'users.role_change',
      subject_type: 'user',
      subject_id: target.id,
      details: { new_role: req.body.role },
      ip_address: req.ip,
    });
    res.status(200).json({ ok: true });
  },
);

usersRouter.delete(
  '/:id',
  requirePermission('users:manage'),
  async (req: Request, res: Response) => {
    const target = await queryOne<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 AND organization_id = $2 AND deleted_at IS NULL`,
      [req.params.id, req.user!.organization_id],
    );
    if (!target) throw notFound('User not found in this organization');
    if (target.id === req.user!.id) throw validationError('You cannot remove yourself');
    await query(`UPDATE users SET deleted_at = now(), updated_at = now() WHERE id = $1`, [
      target.id,
    ]);
    await audit({
      organization_id: req.user!.organization_id,
      user_id: req.user!.id,
      actor_type: 'user',
      actor_id: req.user!.id,
      action: 'users.remove',
      subject_type: 'user',
      subject_id: target.id,
      ip_address: req.ip,
    });
    res.status(200).json({ ok: true });
  },
);
