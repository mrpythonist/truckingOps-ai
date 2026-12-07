import type { NextFunction, Request, Response } from 'express';
import { createHash } from 'node:crypto';
import { query, queryOne } from '../db';
import { conflict, rateLimited } from '../errors';
import { logger } from '../logger';
import { redis } from '../redis';

export interface RateLimitOptions {
  windowSeconds: number;
  max: number;
  keyPrefix: string;
  /** Extra key material, e.g. the account email, so one account being
   * hammered does not block every other account from the same IP. */
  keyFn?: (req: Request) => string;
}

/**
 * Redis-backed fixed-window rate limiter. Counts per key (per IP, or per
 * organization when authenticated). Returns X-RateLimit-* headers.
 * If Redis is unavailable the request is allowed and the failure is logged,
 * so a Redis outage does not take the API down; the outage is visible in
 * logs and in the /v1/health dependencies check.
 */
export function rateLimit(options: RateLimitOptions) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const identity = req.user?.organization_id ?? req.ip ?? 'unknown';
    const extra = options.keyFn ? `:${options.keyFn(req)}` : '';
    const key = `ratelimit:${options.keyPrefix}:${identity}${extra}`;
    try {
      const count = await redis.incr(key);
      if (count === 1) await redis.expire(key, options.windowSeconds);
      const ttl = await redis.ttl(key);
      res.setHeader('X-RateLimit-Limit', String(options.max));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.max - count)));
      res.setHeader('X-RateLimit-Reset', String(Math.floor(Date.now() / 1000) + Math.max(ttl, 0)));
      if (count > options.max) {
        next(
          rateLimited(`Rate limit exceeded: ${options.max} requests per ${options.windowSeconds}s`),
        );
        return;
      }
      next();
    } catch (err) {
      logger.error({ err }, 'Rate limiter Redis error; allowing request');
      next();
    }
  };
}

function emailFromBody(req: Request): string {
  const email = (req.body as Record<string, unknown> | undefined)?.email;
  return typeof email === 'string' ? email.toLowerCase() : 'unknown';
}

/** Limits are env-overridable for tests; the defaults are the production values. */
function envInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

// Login and password flows are throttled per account (IP + email), so
// hammering one account does not lock out every other user behind the
// same NAT. Registration is throttled per IP to slow account farming.
export const publicAuthRateLimit = rateLimit({
  windowSeconds: 900,
  max: envInt('RATE_LIMIT_AUTH_MAX', 20),
  keyPrefix: 'auth',
  keyFn: emailFromBody,
});
export const publicRegisterRateLimit = rateLimit({
  windowSeconds: 900,
  max: envInt('RATE_LIMIT_REGISTER_MAX', 50),
  keyPrefix: 'register',
});
export const apiRateLimit = rateLimit({
  windowSeconds: 60,
  max: envInt('RATE_LIMIT_API_MAX', 300),
  keyPrefix: 'api',
});

interface StoredIdempotency {
  response_status: number;
  response_body: Record<string, unknown>;
  request_hash: string;
}

/**
 * Idempotency for POST endpoints that create records or cause effects.
 * Same key + same payload returns the stored response (200). Same key +
 * different payload returns 409. Keys are scoped per organization and
 * retained for at least 30 days (cleanup is a retention job, Phase 1 doc).
 */
export function idempotency(req: Request, res: Response, next: NextFunction): void {
  const key = req.header('Idempotency-Key');
  if (!key || !req.user) {
    next();
    return;
  }
  // req.path is mount-point-relative: the same logical request hashes
  // differently in each router that applies this middleware (for
  // POST /v1/users, the root-mounted routers see `/users` while the
  // users router itself sees `/`). The innermost wrapper stores its
  // hash while the outermost does the replay lookup, so a replay never
  // matched and always got 409. The original URL is stable across
  // routers, so the hash uses it (without the query string).
  const fullPath = req.originalUrl.split('?')[0];
  const requestHash = createHash('sha256')
    .update(JSON.stringify({ method: req.method, path: fullPath, body: req.body ?? null }))
    .digest('hex');
  void (async () => {
    try {
      const stored = await queryOne<StoredIdempotency>(
        `SELECT response_status, response_body, request_hash FROM idempotency_keys
         WHERE organization_id = $1 AND key = $2`,
        [req.user!.organization_id, key],
      );
      if (stored) {
        if (stored.request_hash !== requestHash) {
          next(conflict('Idempotency key was already used with a different request'));
          return;
        }
        res.status(200).json(stored.response_body);
        return;
      }
      const originalJson = res.json.bind(res);
      res.json = ((body: unknown) => {
        // Await the store before responding: a replay arriving immediately
        // after the first response must find the stored key.
        void (async () => {
          try {
            await query(
              `INSERT INTO idempotency_keys (organization_id, key, request_hash, response_status, response_body)
               VALUES ($1, $2, $3, $4, $5) ON CONFLICT (organization_id, key) DO NOTHING`,
              [req.user!.organization_id, key, requestHash, res.statusCode, JSON.stringify(body)],
            );
          } catch (err) {
            logger.error({ err }, 'Failed to store idempotency key');
          }
          originalJson(body as Record<string, unknown>);
        })();
        return res;
      }) as typeof res.json;
      next();
    } catch (err) {
      logger.error({ err }, 'Idempotency middleware error; continuing without idempotency');
      next();
    }
  })();
}
