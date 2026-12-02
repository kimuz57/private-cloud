import { prisma } from '@/lib/db';

export interface RateLimitPolicy {
  maxAttempts: number;
  windowMs: number;
  lockoutMs: number;
}

export interface RateLimitRecord {
  key: string;
  count: number;
  windowStart: Date;
  lockedUntil: Date | null;
}

export interface RateLimitStore {
  get(key: string): Promise<RateLimitRecord | null>;
  upsert(record: RateLimitRecord): Promise<void>;
  delete(key: string): Promise<void>;
  /**
   * Optional atomic increment operation to eliminate TOCTOU race conditions under parallel bursts.
   */
  atomicRecordFailure?(
    key: string,
    policy: RateLimitPolicy,
    now: Date
  ): Promise<RateLimitRecord>;
}

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
  lockedUntil: Date | null;
}

export const LOGIN_IP_POLICY: RateLimitPolicy = {
  maxAttempts: 10,
  windowMs: 15 * 60 * 1000, // 15 minutes
  lockoutMs: 15 * 60 * 1000, // 15 minutes temporary lockout
};

export const LOGIN_USERNAME_POLICY: RateLimitPolicy = {
  maxAttempts: 5,
  windowMs: 15 * 60 * 1000, // 15 minutes
  lockoutMs: 15 * 60 * 1000, // 15 minutes temporary lockout
};

export const TOTP_VERIFY_POLICY: RateLimitPolicy = {
  maxAttempts: 5,
  windowMs: 5 * 60 * 1000, // 5 minutes
  lockoutMs: 10 * 60 * 1000, // 10 minutes temporary lockout
};

export const prismaRateLimitStore: RateLimitStore = {
  async get(key: string): Promise<RateLimitRecord | null> {
    const row = await prisma.rateLimit.findUnique({ where: { key } });
    if (!row) return null;
    return {
      key: row.key,
      count: row.count,
      windowStart: row.windowStart,
      lockedUntil: row.lockedUntil,
    };
  },
  async upsert(record: RateLimitRecord): Promise<void> {
    await prisma.rateLimit.upsert({
      where: { key: record.key },
      create: {
        key: record.key,
        count: record.count,
        windowStart: record.windowStart,
        lockedUntil: record.lockedUntil,
      },
      update: {
        count: record.count,
        windowStart: record.windowStart,
        lockedUntil: record.lockedUntil,
      },
    });
  },
  async delete(key: string): Promise<void> {
    await prisma.rateLimit.deleteMany({ where: { key } });
  },
  async atomicRecordFailure(
    key: string,
    policy: RateLimitPolicy,
    now: Date
  ): Promise<RateLimitRecord> {
    const windowCutoff = new Date(now.getTime() - policy.windowMs);
    const lockUntilIfTriggered = new Date(now.getTime() + policy.lockoutMs);

    const rows = await prisma.$queryRaw<
      Array<{
        key: string;
        count: number;
        windowStart: Date;
        lockedUntil: Date | null;
      }>
    >`
      INSERT INTO rate_limits (key, count, window_start, locked_until, updated_at)
      VALUES (
        ${key},
        1,
        ${now},
        CASE WHEN 1 >= ${policy.maxAttempts} THEN ${lockUntilIfTriggered}::timestamp ELSE NULL END,
        ${now}
      )
      ON CONFLICT (key) DO UPDATE SET
        count = CASE
          WHEN rate_limits.window_start <= ${windowCutoff}
            OR (rate_limits.locked_until IS NOT NULL AND rate_limits.locked_until <= ${now})
          THEN 1
          ELSE rate_limits.count + 1
        END,
        window_start = CASE
          WHEN rate_limits.window_start <= ${windowCutoff}
            OR (rate_limits.locked_until IS NOT NULL AND rate_limits.locked_until <= ${now})
          THEN ${now}
          ELSE rate_limits.window_start
        END,
        locked_until = CASE
          WHEN (
            CASE
              WHEN rate_limits.window_start <= ${windowCutoff}
                OR (rate_limits.locked_until IS NOT NULL AND rate_limits.locked_until <= ${now})
              THEN 1
              ELSE rate_limits.count + 1
            END
          ) >= ${policy.maxAttempts}
          THEN ${lockUntilIfTriggered}::timestamp
          ELSE NULL
        END,
        updated_at = ${now}
      RETURNING key, count, window_start AS "windowStart", locked_until AS "lockedUntil"
    `;

    const row = rows[0]!;
    return {
      key: row.key,
      count: row.count,
      windowStart: row.windowStart,
      lockedUntil: row.lockedUntil,
    };
  },
};

