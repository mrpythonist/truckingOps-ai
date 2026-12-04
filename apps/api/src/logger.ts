import pino from 'pino';
import { config } from './config';

export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'truckingops-api' },
  formatters: {
    level(label) {
      return { level: label };
    },
  },
});

/** Child logger carrying the request and tenant context. */
export function requestLogger(requestId: string, organizationId?: string, userId?: string) {
  return logger.child({ request_id: requestId, organization_id: organizationId, user_id: userId });
}
