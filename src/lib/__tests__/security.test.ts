import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateOpaqueToken,
  hashToken,
  isValidOpaqueTokenFormat,
  timingSafeStringEqual,
} from '@/lib/security/crypto';
import {
  API_BUCKET_POLICIES,
  checkAndConsumeApiRateLimit,
  classifyApiBucket,
  resetApiRateLimitStore,
} from '@/lib/security/api-rate-limit';
import {
  hashPassword,
  validatePasswordStrength,
  verifyPassword,
  verifyPasswordConstantTime,
} from '@/lib/security/password';
import {
  generateTotpSetup,
  generateTotpTokenForTest,
  verifyTotpCode,
} from '@/lib/security/totp';
import { validateCsrfRequest } from '@/lib/security/csrf';
import {
  checkLoginRateLimits,
  clearLoginRateLimits,
  recordLoginFailure,
  type RateLimitRecord,
  type RateLimitStore,
} from '@/lib/security/rate-limit';
import {
  AuthError,
  canAccessVisibilityScope,
  canWriteForRole,
  getVisibilityScopeWhere,
  getVisibleScopesForRole,
  requireWriteAccess,
  type AuthContext,
} from '@/lib/auth/guards';

const TEST_KEY = 'a'.repeat(64);

function createMemoryRateLimitStore(): RateLimitStore {
  const map = new Map<string, RateLimitRecord>();
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async upsert(record) {
      map.set(record.key, record);
    },
    async delete(key) {
      map.delete(key);
    },
  };
}

describe('Crypto & Token primitives', () => {
  it('generates high-entropy opaque tokens and deterministic SHA-256 hashes', () => {
    const t1 = generateOpaqueToken(32);
    const t2 = generateOpaqueToken(32);
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(43);

    const h1 = hashToken(t1);
    expect(h1).toHaveLength(64);
    expect(hashToken(t1)).toBe(h1);
    expect(hashToken(t2)).not.toBe(h1);
  });

  it('rejects insufficient token entropy', () => {
    expect(() => generateOpaqueToken(16)).toThrow();
  });

  it('validates opaque token format before querying database', () => {
    const real = generateOpaqueToken(32);
    expect(isValidOpaqueTokenFormat(real)).toBe(true);
    expect(isValidOpaqueTokenFormat('short-fake-cookie')).toBe(false);
    expect(isValidOpaqueTokenFormat('invalid chars !@#$%^&*()_+'.repeat(3))).toBe(false);
    expect(isValidOpaqueTokenFormat(null)).toBe(false);
  });

  it('encrypts and decrypts secrets with AES-256-GCM and detects tampering', () => {
    const secret = 'JBSWY3DPEHPK3PXP';
    const encrypted = encryptSecret(secret, TEST_KEY);
    expect(encrypted).not.toContain(secret);
    expect(decryptSecret(encrypted, TEST_KEY)).toBe(secret);

    // Tamper ciphertext byte
    const parts = encrypted.split(':');
    const tampered = `${parts[0]}:${parts[1]}:${parts[2]}:ff${parts[3]!.slice(2)}`;
    expect(() => decryptSecret(tampered, TEST_KEY)).toThrow();
  });

  it('compares strings in constant time', () => {
    expect(timingSafeStringEqual('secret-abc', 'secret-abc')).toBe(true);
    expect(timingSafeStringEqual('secret-abc', 'secret-abd')).toBe(false);
    expect(timingSafeStringEqual('short', 'much-longer-string')).toBe(false);
  });
});

describe('Argon2id password hashing', () => {
  it('hashes and verifies passwords using argon2id', async () => {
    const hash = await hashPassword('CorrectHorseBattery99');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await verifyPassword(hash, 'CorrectHorseBattery99')).toBe(true);
    expect(await verifyPassword(hash, 'WrongPassword123')).toBe(false);
  });

  it('returns false safely on constant-time check with missing user hash', async () => {
    expect(await verifyPasswordConstantTime(null, 'SomePassword123')).toBe(false);
  });

  it('enforces minimum password strength policy', () => {
    expect(validatePasswordStrength('short1').valid).toBe(false);
    expect(validatePasswordStrength('onlyletterslongenough').valid).toBe(false);
    expect(validatePasswordStrength('12345678901234').valid).toBe(false);
    expect(validatePasswordStrength('VaultPass2026Strong').valid).toBe(true);
  });
});

