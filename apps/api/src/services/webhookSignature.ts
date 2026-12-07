import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Inbound webhook signature verification (v0.9.6).
 *
 * No inbound webhook exists yet — every provider integration today is
 * pull-based (Samsara/Motive sync, QuickBooks OAuth) — so this module
 * is the shared primitive the FIRST webhook integration must use, not
 * a claim that any webhook is verified today. It implements the
 * SECURITY.md section 7 contract: HMAC-SHA256 over
 * `<unix timestamp>.<raw body>`, a timestamp window, and a
 * timing-safe comparison.
 *
 * Verification needs the RAW request body: a route that uses this must
 * capture `express.raw()` before `express.json()` parses the payload,
 * or the signature will never match. Replay protection is the caller's
 * job: store the delivery id in `idempotency_keys` (or a
 * provider-deliveries table) and refuse a second delivery, the same
 * way the API idempotency middleware does for POSTs.
 */

export const WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS = 300;

/** Sign a raw body the way a provider would: `t=<ts>,v1=<hex hmac>`. */
export function signWebhookPayload(secret: string, timestampSeconds: number, rawBody: string): string {
  const hmac = createHmac('sha256', secret)
    .update(`${timestampSeconds}.${rawBody}`)
    .digest('hex');
  return `t=${timestampSeconds},v1=${hmac}`;
}

export interface VerifyWebhookOptions {
  secret: string;
  /** The exact bytes the provider signed (not the parsed JSON). */
  rawBody: string;
  /** The signature header value, `t=<ts>,v1=<hex>`. */
  signatureHeader: string | undefined;
  /** Tolerance for the timestamp window, in seconds (default 300). */
  toleranceSeconds?: number;
  /** Unix time in seconds; defaults to now (injectable for tests). */
  nowSeconds?: number;
}

/**
 * Verify a webhook signature. Returns false — never throws — for a
 * missing, malformed, stale, or mismatched signature, so callers can
 * answer 401 uniformly without leaking which check failed.
 */
export function verifyWebhookSignature(options: VerifyWebhookOptions): boolean {
  const { secret, rawBody, signatureHeader } = options;
  if (!secret || !signatureHeader) return false;
  const tolerance = options.toleranceSeconds ?? WEBHOOK_TIMESTAMP_TOLERANCE_SECONDS;
  const now = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const match = /^t=(\d+),v1=([0-9a-fA-F]+)$/.exec(signatureHeader.trim());
  if (!match) return false;
  const timestamp = Number(match[1]);
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > tolerance) return false;
  const expected = createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest();
  const provided = Buffer.from(match[2], 'hex');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}
