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
