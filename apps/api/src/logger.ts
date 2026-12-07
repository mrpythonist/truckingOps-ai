import pino from 'pino';
import { config } from './config';

/**
 * Pino redaction list (v0.9.6). Logs must never contain passwords,
 * tokens, or provider secrets, even when an error object or a request
 * dump carries them. Pino replaces a redacted value with `[Redacted]`
 * at every depth the paths cover. Keep this list in sync with the
 * fields the API handles: credentials, session tokens, OAuth tokens,
 * and provider client secrets.
 */
export const REDACTED_PATHS = [
  'password',
  'password_hash',
  'totp_secret',
  'token',
  'access_token',
  'refresh_token',
  'verification_token',
  'reset_token',
  'authorization',
  'client_secret',
  'secret',
  'api_key',
  'apiKey',
  '*.password',
  '*.password_hash',
  '*.totp_secret',
  '*.token',
  '*.access_token',
  '*.refresh_token',
  '*.authorization',
  '*.client_secret',
  '*.secret',
  '*.api_key',
  'req.headers.authorization',
  'err.config.headers.authorization',
];

export const logger = pino({
  level: config.LOG_LEVEL,
  base: { service: 'truckingops-api' },
  redact: { paths: REDACTED_PATHS, censor: '[Redacted]' },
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
