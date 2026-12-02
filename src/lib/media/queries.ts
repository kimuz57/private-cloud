import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere } from '@/lib/auth/guards';
import type { UserRole } from '@prisma/client';
import type { AlbumDTO, ExifSummaryDTO, MediaItemDTO } from '@/lib/media/types';

function encodeTimelineCursor(item: { takenAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ takenAt: item.takenAt.toISOString(), id: item.id }),
    'utf8'
  ).toString('base64url');
}

export async function fetchInitialTimelinePage(params: {
  userId: string;
  role: UserRole;
  albumId?: string;
  limit?: number;
}): Promise<{ items: MediaItemDTO[]; nextCursor: string | null }> {
  const limit = params.limit ?? 48;
  const scopeWhere = getVisibilityScopeWhere(params.role);

  const rows = await prisma.media.findMany({
    where: {
      ...scopeWhere,
      deletedAt: null,
      ...(params.albumId
        ? {
            albums: {
              some: {
                albumId: params.albumId,
                album: scopeWhere,
              },
            },
          }
        : {}),
    },
    orderBy: [{ takenAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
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
      favorites: {
        where: { userId: params.userId },
        select: { userId: true },
      },
    },
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];

  return {
    items: pageRows.map((item) => ({
      id: item.id,
      visibilityScope: item.visibilityScope,
      type: item.type,
      mimeType: item.mimeType,
      originalName: item.originalName,
      sizeBytes: item.sizeBytes.toString(),
      width: item.width,
      height: item.height,
      durationSec: item.durationSec,
      takenAt: item.takenAt.toISOString(),
      uploadedAt: item.uploadedAt.toISOString(),
      transcodeStatus: item.transcodeStatus,
      hasThumb: Boolean(item.thumbKey),
      hasPreview: Boolean(item.previewKey),
      exifMetadata: (item.exifMetadata as ExifSummaryDTO | null) ?? null,
      isFavorite: item.favorites.length > 0,
    })),
    nextCursor: hasMore && last ? encodeTimelineCursor(last) : null,
  };
}

export async function fetchAccessibleAlbums(role: UserRole): Promise<AlbumDTO[]> {
  const albums = await prisma.album.findMany({
    where: getVisibilityScopeWhere(role),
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
        where: { media: { deletedAt: null } },
        orderBy: { media: { takenAt: 'desc' } },
        select: {
          mediaId: true,
          media: { select: { thumbKey: true } },
        },
      },
    },
  });

  return albums.map((album) => {
    const explicitValid =
      album.coverMedia && !album.coverMedia.deletedAt && Boolean(album.coverMedia.thumbKey);
    const fallbackCover = album.items.find((i) => Boolean(i.media.thumbKey))?.mediaId ?? null;

    return {
      id: album.id,
      name: album.name,
      description: album.description,
      visibilityScope: album.visibilityScope,
      coverMediaId: explicitValid ? album.coverMedia!.id : fallbackCover,
      mediaCount: album.items.length,
      createdAt: album.createdAt.toISOString(),
      updatedAt: album.updatedAt.toISOString(),
    };
  });
}
