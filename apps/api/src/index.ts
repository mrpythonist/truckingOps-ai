import './loadEnv';
import { createApp } from './app';
import { config } from './config';
import { closePool } from './db';
import { logger } from './logger';
import { closeQueue, startWorker } from './services/queue';
import { closeRedis } from './redis';

const app = createApp();
const server = app.listen(config.PORT, () => {
  logger.info({ port: config.PORT, env: config.NODE_ENV }, 'TruckingOps API listening');
  startWorker();
});

async function shutdown(signal: string): Promise<void> {
  logger.info({ signal }, 'Shutting down');
  server.close(async () => {
    await closeQueue();
    await closePool();
    await closeRedis();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10_000).unref();
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