describe('TOTP 2FA with replay protection', () => {
  it('generates local QR data URL and validates codes while blocking replay', async () => {
    const setup = await generateTotpSetup('alice', 'Private Media Cloud');
    expect(setup.qrCodeDataUrl.startsWith('data:image/png;base64,')).toBe(true);
    expect(setup.otpauthUri).toContain('otpauth://totp/');

    const nowMs = 1_700_000_000_000;
    const validCode = generateTotpTokenForTest('alice', setup.secretBase32, nowMs, 'Private Media Cloud');

    const first = verifyTotpCode('alice', setup.secretBase32, validCode, null, nowMs, 'Private Media Cloud');
    expect(first.valid).toBe(true);
    expect(typeof first.step).toBe('number');

    // Replaying exact same code in same step must fail
    const replay = verifyTotpCode(
      'alice',
      setup.secretBase32,
      validCode,
      first.step,
      nowMs,
      'Private Media Cloud'
    );
    expect(replay.valid).toBe(false);

    // Next 30s period code succeeds
    const nextMs = nowMs + 30_000;
    const nextCode = generateTotpTokenForTest('alice', setup.secretBase32, nextMs, 'Private Media Cloud');
    const second = verifyTotpCode(
      'alice',
      setup.secretBase32,
      nextCode,
      first.step,
      nextMs,
      'Private Media Cloud'
    );
    expect(second.valid).toBe(true);
  });
});

describe('CSRF Origin/Host validation', () => {
  it('allows safe GET requests without Origin', () => {
    const req = new Request('http://localhost:3000/api/auth/me', { method: 'GET' });
    expect(validateCsrfRequest(req).ok).toBe(true);
  });

  it('allows same-origin POST requests', () => {
    const req = new Request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'http://localhost:3000',
        'sec-fetch-site': 'same-origin',
      },
    });
    expect(validateCsrfRequest(req).ok).toBe(true);
  });

  it('rejects cross-origin POST requests', () => {
    const req = new Request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: {
        host: 'localhost:3000',
        origin: 'https://evil.example.com',
      },
    });
    expect(validateCsrfRequest(req).ok).toBe(false);
  });

  it('rejects mutating requests missing both Origin and Referer', () => {
    const req = new Request('http://localhost:3000/api/auth/logout', {
      method: 'POST',
      headers: { host: 'localhost:3000' },
    });
    expect(validateCsrfRequest(req).ok).toBe(false);
  });

  it('pins CSRF strictly to APP_ORIGIN in production even if X-Forwarded-Host is spoofed', () => {
    const prevEnv = process.env.NODE_ENV;
    const prevOrigin = process.env.APP_ORIGIN;
    const prevProxy = process.env.TRUST_PROXY;
    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      process.env.APP_ORIGIN = 'https://cloud.example.com';
      process.env.TRUST_PROXY = 'true';

      const spoofedReq = new Request('https://cloud.example.com/api/auth/logout', {
        method: 'POST',
        headers: {
          host: 'cloud.example.com',
          'x-forwarded-host': 'evil.example.net',
          'x-forwarded-proto': 'https',
          origin: 'https://evil.example.net',
        },
      });
      expect(validateCsrfRequest(spoofedReq).ok).toBe(false);

      const legitimateReq = new Request('https://cloud.example.com/api/auth/logout', {
        method: 'POST',
        headers: {
          host: 'cloud.example.com',
          'x-forwarded-proto': 'https',
          origin: 'https://cloud.example.com',
        },
      });
      expect(validateCsrfRequest(legitimateReq).ok).toBe(true);
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      process.env.APP_ORIGIN = prevOrigin;
      process.env.TRUST_PROXY = prevProxy;
    }
  });
});

