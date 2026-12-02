import { z } from 'zod';
import { prisma } from '@/lib/db';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { verifyPasswordConstantTime } from '@/lib/security/password';
import {
  checkLoginRateLimits,
  clearLoginRateLimits,
  recordLoginFailure,
} from '@/lib/security/rate-limit';
import { writeAuditLog } from '@/lib/security/audit';
import { createAuthenticatedSession, createPendingMfaSession } from '@/lib/auth/session';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const loginSchema = z.object({
  username: z.string().trim().min(1, 'Username is required').max(64),
  password: z.string().min(1, 'Password is required').max(128),
});

export async function POST(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.parse(body);

    const normalizedUsername = parsed.username.toLowerCase();
    const ipAddress = getClientIp(request.headers);
    const userAgent = getClientUserAgent(request.headers);

    // 1. Brute-force protection (per IP + per username)
    const limitDecision = await checkLoginRateLimits(ipAddress, normalizedUsername);
    if (!limitDecision.allowed) {
      await writeAuditLog({
        action: 'LOGIN_RATE_LIMITED',
        ipAddress,
        userAgent,
        metadata: {
          username: normalizedUsername,
          retryAfterSec: limitDecision.retryAfterSec,
        },
      });
      return jsonError(
        429,
        'RATE_LIMITED',
        `Too many failed login attempts. Try again in ${Math.ceil(limitDecision.retryAfterSec / 60)} minute(s).`,
        { 'Retry-After': String(limitDecision.retryAfterSec) },
        { retryAfterSec: limitDecision.retryAfterSec }
      );
    }

    // 2. Lookup user and verify password in constant time
    const user = await prisma.user.findUnique({
      where: { username: normalizedUsername },
      select: {
        id: true,
        username: true,
        passwordHash: true,
        role: true,
        totpEnabled: true,
        totpSecret: true,
      },
    });

    const isPasswordValid = await verifyPasswordConstantTime(
      user?.passwordHash,
      parsed.password
    );

    if (!user || !isPasswordValid) {
      await recordLoginFailure(ipAddress, normalizedUsername);
      await writeAuditLog({
        userId: user?.id ?? null,
        action: 'LOGIN_FAILED',
        ipAddress,
        userAgent,
        metadata: { username: normalizedUsername },
      });
      return jsonError(401, 'INVALID_CREDENTIALS', 'Invalid username or password');
    }

    // 3. Credentials valid -> reset login failure counters
    await clearLoginRateLimits(ipAddress, normalizedUsername);

    // 4. Enforce 2FA challenge if TOTP is enabled
    if (user.totpEnabled && user.totpSecret) {
      await createPendingMfaSession({
        userId: user.id,
        ipAddress,
        userAgent,
      });
      await writeAuditLog({
        userId: user.id,
        action: 'LOGIN_MFA_REQUIRED',
        ipAddress,
        userAgent,
      });
      return jsonOk({
        status: 'MFA_REQUIRED',
        message: 'Enter the 6-digit code from your authenticator app',
      });
    }

    // 5. Issue full HttpOnly session cookie
    await createAuthenticatedSession({
      userId: user.id,
      ipAddress,
      userAgent,
    });

    await writeAuditLog({
      userId: user.id,
      action: 'LOGIN_SUCCESS',
      ipAddress,
      userAgent,
    });

    return jsonOk({
      status: 'AUTHENTICATED',
      user: {
        id: user.id,
        username: user.username,
        role: user.role,
        totpEnabled: user.totpEnabled,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
