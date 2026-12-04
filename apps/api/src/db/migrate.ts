import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import { config, databaseUrl } from '../config';
import { logger } from '../logger';

export const MIGRATIONS_DIR = path.resolve(__dirname, '../../../..', 'db', 'migrations');

export interface MigrationFile {
  name: string;
  version: string;
  upPath: string;
  downPath: string | null;
}

export async function listMigrations(): Promise<MigrationFile[]> {
  const entries = await readdir(MIGRATIONS_DIR);
  const ups = entries.filter((e) => /^\d+_.+\.sql$/.test(e) && !e.endsWith('.down.sql')).sort();
  return ups.map((up) => {
    const version = up.split('_')[0];
    const down = `${up.replace(/\.sql$/, '')}.down.sql`;
    return {
      name: up,
      version,
      upPath: path.join(MIGRATIONS_DIR, up),
      downPath: entries.includes(down) ? path.join(MIGRATIONS_DIR, down) : null,
    };
  });
}

async function ensureMigrationsTable(client: Client): Promise<void> {
  await client.query(
    `CREATE TABLE IF NOT EXISTS schema_migrations (
       version TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
     )`,
  );
}

export async function appliedVersions(client: Client): Promise<string[]> {
  await ensureMigrationsTable(client);
  const result = await client.query<{ version: string }>(
    `SELECT version FROM schema_migrations ORDER BY version ASC`,
  );
  return result.rows.map((r) => r.version);
}

/** Apply all pending migrations in order, each in its own transaction. */
export async function migrateUp(targetConnectionString?: string): Promise<string[]> {
  const client = new Client({ connectionString: targetConnectionString ?? databaseUrl() });
  await client.connect();
  try {
    const applied = new Set(await appliedVersions(client));
    const migrations = await listMigrations();
    const ran: string[] = [];
    for (const migration of migrations) {
      if (applied.has(migration.version)) continue;
      const sql = await readFile(migration.upPath, 'utf8');
      await client.query('BEGIN');
      try {
        await client.query(sql);
        await client.query(`INSERT INTO schema_migrations (version, name) VALUES ($1, $2)`, [
          migration.version,
          migration.name,
        ]);
        await client.query('COMMIT');
      } catch (err) {
        await client.query('ROLLBACK');
        throw err;
      }
      logger.info({ migration: migration.name }, 'Migration applied');
      ran.push(migration.name);
    }
    return ran;
  } finally {
    await client.end();
  }
}

/** Roll back the most recently applied migration (requires its .down.sql). */
export async function migrateDown(targetConnectionString?: string): Promise<string> {
  const client = new Client({ connectionString: targetConnectionString ?? databaseUrl() });
  await client.connect();
  try {
    const applied = await appliedVersions(client);
    if (applied.length === 0) throw new Error('No migrations applied; nothing to roll back');
    const lastVersion = applied[applied.length - 1];
    const migrations = await listMigrations();
    const migration = migrations.find((m) => m.version === lastVersion);
    if (!migration || !migration.downPath) {
      throw new Error(`Migration ${lastVersion} has no down file; cannot roll back`);
    }
    const sql = await readFile(migration.downPath, 'utf8');
    await client.query('BEGIN');
    try {
      await client.query(sql);
      await client.query(`DELETE FROM schema_migrations WHERE version = $1`, [lastVersion]);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    }
    logger.info({ migration: migration.name }, 'Migration rolled back');
    return migration.name;
  } finally {
    await client.end();
  }
}

export function isTestEnv(): boolean {
  return config.NODE_ENV === 'test';
}
