import type { NextFunction, Request, Response } from 'express';
import { ZodError, type ZodSchema } from 'zod';
import { ApiError, validationError } from '../errors';
import { logger } from '../logger';

/** Validate req.body against a Zod schema; replaces req.body with the parsed value. */
export function validateBody<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.body = schema.parse(req.body);
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(
          validationError(
            'Request validation failed',
            err.issues.map((i) => ({ field: i.path.join('.') || 'body', issue: i.message })),
          ),
        );
      } else {
        next(err);
      }
    }
  };
}

/** Validate req.query against a Zod schema; replaces req.query with the parsed value. */
export function validateQuery<T>(schema: ZodSchema<T>) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    try {
      req.query = schema.parse(req.query) as typeof req.query;
      next();
    } catch (err) {
      if (err instanceof ZodError) {
        next(
          validationError(
            'Query validation failed',
            err.issues.map((i) => ({ field: i.path.join('.') || 'query', issue: i.message })),
          ),
        );
      } else {
        next(err);
      }
    }
  };
}

/** Central error handler: ApiError maps to its status/code; anything else is 500. */
export function errorHandler(err: unknown, req: Request, res: Response, _next: NextFunction): void {
  const requestId = req.requestId ?? 'unknown';
  if (err instanceof ApiError) {
    res.status(err.status).json({
      error: { code: err.code, message: err.message, details: err.details, request_id: requestId },
    });
    return;
  }
  logger.error({ err, request_id: requestId }, 'Unhandled error');
  res.status(500).json({
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong', request_id: requestId },
  });
}

/** 404 for unknown routes under /v1. */
export function notFoundHandler(req: Request, res: Response): void {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: `No route matches ${req.method} ${req.path}`,
      request_id: req.requestId,
    },
  });
}