describe('Brute-force rate limiting', () => {
  it('locks out after 5 failed login attempts for a username and resets on success', async () => {
    const store = createMemoryRateLimitStore();
    const baseTime = new Date('2026-12-01T00:00:00Z');

    for (let i = 0; i < 4; i += 1) {
      const check = await checkLoginRateLimits('10.0.0.5', 'alice', store, baseTime);
      expect(check.allowed).toBe(true);
      await recordLoginFailure('10.0.0.5', 'alice', store, baseTime);
    }

    // 5th failure triggers lockout
    await recordLoginFailure('10.0.0.5', 'alice', store, baseTime);
    const blocked = await checkLoginRateLimits('10.0.0.5', 'alice', store, baseTime);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);

    // After 16 minutes, lockout expires
    const afterLockout = new Date(baseTime.getTime() + 16 * 60 * 1000);
    const allowedAgain = await checkLoginRateLimits('10.0.0.5', 'alice', store, afterLockout);
    expect(allowedAgain.allowed).toBe(true);

    // Clearing limits resets username bucket ONLY — never clears IP counter (prevents DEMO-account IP reset bypass)
    await recordLoginFailure('10.0.0.5', 'alice', store, afterLockout);
    await clearLoginRateLimits('10.0.0.5', 'alice', store);
    const resetCheck = await checkLoginRateLimits('10.0.0.5', 'alice', store, afterLockout);
    expect(resetCheck.remaining).toBe(5);
  });

  it('prevents a successful DEMO login from resetting the per-IP brute-force counter', async () => {
    const store = createMemoryRateLimitStore();
    const t = new Date('2026-12-01T01:00:00Z');

    // Attacker sprays 9 failed attempts across different usernames from the same IP
    for (let i = 0; i < 9; i += 1) {
      await recordLoginFailure('203.0.113.9', `target_${i}`, store, t);
    }

    // Attacker logs in with the public DEMO account from the same IP
    await clearLoginRateLimits('203.0.113.9', 'demo', store);

    // 10th failed attempt on another username must STILL trigger IP lockout!
    await recordLoginFailure('203.0.113.9', 'admin', store, t);
    const blocked = await checkLoginRateLimits('203.0.113.9', 'another_user', store, t);
    expect(blocked.allowed).toBe(false);
  });

  it('enforces bounded Edge API flood rate limits per bucket and resets after window', () => {
    resetApiRateLimitStore();
    expect(classifyApiBucket('/api/health')).toBe('health');
    expect(classifyApiBucket('/api/auth/login')).toBe('auth');
    expect(classifyApiBucket('/api/upload/chunk')).toBe('upload');
    expect(classifyApiBucket('/api/media/123/thumb')).toBe('media');
    expect(classifyApiBucket('/api/albums')).toBe('default');

    const startMs = 1_700_000_000_000;
    const limit = API_BUCKET_POLICIES.health.maxRequests;

    for (let i = 0; i < limit; i += 1) {
      expect(checkAndConsumeApiRateLimit('198.51.100.7', 'health', startMs).allowed).toBe(true);
    }

    const throttled = checkAndConsumeApiRateLimit('198.51.100.7', 'health', startMs);
    expect(throttled.allowed).toBe(false);
    expect(throttled.retryAfterSec).toBeGreaterThan(0);

    // Different IP is unaffected
    expect(checkAndConsumeApiRateLimit('198.51.100.8', 'health', startMs).allowed).toBe(true);

    // Original IP recovers after window expires
    const afterWindow = startMs + API_BUCKET_POLICIES.health.windowMs + 1;
    expect(checkAndConsumeApiRateLimit('198.51.100.7', 'health', afterWindow).allowed).toBe(true);
  });
});

describe('RBAC & DEMO Read-Only enforcement', () => {
  it('restricts DEMO role strictly to DEMO scope and blocks all writes', () => {
    expect(getVisibleScopesForRole('DEMO')).toEqual(['DEMO']);
    expect(canWriteForRole('DEMO')).toBe(false);
    expect(canAccessVisibilityScope('DEMO', 'DEMO')).toBe(true);
    expect(canAccessVisibilityScope('DEMO', 'PRIVATE')).toBe(false);
    expect(getVisibilityScopeWhere('DEMO')).toEqual({ visibilityScope: 'DEMO' });

    const demoCtx = {
      user: {
        id: 'u-demo',
        username: 'portfolio',
        role: 'DEMO',
        totpEnabled: false,
        createdAt: new Date(),
      },
      session: {
        id: 's-1',
        userId: 'u-demo',
        expiresAt: new Date(Date.now() + 60_000),
        ipAddress: '127.0.0.1',
        userAgent: 'test',
        createdAt: new Date(),
        lastActiveAt: new Date(),
      },
      allowedScopes: ['DEMO'],
      isReadOnly: true,
    } satisfies AuthContext;

    expect(() => requireWriteAccess(demoCtx)).toThrow(AuthError);
  });

  it('allows ADMIN and MEMBER shared read/write access across PRIVATE and DEMO scopes', () => {
    for (const role of ['ADMIN', 'MEMBER'] as const) {
      expect(getVisibleScopesForRole(role)).toEqual(['PRIVATE', 'DEMO']);
      expect(canWriteForRole(role)).toBe(true);
      expect(canAccessVisibilityScope(role, 'PRIVATE')).toBe(true);
      expect(canAccessVisibilityScope(role, 'DEMO')).toBe(true);
    }
  });
});
