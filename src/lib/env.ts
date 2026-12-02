import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  APP_ORIGIN: z.string().url('APP_ORIGIN must be a valid URL').default('http://localhost:3000'),
  APP_ENCRYPTION_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'APP_ENCRYPTION_KEY must be exactly 64 hex characters (32 bytes)'),
  TOTP_ISSUER: z.string().min(1).max(64).default('Private Media Cloud'),
  SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  COOKIE_SECURE: z
    .string()
    .optional()
    .transform((v) => {
      if (v === 'true') return true;
      if (v === 'false') return false;
      return process.env.NODE_ENV === 'production';
    }),
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  STORAGE_ROOT: z.string().min(1).default('./storage-dev'),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  cachedEnv = parsed.data;
  return cachedEnv;
}

/**
 * Safe helper for reading boolean cookie security without requiring full DB env during static checks.
 */
export function isCookieSecure(): boolean {
  if (process.env.COOKIE_SECURE === 'true') return true;
  if (process.env.COOKIE_SECURE === 'false') return false;
  return process.env.NODE_ENV === 'production';
}

export function isProxyTrusted(): boolean {
  return process.env.TRUST_PROXY === 'true';
}

export function getConfiguredOrigin(): string {
  return (process.env.APP_ORIGIN || 'http://localhost:3000').replace(/\/+$/, '');
}

/**
 * Reset cached env (intended for unit tests only).
 */
export function resetEnvCache(): void {
  cachedEnv = null;
}
