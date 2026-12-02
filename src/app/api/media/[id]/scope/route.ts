import { z } from 'zod';
import { prisma } from '@/lib/db';
import { AuthError, requireAdmin, requireAuth } from '@/lib/auth/guards';
import { assertValidUuid } from '@/lib/media/access';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

const scopeSchema = z.object({
  visibilityScope: z.enum(['PRIVATE', 'DEMO']),
});

/**
 * ADMIN-only endpoint to curate which media items appear in the Portfolio DEMO scope.
 * Automatically detaches album links whose scope no longer matches to guarantee zero cross-scope leakage.
 */
export async function PATCH(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireAdmin(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const body = await request.json().catch(() => null);
    const parsed = scopeSchema.parse(body);

    const existing = await prisma.media.findFirst({
      where: { id, deletedAt: null },
      select: { id: true, visibilityScope: true },
    });

    if (!existing) {
      throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Media item not found');
    }

    if (existing.visibilityScope !== parsed.visibilityScope) {
      await prisma.$transaction(async (tx) => {
        await tx.media.update({
          where: { id: existing.id },
          data: { visibilityScope: parsed.visibilityScope },
        });

        // Remove links from albums in the opposite visibilityScope
        await tx.albumMedia.deleteMany({
          where: {
            mediaId: existing.id,
            album: {
              visibilityScope: { not: parsed.visibilityScope },
            },
          },
        });

        await tx.album.updateMany({
          where: {
            coverMediaId: existing.id,
            visibilityScope: { not: parsed.visibilityScope },
          },
          data: { coverMediaId: null },
        });
      });

      await writeAuditLog({
        userId: auth.user.id,
        action: 'MEDIA_SCOPE_CHANGED',
        ipAddress: getClientIp(request.headers),
        userAgent: getClientUserAgent(request.headers),
        metadata: {
          mediaId: existing.id,
          from: existing.visibilityScope,
          to: parsed.visibilityScope,
        },
      });
    }

    return jsonOk({
      mediaId: existing.id,
      visibilityScope: parsed.visibilityScope,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
