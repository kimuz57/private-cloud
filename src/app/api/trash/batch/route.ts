import { z } from 'zod';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere, requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { permanentlyPurgeTrashedMedia } from '@/lib/media/trash';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const trashBatchSchema = z
  .object({
    action: z.enum(['restore', 'purge']),
    mediaIds: z.array(z.string().uuid()).max(500).optional(),
    all: z.boolean().optional(),
  })
  .refine((val) => val.all === true || (val.mediaIds && val.mediaIds.length > 0), {
    message: 'Provide mediaIds or set all: true',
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
    const parsed = trashBatchSchema.parse(body);

    const ipAddress = getClientIp(request.headers);
    const userAgent = getClientUserAgent(request.headers);

    if (parsed.action === 'restore') {
      const uniqueIds = parsed.mediaIds ? Array.from(new Set(parsed.mediaIds)) : undefined;
      const result = await prisma.media.updateMany({
        where: {
          ...getVisibilityScopeWhere(auth.user.role),
          deletedAt: { not: null },
          ...(parsed.all ? {} : { id: { in: uniqueIds } }),
        },
        data: { deletedAt: null },
      });

      await writeAuditLog({
        userId: auth.user.id,
        action: 'MEDIA_RESTORED',
        ipAddress,
        userAgent,
        metadata: { count: result.count, all: Boolean(parsed.all) },
      });

      return jsonOk({ status: 'RESTORED', restoredCount: result.count });
    }

    const uniqueIds = parsed.mediaIds ? Array.from(new Set(parsed.mediaIds)) : undefined;
    const { purgedIds, freedBytes } = await permanentlyPurgeTrashedMedia({
      role: auth.user.role,
      mediaIds: uniqueIds,
      purgeAll: parsed.all === true,
    });

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_PURGED',
      ipAddress,
      userAgent,
      metadata: {
        count: purgedIds.length,
        freedBytes: freedBytes.toString(),
        reason: parsed.all ? 'empty-trash' : 'batch-permanent-delete',
      },
    });

    return jsonOk({
      status: 'PURGED',
      purgedCount: purgedIds.length,
      freedBytes: freedBytes.toString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
