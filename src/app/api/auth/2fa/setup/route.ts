import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { encryptSecret } from '@/lib/security/crypto';
import { verifyPassword } from '@/lib/security/password';
import { generateTotpSetup } from '@/lib/security/totp';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const setupSchema = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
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
    const parsed = setupSchema.parse(body);

    const dbUser = await prisma.user.findUnique({
      where: { id: auth.user.id },
      select: {
        id: true,
        username: true,
        passwordHash: true,
        totpEnabled: true,
      },
    });

    if (!dbUser) {
      return jsonError(401, 'UNAUTHORIZED', 'Authentication required');
    }

    if (dbUser.totpEnabled) {
      return jsonError(409, 'TOTP_ALREADY_ENABLED', 'Two-factor authentication is already enabled');
    }

    const passwordOk = await verifyPassword(dbUser.passwordHash, parsed.currentPassword);
    if (!passwordOk) {
      return jsonError(401, 'INVALID_PASSWORD', 'Current password is incorrect');
    }

    const setup = await generateTotpSetup(dbUser.username);
    const encryptedSecret = encryptSecret(setup.secretBase32);

    // Store encrypted secret while keeping totpEnabled = false until the user proves possession
    await prisma.user.update({
      where: { id: dbUser.id },
      data: {
        totpSecret: encryptedSecret,
        totpEnabled: false,
      },
    });

    await writeAuditLog({
      userId: dbUser.id,
      action: 'TOTP_SETUP_STARTED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
    });

    return jsonOk({
      qrCodeDataUrl: setup.qrCodeDataUrl,
      secretBase32: setup.secretBase32,
      otpauthUri: setup.otpauthUri,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
