import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { decryptSecret } from '@/lib/security/crypto';
import { verifyTotpCode } from '@/lib/security/totp';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const verifySchema = z.object({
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

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const body = await request.json().catch(() => null);
    const parsed = verifySchema.parse(body);

    const dbUser = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: {
        id: true,
        username: true,
        totpSecret: true,
        totpEnabled: true,
        totpLastUsedStep: true,
      },
    });

    if (!dbUser || !dbUser.totpSecret) {
      return jsonError(
        400,
        'TOTP_NOT_INITIALIZED',
        'Start two-factor setup before verifying a code'
      );
    }

    if (dbUser.totpEnabled) {
      return jsonError(409, 'TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled');
    }

    const secretBase32 = decryptSecret(dbUser.totpSecret);
    const result = verifyTotpCode(
      dbUser.username,
      secretBase32,
      parsed.code,
      dbUser.totpLastUsedStep
    );

    if (!result.valid || typeof result.step !== 'number') {
      return jsonError(
        400,
        'INVALID_TOTP',
        'Code did not match. Ensure your device clock is synced and try the latest 6-digit code.'
      );
    }

    await prisma.user.update({
      where: { id: dbUser.id },
      data: {
        totpEnabled: true,
        totpLastUsedStep: result.step,
      },
    });

    await writeAuditLog({
      userId: dbUser.id,
      action: 'TOTP_ENABLED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
    });

    return jsonOk({ status: 'TOTP_ENABLED', totpEnabled: true });
  } catch (err) {
    return handleApiError(err);
  }
}
