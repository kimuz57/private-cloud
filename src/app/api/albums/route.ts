import { z } from 'zod';
import type { VisibilityScope } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere, requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const createAlbumSchema = z.object({
  name: z.string().trim().min(1, 'Album name is required').max(120),
  description: z.string().trim().max(500).optional().nullable(),
  mediaIds: z.array(z.string().uuid()).max(500).optional(),
  visibilityScope: z.enum(['PRIVATE', 'DEMO']).optional(),
});

export async function GET() {
  try {
    const auth = await requireAuth();

    const albums = await prisma.album.findMany({
      where: getVisibilityScopeWhere(auth.user.role),
      orderBy: [{ updatedAt: 'desc' }, { createdAt: 'desc' }],
      select: {
        id: true,
        name: true,
        description: true,
        visibilityScope: true,
        coverMediaId: true,
        createdAt: true,
        updatedAt: true,
        coverMedia: {
          select: {
            id: true,
            deletedAt: true,
            thumbKey: true,
          },
        },
        items: {
          where: {
            media: { deletedAt: null },
          },
          orderBy: { media: { takenAt: 'desc' } },
          select: {
            mediaId: true,
            media: {
              select: {
                thumbKey: true,
              },
            },
          },
        },
      },
    });

    return jsonOk({
      albums: albums.map((album) => {
        const activeCount = album.items.length;
        const explicitCoverValid =
          album.coverMedia && !album.coverMedia.deletedAt && Boolean(album.coverMedia.thumbKey);
        const fallbackCover = album.items.find((i) => Boolean(i.media.thumbKey))?.mediaId ?? null;
        const resolvedCoverMediaId = explicitCoverValid
          ? album.coverMedia!.id
          : fallbackCover;

        return {
          id: album.id,
          name: album.name,
          description: album.description,
          visibilityScope: album.visibilityScope,
          coverMediaId: resolvedCoverMediaId,
          mediaCount: activeCount,
          createdAt: album.createdAt.toISOString(),
          updatedAt: album.updatedAt.toISOString(),
        };
      }),
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const body = await request.json().catch(() => null);
    const parsed = createAlbumSchema.parse(body);

    const targetScope: VisibilityScope =
      parsed.visibilityScope === 'DEMO' && auth.user.role === 'ADMIN' ? 'DEMO' : 'PRIVATE';

    const uniqueMediaIds = parsed.mediaIds ? Array.from(new Set(parsed.mediaIds)) : [];

    // Validate all supplied mediaIds exist, are not deleted, and match target visibilityScope
    let validMediaIds: string[] = [];
    if (uniqueMediaIds.length > 0) {
      const matched = await prisma.media.findMany({
        where: {
          id: { in: uniqueMediaIds },
          visibilityScope: targetScope,
          deletedAt: null,
        },
        select: { id: true, thumbKey: true },
      });
      validMediaIds = matched.map((m) => m.id);
    }

    const created = await prisma.$transaction(async (tx) => {
      const album = await tx.album.create({
        data: {
          name: parsed.name,
          description: parsed.description || null,
          visibilityScope: targetScope,
          createdById: auth.user.id,
          coverMediaId: validMediaIds[0] ?? null,
        },
      });

      if (validMediaIds.length > 0) {
        await tx.albumMedia.createMany({
          data: validMediaIds.map((mediaId) => ({
            albumId: album.id,
            mediaId,
          })),
          skipDuplicates: true,
        });
      }

      return album;
    });

    await writeAuditLog({
      userId: auth.user.id,
      action: 'ALBUM_CREATED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: {
        albumId: created.id,
        name: created.name,
        initialMediaCount: validMediaIds.length,
        visibilityScope: targetScope,
      },
    });

    return jsonOk(
      {
        album: {
          id: created.id,
          name: created.name,
          description: created.description,
          visibilityScope: created.visibilityScope,
          coverMediaId: created.coverMediaId,
          mediaCount: validMediaIds.length,
          createdAt: created.createdAt.toISOString(),
          updatedAt: created.updatedAt.toISOString(),
        },
      },
      201
    );
  } catch (err) {
    return handleApiError(err);
  }
}
