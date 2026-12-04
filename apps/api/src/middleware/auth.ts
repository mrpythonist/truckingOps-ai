import type { NextFunction, Request, Response } from 'express';
import { queryOne } from '../db';
import { forbidden, unauthorized } from '../errors';
import { verifyAccessToken } from '../services/tokenService';
import type { AuthRequestUser } from '../types';

/** Require a valid Bearer access token; loads the user and permissions. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const header = req.header('Authorization');
    if (!header || !header.startsWith('Bearer ')) throw unauthorized();
    const payload = verifyAccessToken(header.slice('Bearer '.length));
    const row = await queryOne<{
      id: string;
      organization_id: string;
      email: string;
      role_id: string;
      role_name: string;
      status: string;
      email_verified_at: string | null;
      totp_enabled: boolean;
    }>(
      `SELECT u.id, u.organization_id, u.email, u.role_id, r.name AS role_name, u.status,
              u.email_verified_at, u.totp_enabled
       FROM users u JOIN roles r ON r.id = u.role_id
       WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [payload.sub],
    );
    if (!row) throw unauthorized('Session user no longer exists');
    if (row.status === 'suspended') throw forbidden('Your account is suspended');
    const permRows = await queryOne<{ perms: string[] }>(
      `SELECT COALESCE(array_agg(p.key), '{}') AS perms
       FROM role_permissions rp JOIN permissions p ON p.id = rp.permission_id
       WHERE rp.role_id = $1`,
      [row.role_id],
    );
    const permissions = permRows?.perms ?? [];
    const user: AuthRequestUser = {
      id: row.id,
      organization_id: row.organization_id,
      email: row.email,
      role_id: row.role_id,
      role_name: row.role_name,
      permissions,
      email_verified_at: row.email_verified_at,
      totp_enabled: row.totp_enabled,
      is_platform_admin: row.role_name === 'Platform Admin',
    };
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/** Require one of the given permission keys (checked against the DB-loaded list). */
export function requirePermission(...keys: string[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      next(unauthorized());
      return;
    }
    const allowed = keys.some((k) => req.user!.permissions.includes(k));
    if (!allowed) {
      next(forbidden(`Requires permission: ${keys.join(' or ')}`));
      return;
    }
    next();
  };
}

/** Require the Platform Admin role (internal operator path; all reads are audited). */
export function requirePlatformAdmin(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next(unauthorized());
    return;
  }
  if (!req.user.is_platform_admin) {
    next(forbidden('Platform Admin role required'));
    return;
  }
  next();
}
