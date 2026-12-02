/**
 * Lightweight, memory-bounded per-IP fixed-window API flood limiter for Edge Middleware.
 * Complements Cloudflare WAF and PostgreSQL-backed auth lockout by dropping high-rate
 * floods before they invoke route handlers, disk I/O, or PostgreSQL queries.
 */

export type ApiRateBucket = 'health' | 'auth' | 'upload' | 'media' | 'default';

export interface ApiBucketPolicy {
  maxRequests: number;
  windowMs: number;
}

export interface ApiRateDecision {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSec: number;
}

interface CounterEntry {
  count: number;
  resetAt: number;
}

const MAX_TRACKED_ENTRIES = 10_000;

export const API_BUCKET_POLICIES: Record<ApiRateBucket, ApiBucketPolicy> = {
  health: { maxRequests: 30, windowMs: 60_000 },
  auth: { maxRequests: 30, windowMs: 60_000 },
  upload: { maxRequests: 120, windowMs: 60_000 },
  media: { maxRequests: 600, windowMs: 60_000 },
  default: { maxRequests: 180, windowMs: 60_000 },
};

const buckets = new Map<string, CounterEntry>();

export function classifyApiBucket(pathname: string): ApiRateBucket {
  if (pathname === '/api/health') return 'health';
  if (pathname.startsWith('/api/auth/login')) return 'auth';
  if (pathname.startsWith('/api/upload/')) return 'upload';
  if (pathname === '/api/media' || pathname.startsWith('/api/media/')) return 'media';
  return 'default';
}

function pruneExpiredEntries(nowMs: number): void {
  for (const [key, entry] of buckets) {
    if (entry.resetAt <= nowMs) {
      buckets.delete(key);
    }
  }
  // Hard cap memory even under distributed IP floods by evicting oldest entries
  if (buckets.size >= MAX_TRACKED_ENTRIES) {
    const excess = buckets.size - Math.floor(MAX_TRACKED_ENTRIES * 0.8);
    let removed = 0;
    for (const key of buckets.keys()) {
      buckets.delete(key);
      removed += 1;
      if (removed >= excess) break;
    }
  }
}

export function checkAndConsumeApiRateLimit(
  ipAddress: string,
  bucket: ApiRateBucket,
  nowMs = Date.now()
): ApiRateDecision {
  const policy = API_BUCKET_POLICIES[bucket];
  const key = `${bucket}:${ipAddress}`;

  const existing = buckets.get(key);
  if (!existing || existing.resetAt <= nowMs) {
    if (buckets.size >= MAX_TRACKED_ENTRIES) {
      pruneExpiredEntries(nowMs);
    }
    buckets.set(key, {
      count: 1,
      resetAt: nowMs + policy.windowMs,
    });
    return {
      allowed: true,
      limit: policy.maxRequests,
      remaining: Math.max(0, policy.maxRequests - 1),
      retryAfterSec: 0,
    };
  }

  existing.count += 1;
  if (existing.count > policy.maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - nowMs) / 1000));
    return {
      allowed: false,
      limit: policy.maxRequests,
      remaining: 0,
      retryAfterSec,
    };
  }

  return {
    allowed: true,
    limit: policy.maxRequests,
    remaining: Math.max(0, policy.maxRequests - existing.count),
    retryAfterSec: 0,
  };
}

export function resetApiRateLimitStore(): void {
  buckets.clear();
}
