import type { NextFunction, Request, Response } from 'express';
import { forbidden } from '../errors';
import { redis } from '../redis';

/**
 * Tenant context. The organization is resolved from the authenticated
 * session only, never from a client-supplied parameter. Any request body
 * that names a different organization_id is rejected here.
 */
export function tenantContext(req: Request, _res: Response, next: NextFunction): void {
  if (!req.user) {
    next();
    return;
  }
  const bodyOrg = (req.body as Record<string, unknown> | undefined)?.organization_id;
  if (typeof bodyOrg === 'string' && bodyOrg !== req.user.organization_id) {
    next(forbidden('organization_id in the request does not match your session'));
    return;
  }
  next();
}

/** Shared tenant-scoping helper: every tenant query must include this filter. */
export function tenantFilter(organizationId: string): { clause: string; params: unknown[] } {
  return { clause: 'organization_id = $1', params: [organizationId] };
}

export { redis };
