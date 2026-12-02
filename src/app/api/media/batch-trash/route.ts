import { z } from 'zod';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere, requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const batchTrashSchema = z.object({
  mediaIds: z.array(z.string().uuid()).min(1).max(200),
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
    const parsed = batchTrashSchema.parse(body);
    const uniqueIds = Array.from(new Set(parsed.mediaIds));

    const now = new Date();
    const result = await prisma.$transaction(async (tx) => {
      const updated = await tx.media.updateMany({
        where: {
          id: { in: uniqueIds },
          ...getVisibilityScopeWhere(auth.user.role),
          deletedAt: null,
        },
        data: { deletedAt: now },
      });

      await tx.album.updateMany({
        where: { coverMediaId: { in: uniqueIds } },
        data: { coverMediaId: null },
      });

      return updated.count;
    });

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_DELETED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: { count: result, mediaIds: uniqueIds.slice(0, 20) },
    });

    return jsonOk({ status: 'TRASHED', trashedCount: result });
  } catch (err) {
    return handleApiError(err);
  }
}
