import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Assigns X-Request-Id to every request; used in logs and error bodies. */
export function requestId(req: Request, res: Response, next: NextFunction): void {
  const id = req.header('X-Request-Id') || `req_${randomUUID().replace(/-/g, '')}`;
  req.requestId = id;
  res.setHeader('X-Request-Id', id);
  next();
}
