import { prisma } from '@/lib/db';
import {
  AuthError,
  getVisibilityScopeWhere,
  requireAuth,
  requireWriteAccess,
} from '@/lib/auth/guards';
import { assertValidUuid, getAuthorizedMediaAsset } from '@/lib/media/access';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function GET(_request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    const { id } = await context.params;
    assertValidUuid(id);

    const media = await prisma.media.findFirst({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
        deletedAt: null,
      },
      select: {
        id: true,
        visibilityScope: true,
        type: true,
        mimeType: true,
        originalName: true,
        sizeBytes: true,
        width: true,
        height: true,
        durationSec: true,
        takenAt: true,
        uploadedAt: true,
        transcodeStatus: true,
        thumbKey: true,
        previewKey: true,
        exifMetadata: true,
        uploadedBy: {
          select: {
            id: true,
            username: true,
          },
        },
        favorites: {
          where: { userId: auth.user.id },
          select: { createdAt: true },
        },
        albums: {
          where: {
            album: getVisibilityScopeWhere(auth.user.role),
          },
          select: {
            album: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
    });

    if (!media) {
      throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Media item not found');
    }

    return jsonOk({
      media: {
        id: media.id,
        visibilityScope: media.visibilityScope,
        type: media.type,
        mimeType: media.mimeType,
        originalName: media.originalName,
        sizeBytes: media.sizeBytes.toString(),
        width: media.width,
        height: media.height,
        durationSec: media.durationSec,
        takenAt: media.takenAt.toISOString(),
        uploadedAt: media.uploadedAt.toISOString(),
        transcodeStatus: media.transcodeStatus,
        hasThumb: Boolean(media.thumbKey),
        hasPreview: Boolean(media.previewKey),
        exifMetadata: media.exifMetadata,
        uploadedBy: media.uploadedBy.username,
        isFavorite: media.favorites.length > 0,
        albums: media.albums.map((entry) => entry.album),
      },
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
    const media = await getAuthorizedMediaAsset(auth, id);

    const deletedAt = new Date();
    await prisma.$transaction([
      prisma.media.update({
        where: { id: media.id },
        data: { deletedAt },
      }),
      prisma.album.updateMany({
        where: { coverMediaId: media.id },
        data: { coverMediaId: null },
      }),
    ]);

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_DELETED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: { mediaId: media.id },
    });

    return jsonOk({
      status: 'TRASHED',
      mediaId: media.id,
      deletedAt: deletedAt.toISOString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
