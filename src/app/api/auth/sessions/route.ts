import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { revokeAllOtherSessions, revokeSessionById } from '@/lib/auth/session';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const deleteSessionSchema = z
  .object({
    sessionId: z.string().uuid().optional(),
    othersOnly: z.boolean().optional(),
  })
  .refine((val) => Boolean(val.sessionId) || val.othersOnly === true, {
    message: 'Provide either sessionId or othersOnly: true',
  });

export async function GET() {
  try {
    const auth = await requireAuth();
    const now = new Date();

    const rows = await prisma.session.findMany({
      where: {
        userId: auth.user.id,
        mfaPending: false,
        expiresAt: { gt: now },
      },
      orderBy: { lastActiveAt: 'desc' },
      select: {
        id: true,
        ipAddress: true,
        userAgent: true,
        createdAt: true,
        lastActiveAt: true,
        expiresAt: true,
      },
    });

    return jsonOk({
      sessions: rows.map((row) => ({
        ...row,
        isCurrent: row.id === auth.session.id,
      })),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const body = await request.json().catch(() => null);
    const parsed = deleteSessionSchema.parse(body);

    const ipAddress = getClientIp(request.headers);
    const userAgent = getClientUserAgent(request.headers);

    if (parsed.othersOnly) {
      const revokedCount = await revokeAllOtherSessions(auth.session.id, auth.user.id);
      await writeAuditLog({
        userId: auth.user.id,
        action: 'SESSIONS_REVOKED_OTHERS',
        ipAddress,
        userAgent,
        metadata: { revokedCount },
      });
      return jsonOk({ status: 'REVOKED', revokedCount });
    }

    if (parsed.sessionId === auth.session.id) {
      return jsonError(
        400,
        'USE_LOGOUT',
        'Use /api/auth/logout to end your current session'
      );
    }

    const deleted = await revokeSessionById(parsed.sessionId!, auth.user.id);
    if (!deleted) {
      return jsonError(404, 'SESSION_NOT_FOUND', 'Session not found');
    }

    await writeAuditLog({
      userId: auth.user.id,
      action: 'SESSION_REVOKED',
      ipAddress,
      userAgent,
      metadata: { targetSessionId: parsed.sessionId },
    });

    return jsonOk({ status: 'REVOKED', sessionId: parsed.sessionId });
  } catch (err) {
    return handleApiError(err);
  }
}
