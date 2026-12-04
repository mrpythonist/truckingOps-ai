import cors from 'cors';
import express, { type Express } from 'express';
import 'express-async-errors';
import helmet from 'helmet';
import { errorHandler, notFoundHandler } from './middleware/validate';
import { apiRateLimit } from './middleware/rateLimit';
import { requestId } from './middleware/requestId';
import { adminRouter } from './routes/v1/admin';
import { authRouter } from './routes/v1/auth';
import { dashboardRouter } from './routes/v1/dashboard';
import { healthRouter } from './routes/v1/health';
import { organizationsRouter } from './routes/v1/organizations';
import { usersRouter } from './routes/v1/users';
import { logger } from './logger';

export function createApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({ origin: process.env.WEB_ORIGIN ?? 'http://localhost:3000', credentials: true }));
  app.use(express.json({ limit: '1mb' }));
  app.use(requestId);
  app.use((req, _res, next) => {
    logger.debug({ method: req.method, path: req.path, request_id: req.requestId }, 'Request');
    next();
  });

  // Health is unversioned and unauthenticated.
  app.use('/health', healthRouter);

  const v1 = express.Router();
  v1.use(apiRateLimit);
  v1.use('/auth', authRouter);
  v1.use('/organizations', organizationsRouter);
  v1.use('/users', usersRouter);
  v1.use('/dashboard', dashboardRouter);
  v1.use('/admin', adminRouter);
  app.use('/v1', v1);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
