import { z } from 'zod';
import { prisma } from '@/lib/db';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { decryptSecret } from '@/lib/security/crypto';
import { verifyTotpCode } from '@/lib/security/totp';
import {
  TOTP_VERIFY_POLICY,
  checkRateLimit,
  clearRateLimit,
  recordRateLimitFailure,
} from '@/lib/security/rate-limit';
import { writeAuditLog } from '@/lib/security/audit';
import { clearMfaCookie } from '@/lib/auth/cookies';
import { createAuthenticatedSession, getPendingMfaSession } from '@/lib/auth/session';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const verify2faSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Verification code must be 6 digits'),
});

export async function POST(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const body = await request.json().catch(() => null);
    const parsed = verify2faSchema.parse(body);

    const pending = await getPendingMfaSession();
    if (!pending || !pending.user.totpEnabled || !pending.user.totpSecret) {
      await clearMfaCookie();
      return jsonError(
        401,
        'MFA_SESSION_EXPIRED',
        'Your verification session has expired. Please sign in again.'
      );
    }

    const ipAddress = getClientIp(request.headers);
    const userAgent = getClientUserAgent(request.headers);
    const rateKey = `totp:user:${pending.user.id}`;

    const limitDecision = await checkRateLimit(rateKey, TOTP_VERIFY_POLICY);
    if (!limitDecision.allowed) {
      await prisma.session.deleteMany({ where: { id: pending.sessionId } });
      await clearMfaCookie();
      await writeAuditLog({
        userId: pending.user.id,
        action: 'TOTP_RATE_LIMITED',
        ipAddress,
        userAgent,
        metadata: { retryAfterSec: limitDecision.retryAfterSec },
      });
      return jsonError(
        429,
        'RATE_LIMITED',
        'Too many invalid verification codes. Please wait and sign in again.',
        { 'Retry-After': String(limitDecision.retryAfterSec) },
        { retryAfterSec: limitDecision.retryAfterSec }
      );
    }

    const secretBase32 = decryptSecret(pending.user.totpSecret);
    const verification = verifyTotpCode(
      pending.user.username,
      secretBase32,
      parsed.code,
      pending.user.totpLastUsedStep
    );

    if (!verification.valid || typeof verification.step !== 'number') {
      const updatedLimit = await recordRateLimitFailure(rateKey, TOTP_VERIFY_POLICY);
      await writeAuditLog({
        userId: pending.user.id,
        action: 'TOTP_FAILED',
        ipAddress,
        userAgent,
      });

      if (!updatedLimit.allowed) {
        await prisma.session.deleteMany({ where: { id: pending.sessionId } });
        await clearMfaCookie();
        return jsonError(
          429,
          'RATE_LIMITED',
          'Too many invalid verification codes. Please wait and sign in again.',
          { 'Retry-After': String(updatedLimit.retryAfterSec) }
        );
      }

      return jsonError(401, 'INVALID_TOTP', 'Invalid or already used verification code');
    }

    // Atomically consume the pending MFA challenge AND advance totpLastUsedStep
    // so parallel requests cannot race or replay the same 6-digit code.
    const verifiedStep = verification.step;
    const consumed = await prisma.$transaction(async (tx) => {
      const deletedChallenge = await tx.session.deleteMany({
        where: {
          id: pending.sessionId,
          mfaPending: true,
        },
      });
      if (deletedChallenge.count !== 1) {
        return false;
      }

      const updatedStep = await tx.user.updateMany({
        where: {
          id: pending.user.id,
          OR: [{ totpLastUsedStep: null }, { totpLastUsedStep: { lt: verifiedStep } }],
        },
        data: { totpLastUsedStep: verifiedStep },
      });
      if (updatedStep.count !== 1) {
        throw new Error('TOTP_REPLAY_DETECTED');
      }

      return true;
    }).catch((txErr: unknown) => {
      if (txErr instanceof Error && txErr.message === 'TOTP_REPLAY_DETECTED') {
        return false;
      }
      throw txErr;
    });

    if (!consumed) {
      await clearMfaCookie();
      return jsonError(401, 'INVALID_TOTP', 'Verification code already used or session expired');
    }

    await clearRateLimit(rateKey);
    await createAuthenticatedSession({
      userId: pending.user.id,
      ipAddress,
      userAgent,
    });

    await writeAuditLog({
      userId: pending.user.id,
      action: 'TOTP_VERIFIED',
      ipAddress,
      userAgent,
    });

    return jsonOk({
      status: 'AUTHENTICATED',
      user: {
        id: pending.user.id,
        username: pending.user.username,
        role: pending.user.role,
        totpEnabled: true,
      },
    });
  } catch (err) {
    return handleApiError(err);
  }
}
