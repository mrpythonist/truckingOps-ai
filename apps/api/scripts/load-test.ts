/**
 * Load test (v0.9.8): measures the API under concurrent read load and
 * reports honest numbers. Read-only: GET /health (unauthenticated)
 * and GET /v1/loads (authenticated, one fresh org). Nothing is
 * created except the throwaway org used to sign in.
 *
 * Usage: API_BASE_URL=http://127.0.0.1:3001 npx tsx --env-file=../../.env scripts/load-test.ts
 *   (from apps/api, with the API server running)
 * Env: LOAD_TEST_REQUESTS (default 100), LOAD_TEST_CONCURRENCY (default 10).
 * Exit 0 when every request succeeds; 1 when any request fails or the
 * p95 exceeds 2000 ms on this VM.
 */
const base = process.env.API_BASE_URL ?? 'http://127.0.0.1:3001';
const totalRequests = Number(process.env.LOAD_TEST_REQUESTS ?? 100);
const concurrency = Number(process.env.LOAD_TEST_CONCURRENCY ?? 10);

interface TimedResult {
  ms: number;
  ok: boolean;
  status: number;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[index]!;
}

async function runBatch(
  label: string,
  count: number,
  fn: () => Promise<{ status: number }>,
): Promise<{ ok: number; errors: number; p50: number; p95: number; max: number }> {
  const results: TimedResult[] = [];
  let next = 0;
  async function worker(): Promise<void> {
    while (next < count) {
      const i = next++;
      void i;
      const start = Date.now();
      try {
        const res = await fn();
        results.push({ ms: Date.now() - start, ok: res.status < 400, status: res.status });
      } catch {
        results.push({ ms: Date.now() - start, ok: false, status: 0 });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, count) }, () => worker()));
  const latencies = results.map((r) => r.ms).sort((a, b) => a - b);
  const ok = results.filter((r) => r.ok).length;
  const summary = {
    ok,
    errors: results.length - ok,
    p50: percentile(latencies, 50),
    p95: percentile(latencies, 95),
    max: latencies[latencies.length - 1] ?? 0,
  };
  console.log(
    `${label}: ${count} requests, ok=${summary.ok} errors=${summary.errors} p50=${summary.p50}ms p95=${summary.p95}ms max=${summary.max}ms`,
  );
  return summary;
}

async function main(): Promise<void> {
  const register = await fetch(`${base}/v1/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      organization_name: 'Load Test Carrier',
      email: `loadtest+${Date.now()}@example.test`,
      password: 'TestPassword123!',
      first_name: 'Load',
      last_name: 'Test',
    }),
  });
  if (!register.ok) throw new Error(`register failed: ${register.status}`);
  const body = (await register.json()) as { tokens: { access_token: string } };
  const token = body.tokens.access_token;

  const health = await runBatch('GET /health', totalRequests, async () => {
    const res = await fetch(`${base}/health`);
    return { status: res.status };
  });
  const loads = await runBatch('GET /v1/loads', totalRequests, async () => {
    const res = await fetch(`${base}/v1/loads`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    return { status: res.status };
  });
  const failed = health.errors + loads.errors;
  const slow = health.p95 > 2000 || loads.p95 > 2000;
  console.log(
    failed === 0 && !slow
      ? 'LOAD TEST PASSED'
      : `LOAD TEST FAILED: errors=${failed} p95 health=${health.p95}ms loads=${loads.p95}ms`,
  );
  process.exitCode = failed === 0 && !slow ? 0 : 1;
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