export async function checkRateLimit(
  key: string,
  policy: RateLimitPolicy,
  store: RateLimitStore = prismaRateLimitStore,
  now = new Date()
): Promise<RateLimitDecision> {
  const existing = await store.get(key);
  if (!existing) {
    return {
      allowed: true,
      remaining: policy.maxAttempts,
      retryAfterSec: 0,
      lockedUntil: null,
    };
  }

  // Active lockout check
  if (existing.lockedUntil && existing.lockedUntil.getTime() > now.getTime()) {
    const retryAfterSec = Math.max(
      1,
      Math.ceil((existing.lockedUntil.getTime() - now.getTime()) / 1000)
    );
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
      lockedUntil: existing.lockedUntil,
    };
  }

  // Expired window -> fresh budget
  if (now.getTime() - existing.windowStart.getTime() >= policy.windowMs) {
    return {
      allowed: true,
      remaining: policy.maxAttempts,
      retryAfterSec: 0,
      lockedUntil: null,
    };
  }

  const remaining = Math.max(0, policy.maxAttempts - existing.count);
  if (remaining <= 0) {
    const windowEnd = existing.windowStart.getTime() + policy.windowMs;
    const retryAfterSec = Math.max(1, Math.ceil((windowEnd - now.getTime()) / 1000));
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
      lockedUntil: new Date(windowEnd),
    };
  }

  return {
    allowed: true,
    remaining,
    retryAfterSec: 0,
    lockedUntil: null,
  };
}

export async function recordRateLimitFailure(
  key: string,
  policy: RateLimitPolicy,
  store: RateLimitStore = prismaRateLimitStore,
  now = new Date()
): Promise<RateLimitDecision> {
  if (store.atomicRecordFailure) {
    const updated = await store.atomicRecordFailure(key, policy, now);
    if (updated.lockedUntil && updated.lockedUntil.getTime() > now.getTime()) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSec: Math.max(
          1,
          Math.ceil((updated.lockedUntil.getTime() - now.getTime()) / 1000)
        ),
        lockedUntil: updated.lockedUntil,
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, policy.maxAttempts - updated.count),
      retryAfterSec: 0,
      lockedUntil: null,
    };
  }

  const existing = await store.get(key);
  const windowExpired =
    !existing ||
    now.getTime() - existing.windowStart.getTime() >= policy.windowMs ||
    (existing.lockedUntil !== null && existing.lockedUntil.getTime() <= now.getTime());

  const nextCount = windowExpired ? 1 : existing.count + 1;
  const nextWindowStart = windowExpired ? now : existing.windowStart;
  const shouldLock = nextCount >= policy.maxAttempts;
  const nextLockedUntil = shouldLock ? new Date(now.getTime() + policy.lockoutMs) : null;

  await store.upsert({
    key,
    count: nextCount,
    windowStart: nextWindowStart,
    lockedUntil: nextLockedUntil,
  });

  if (shouldLock && nextLockedUntil) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec: Math.ceil(policy.lockoutMs / 1000),
      lockedUntil: nextLockedUntil,
    };
  }

  return {
    allowed: true,
    remaining: Math.max(0, policy.maxAttempts - nextCount),
    retryAfterSec: 0,
    lockedUntil: null,
  };
}

export async function clearRateLimit(
  key: string,
  store: RateLimitStore = prismaRateLimitStore
): Promise<void> {
  await store.delete(key);
}

/**
 * Combined login guard: checks both per-IP and per-username buckets.
 */
export async function checkLoginRateLimits(
  ipAddress: string,
  username: string,
  store: RateLimitStore = prismaRateLimitStore,
  now = new Date()
): Promise<RateLimitDecision> {
  const normalizedUser = username.trim().toLowerCase();
  const [ipCheck, userCheck] = await Promise.all([
    checkRateLimit(`login:ip:${ipAddress}`, LOGIN_IP_POLICY, store, now),
    checkRateLimit(`login:user:${normalizedUser}`, LOGIN_USERNAME_POLICY, store, now),
  ]);

  if (!ipCheck.allowed || !userCheck.allowed) {
    const retryAfterSec = Math.max(ipCheck.retryAfterSec, userCheck.retryAfterSec);
    const lockedUntil =
      ipCheck.lockedUntil && userCheck.lockedUntil
        ? new Date(Math.max(ipCheck.lockedUntil.getTime(), userCheck.lockedUntil.getTime()))
        : (ipCheck.lockedUntil ?? userCheck.lockedUntil);
    return {
      allowed: false,
      remaining: 0,
      retryAfterSec,
      lockedUntil,
    };
  }

  return {
    allowed: true,
    remaining: Math.min(ipCheck.remaining, userCheck.remaining),
    retryAfterSec: 0,
    lockedUntil: null,
  };
}

export async function recordLoginFailure(
  ipAddress: string,
  username: string,
  store: RateLimitStore = prismaRateLimitStore,
  now = new Date()
): Promise<void> {
  const normalizedUser = username.trim().toLowerCase();
  await Promise.all([
    recordRateLimitFailure(`login:ip:${ipAddress}`, LOGIN_IP_POLICY, store, now),
    recordRateLimitFailure(`login:user:${normalizedUser}`, LOGIN_USERNAME_POLICY, store, now),
  ]);
}

/**
 * Clears ONLY the per-username failure bucket upon successful login.
 * Intentionally NEVER clears `login:ip:<ip>` so a known low-privilege/DEMO account
 * cannot be used to reset per-IP brute-force counters while spraying other accounts.
 */
export async function clearLoginRateLimits(
  _ipAddress: string,
  username: string,
  store: RateLimitStore = prismaRateLimitStore
): Promise<void> {
  const normalizedUser = username.trim().toLowerCase();
  await clearRateLimit(`login:user:${normalizedUser}`, store);
}
