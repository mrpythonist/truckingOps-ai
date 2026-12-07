import { Router, type Request, type Response } from 'express';
import { pool } from '../../db';
import { redis } from '../../redis';
import { config } from '../../config';
import { getQueueCounts } from '../../services/queue';
import { PLATFORM_VERSION } from '../../version';

export const healthRouter = Router();

healthRouter.get('/', async (_req: Request, res: Response) => {
  const dependencies: Record<string, string> = {};
  let migrationsApplied: number | null = null;
  try {
    await pool.query('SELECT 1');
    dependencies.postgres = 'ok';
    const rows = await pool.query<{ count: string }>(
      `SELECT COUNT(*) AS count FROM schema_migrations`,
    );
    migrationsApplied = Number(rows.rows[0]?.count ?? 0);
  } catch {
    dependencies.postgres = 'error';
  }
  try {
    const pong = await redis.ping();
    dependencies.redis = pong === 'PONG' ? 'ok' : 'error';
  } catch {
    dependencies.redis = 'error';
  }
  let queue: Record<string, number> | string = 'error';
  try {
    queue = await getQueueCounts();
    dependencies.queue = 'ok';
  } catch {
    dependencies.queue = 'error';
  }
  const healthy = Object.values(dependencies).every((v) => v === 'ok');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    version: PLATFORM_VERSION,
    environment: config.NODE_ENV,
    uptime_seconds: Math.floor(process.uptime()),
    migrations_applied: migrationsApplied,
    queue,
    dependencies,
  });
});
