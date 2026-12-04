import type { ApiErrorCode } from '@truckingops/shared';

/** Application error carrying the API error code and HTTP status. */
export class ApiError extends Error {
  readonly code: ApiErrorCode;
  readonly status: number;
  readonly details?: Array<{ field: string; issue: string }>;

  constructor(
    code: ApiErrorCode,
    status: number,
    message: string,
    details?: Array<{ field: string; issue: string }>,
  ) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function validationError(
  message: string,
  details?: Array<{ field: string; issue: string }>,
): ApiError {
  return new ApiError('VALIDATION_ERROR', 400, message, details);
}

export function unauthorized(message = 'Authentication required'): ApiError {
  return new ApiError('UNAUTHORIZED', 401, message);
}

export function forbidden(message = 'You do not have permission to do that'): ApiError {
  return new ApiError('FORBIDDEN', 403, message);
}

export function notFound(message = 'Not found'): ApiError {
  return new ApiError('NOT_FOUND', 404, message);
}

export function conflict(message: string): ApiError {
  return new ApiError('CONFLICT', 409, message);
}

export function rateLimited(message = 'Too many requests'): ApiError {
  return new ApiError('RATE_LIMITED', 429, message);
}

export function internalError(message = 'Something went wrong'): ApiError {
  return new ApiError('INTERNAL_ERROR', 500, message);
}
