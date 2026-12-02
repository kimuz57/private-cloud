import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { decryptSecret } from '@/lib/security/crypto';
import { verifyPassword } from '@/lib/security/password';
import { verifyTotpCode } from '@/lib/security/totp';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const disableSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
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
    const parsed = disableSchema.parse(body);

    const dbUser = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: {
        id: true,
        username: true,
        passwordHash: true,
        totpSecret: true,
        totpEnabled: true,
        totpLastUsedStep: true,
      },
    });

    if (!dbUser || !dbUser.totpEnabled || !dbUser.totpSecret) {
      return jsonError(400, 'TOTP_NOT_ENABLED', 'Two-factor authentication is not enabled');
    }

    const passwordOk = await verifyPassword(dbUser.passwordHash, parsed.currentPassword);
    if (!passwordOk) {
      return jsonError(401, 'INVALID_PASSWORD', 'Current password is incorrect');
    }

    const secretBase32 = decryptSecret(dbUser.totpSecret);
    const verification = verifyTotpCode(
      dbUser.username,
      secretBase32,
      parsed.code,
      dbUser.totpLastUsedStep
    );

    if (!verification.valid) {
      return jsonError(401, 'INVALID_TOTP', 'Invalid verification code');
    }

    await prisma.user.update({
      where: { id: dbUser.id },
      data: {
        totpSecret: null,
        totpEnabled: false,
        totpLastUsedStep: null,
      },
    });

    await writeAuditLog({
      userId: dbUser.id,
      action: 'TOTP_DISABLED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
    });

    return jsonOk({ status: 'TOTP_DISABLED', totpEnabled: false });
  } catch (err) {
    return handleApiError(err);
  }
}
