import { Router, type Request, type Response } from 'express';
import { pool } from '../../db';
import { redis } from '../../redis';
import { config } from '../../config';

export const healthRouter = Router();

healthRouter.get('/', async (_req: Request, res: Response) => {
  const dependencies: Record<string, string> = {};
  try {
    await pool.query('SELECT 1');
    dependencies.postgres = 'ok';
  } catch {
    dependencies.postgres = 'error';
  }
  try {
    const pong = await redis.ping();
    dependencies.redis = pong === 'PONG' ? 'ok' : 'error';
  } catch {
    dependencies.redis = 'error';
  }
  const healthy = Object.values(dependencies).every((v) => v === 'ok');
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    version: '0.2.0',
    environment: config.NODE_ENV,
    dependencies,
  });
});
