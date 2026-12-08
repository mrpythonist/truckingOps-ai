import { z } from 'zod';

/** Parse an env boolean properly: z.coerce.boolean() turns 'false' into true. */
const envBoolean = (fallback: boolean): z.ZodType<boolean> =>
  z.preprocess((value) => {
    if (value === undefined) return fallback;
    if (typeof value === 'string') {
      const lower = value.toLowerCase();
      if (lower === 'true' || lower === '1') return true;
      if (lower === 'false' || lower === '0') return false;
    }
    return value;
  }, z.boolean()) as z.ZodType<boolean>;

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  DATABASE_URL: z.string().min(1),
  DATABASE_TEST_URL: z.string().optional(),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16),
  JWT_ACCESS_TTL_MINUTES: z.coerce.number().int().positive().default(15),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(7),
  ENCRYPTION_KEY: z.string().min(16),
  EMAIL_MODE: z.enum(['log', 'smtp']).default('log'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  SENTRY_DSN: z.string().optional(),
  QUEUE_ENABLED: envBoolean(true),
  AGENTS_BASE_URL: z.string().optional(),
  // Document storage (v0.5.0): 'local' writes to STORAGE_LOCAL_DIR on
  // this host; 's3' talks to any S3-compatible endpoint (MinIO, AWS).
  STORAGE_BACKEND: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY: z.string().optional(),
  S3_SECRET_KEY: z.string().optional(),
  S3_REGION: z.string().default('us-east-1'),
  // Malware scanning (v0.5.0): 'none' (default — no scanner configured,
  // documents stay quarantined), 'clamav' (clamscan binary), 'stub'
  // (test-only: EICAR test string only, never use in production).
  MALWARE_SCANNER: z.enum(['none', 'clamav', 'stub']).default('none'),
  // QuickBooks Online (v0.6.4). All optional: with no client id the
  // authorize endpoint refuses honestly (503) and no live QuickBooks
  // account is connected. Base/token URLs are overridable so tests can
  // point the adapter at a local stub server. The API base defaults to
  // the Intuit sandbox; production needs QBO_API_BASE_URL set to the
  // production endpoint and a production app review (unverified —
  // confirm on the Intuit developer portal before promising a launch
  // date).
  QBO_CLIENT_ID: z.string().optional(),
  QBO_CLIENT_SECRET: z.string().optional(),
  QBO_REDIRECT_URI: z.string().default('http://localhost:3001/v1/accounting/quickbooks/callback'),
  QBO_AUTH_URL: z.string().default('https://appcenter.intuit.com/connect/oauth2'),
  QBO_TOKEN_URL: z.string().default('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer'),
  QBO_API_BASE_URL: z.string().default('https://sandbox-quickbooks.api.intuit.com'),
  // Tracking providers (v0.7.0). All optional: with no credentials
  // stored the connect/sync paths refuse honestly and no live Samsara
  // or Motive account is connected. Base URLs are overridable so tests
  // can point the adapters at a local stub server. Samsara uses an API
  // token (Bearer); Motive uses a company API key (X-API-Key) or OAuth
  // 2.0 (client id/secret, auth code TTL 10 minutes).
  SAMSARA_API_BASE_URL: z.string().default('https://api.samsara.com'),
  MOTIVE_API_BASE_URL: z.string().default('https://api.gomotive.com'),
  MOTIVE_CLIENT_ID: z.string().optional(),
  MOTIVE_CLIENT_SECRET: z.string().optional(),
  MOTIVE_AUTH_URL: z.string().default('https://api.gomotive.com/oauth/authorize'),
  MOTIVE_TOKEN_URL: z.string().default('https://api.gomotive.com/oauth/token'),
  MOTIVE_REDIRECT_URI: z.string().default('http://localhost:3001/v1/tracking/motive/callback'),
  // Billing provider (v0.9.2). Only 'mock' exists: the adapter never
  // calls a live provider, and real Stripe keys are Aqib-only. Any
  // other value fails startup here, loudly, instead of charging a
  // real card through a half-wired provider.
  STRIPE_MODE: z.enum(['mock']).default('mock'),
});

export type Config = z.infer<typeof configSchema>;

function loadConfig(): Config {
  const parsed = configSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  return parsed.data;
}

export const config: Config = loadConfig();

export function databaseUrl(): string {
  if (config.NODE_ENV === 'test' && config.DATABASE_TEST_URL) return config.DATABASE_TEST_URL;
  return config.DATABASE_URL;
}
