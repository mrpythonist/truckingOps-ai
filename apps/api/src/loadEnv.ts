import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Load the repository-root `.env` into `process.env` (keys already set in
 * the environment win). The API entry points run outside the test harness,
 * which has its own loader (`tests/setup.ts`); without this, the documented
 * `npm run db:migrate` / `npm run dev` steps fail with "Invalid
 * configuration" because `config.ts` reads `process.env` only.
 * A missing file (for example production, where the environment comes from
 * the shell) is silently ignored. Never commit `.env`.
 */
const envPath = path.resolve(__dirname, '..', '..', '..', '.env');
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
} catch {
  // No local .env: environment comes from the shell.
}
