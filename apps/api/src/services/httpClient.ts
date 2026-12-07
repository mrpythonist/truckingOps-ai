/**
 * Outbound HTTP with timeout and retry (v0.9.7).
 *
 * Every provider call in the codebase used bare `fetch()` with no
 * timeout and no retry: a hung provider hung the request, and a
 * transient 429/5xx failed the whole operation. This helper is the
 * single place provider calls go through now: a per-attempt timeout
 * (AbortController, 10 s default), retries on network errors,
 * timeouts, 429 and 5xx with exponential backoff and full jitter,
 * and `Retry-After` honoured on 429 (capped at 30 s). Other 4xx
 * responses are returned as-is — the caller already handles them —
 * and the final 429/5xx response is returned, not thrown, so existing
 * error handling (`if (!res.ok)`) keeps working.
 */

export interface FetchRetryOptions {
  /** Total attempts including the first (default 3). */
  maxAttempts?: number;
  /** Per-attempt timeout in milliseconds (default 10_000). */
  timeoutMs?: number;
  /** Base backoff in milliseconds; delay is random in [0, base * 2^attempt] (default 500). */
  backoffMs?: number;
  /** Called before each retry; useful for logging in callers. */
  onRetry?: (attempt: number, delayMs: number, reason: string) => void;
}

const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_BACKOFF_MS = 500;
const MAX_RETRY_AFTER_MS = 30_000;

function retryAfterMs(res: Response): number | null {
  const header = res.headers.get('retry-after');
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  const date = Date.parse(header);
  if (!Number.isNaN(date)) return Math.max(0, Math.min(date - Date.now(), MAX_RETRY_AFTER_MS));
  return null;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  options: FetchRetryOptions = {},
): Promise<Response> {
  const maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const backoffMs = options.backoffMs ?? DEFAULT_BACKOFF_MS;
  let lastError: unknown = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      if (!isRetryableStatus(res.status) || attempt === maxAttempts) return res;
      const wait = retryAfterMs(res) ?? Math.floor(Math.random() * backoffMs * 2 ** (attempt - 1));
      options.onRetry?.(attempt, wait, `HTTP ${res.status}`);
      await delay(wait);
      continue;
    } catch (err) {
      lastError = err;
      if (attempt === maxAttempts) throw err;
      const reason =
        err instanceof Error && err.name === 'AbortError'
          ? `timeout after ${timeoutMs}ms`
          : err instanceof Error
            ? err.message
            : 'network error';
      const wait = Math.floor(Math.random() * backoffMs * 2 ** (attempt - 1));
      options.onRetry?.(attempt, wait, reason);
      await delay(wait);
    } finally {
      clearTimeout(timer);
    }
  }
  // Unreachable: the loop either returns a response or throws.
  throw lastError instanceof Error ? lastError : new Error('fetchWithRetry failed');
}
