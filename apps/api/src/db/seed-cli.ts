import '../loadEnv';
import { query } from '../db';
import { logger } from '../logger';

/**
 * Seed CLI. Seeds only platform data that migrations do not already seed:
 * nothing extra in v0.2.1. Roles, permissions, agents and workflows are
 * seeded by migrations 001 and 007. This command exists so the documented
 * setup step `npm run db:seed` works, and verifies the seed state.
 * No demo loads, brokers, or invoices are ever seeded.
 */
async function main(): Promise<void> {
  const roles = await query<{ name: string }>(
    `SELECT name FROM roles WHERE organization_id IS NULL ORDER BY name`,
  );
  const permissions = await query<{ key: string }>(`SELECT key FROM permissions ORDER BY key`);
  const agents = await query<{ key: string }>(`SELECT key FROM agents ORDER BY key`);
  const workflows = await query<{ key: string }>(`SELECT key FROM workflows ORDER BY key`);
  logger.info(
    {
      roles: roles.map((r) => r.name),
      permission_count: permissions.length,
      agents: agents.map((a) => a.key),
      workflows: workflows.map((w) => w.key),
    },
    'Seed state verified (migrations 001 and 007 own the seed data)',
  );
  // eslint-disable-next-line no-console
  console.log(
    `Seed OK: ${roles.length} roles, ${permissions.length} permissions, ${agents.length} agents, ${workflows.length} workflows.`,
  );
}

main()
  .catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.error(err);
    process.exit(1);
  })
  .finally(() => {
    void import('../db').then(({ closePool }) => closePool());
  });
