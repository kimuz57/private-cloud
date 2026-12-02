import { z } from 'zod';
import { prisma } from '@/lib/db';
import {
  AuthError,
  getVisibilityScopeWhere,
  requireAuth,
  requireWriteAccess,
} from '@/lib/auth/guards';
import { assertValidUuid } from '@/lib/media/access';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

const batchMediaSchema = z.object({
  mediaIds: z.array(z.string().uuid()).min(1, 'Select at least one media item').max(500),
});

export async function POST(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const body = await request.json().catch(() => null);
    const parsed = batchMediaSchema.parse(body);
    const uniqueIds = Array.from(new Set(parsed.mediaIds));

    const album = await prisma.album.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
      },
      select: { id: true, visibilityScope: true, coverMediaId: true },
    });

    if (!album) {
      throw new AuthError(404, 'ALBUM_NOT_FOUND', 'Album not found');
    }

    const validMedia = await prisma.media.findMany({
      where: {
        id: { in: uniqueIds },
        visibilityScope: album.visibilityScope,
        deletedAt: null,
      },
      select: { id: true },
    });

    if (validMedia.length === 0) {
      return jsonError(404, 'MEDIA_NOT_FOUND', 'No eligible media items found for this album');
    }

    await prisma.$transaction(async (tx) => {
      await tx.albumMedia.createMany({
        data: validMedia.map((m) => ({
          albumId: album.id,
          mediaId: m.id,
        })),
        skipDuplicates: true,
      });

      await tx.album.update({
        where: { id: album.id },
        data: {
          updatedAt: new Date(),
          ...(album.coverMediaId ? {} : { coverMediaId: validMedia[0]!.id }),
        },
      });
    });

    return jsonOk({
      albumId: album.id,
      addedCount: validMedia.length,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const body = await request.json().catch(() => null);
    const parsed = batchMediaSchema.parse(body);
    const uniqueIds = Array.from(new Set(parsed.mediaIds));

    const album = await prisma.album.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
      },
      select: { id: true, coverMediaId: true },
    });

    if (!album) {
      throw new AuthError(404, 'ALBUM_NOT_FOUND', 'Album not found');
    }

    const removed = await prisma.$transaction(async (tx) => {
      const res = await tx.albumMedia.deleteMany({
        where: {
          albumId: album.id,
          mediaId: { in: uniqueIds },
        },
      });

      if (album.coverMediaId && uniqueIds.includes(album.coverMediaId)) {
        const nextCover = await tx.albumMedia.findFirst({
          where: { albumId: album.id, media: { deletedAt: null } },
          orderBy: { media: { takenAt: 'desc' } },
          select: { mediaId: true },
        });
        await tx.album.update({
          where: { id: album.id },
          data: { coverMediaId: nextCover?.mediaId ?? null },
        });
      }

      return res.count;
    });

    return jsonOk({
      albumId: album.id,
      removedCount: removed,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
