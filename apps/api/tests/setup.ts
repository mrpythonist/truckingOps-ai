import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeAll } from 'vitest';

const repoRoot = path.resolve(process.cwd(), '../..');

/** Load the local .env (created by the environment setup) into process.env. */
function loadDotEnv(): void {
  const envPath = path.join(repoRoot, '.env');
  try {
    const content = readFileSync(envPath, 'utf8');
    for (const line of content.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq);
      const value = trimmed.slice(eq + 1);
      if (!(key in process.env)) process.env[key] = value;
    }
    if (!process.env.DATABASE_URL) {
      throw new Error(`.env at ${envPath} has no DATABASE_URL`);
    }
  } catch (err) {
    // Fail loudly: without .env the tests cannot reach the test database.
    throw new Error(`Could not load test environment from ${envPath}: ${(err as Error).message}`);
  }
}

loadDotEnv();
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET ?? 'test-secret-at-least-16-chars';
process.env.ENCRYPTION_KEY = process.env.ENCRYPTION_KEY ?? 'test-encryption-key-32-chars!!';
process.env.EMAIL_MODE = 'log';
process.env.QUEUE_ENABLED = 'false';
// The suite registers many organizations from one IP; raise only the
// per-IP registration cap. The per-account login cap (20) stays at its
// production value so the rate-limit test still exercises it.
process.env.RATE_LIMIT_REGISTER_MAX = '1000';
// The full suite makes several hundred /v1 requests from one IP inside a
// minute; raise the per-IP API cap for tests only (production default 300).
process.env.RATE_LIMIT_API_MAX = '5000';

beforeAll(async () => {
  // Dynamic import: config is loaded only after .env has been parsed above.
  const { migrateUp } = await import('../src/db/migrate');
  await migrateUp();
}, 120_000);
