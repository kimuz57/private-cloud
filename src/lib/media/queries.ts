import { Prisma, type UserRole } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere } from '@/lib/auth/guards';
import { TIMELINE_BATCH_SIZE } from '@/lib/media/window-cache';
import type {
  AlbumDTO,
  ExifSummaryDTO,
  MediaItemDTO,
  TimelineDateBucket,
} from '@/lib/media/types';

const SAFE_TIMEZONE_PATTERN = /^[A-Za-z0-9_+\-/]{1,64}$/;

export function sanitizeTimeZone(raw?: string | null): string {
  if (!raw || !SAFE_TIMEZONE_PATTERN.test(raw)) {
    return 'UTC';
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return raw;
  } catch {
    return 'UTC';
  }
}

function encodeTimelineCursor(item: { takenAt: Date; id: string }): string {
  return Buffer.from(
    JSON.stringify({ takenAt: item.takenAt.toISOString(), id: item.id }),
    'utf8'
  ).toString('base64url');
}

export interface TimelineBucketQueryParams {
  userId: string;
  role: UserRole;
  type?: 'ALL' | 'IMAGE' | 'VIDEO';
  sort?: 'desc' | 'asc';
  favoritesOnly?: boolean;
  albumId?: string;
  timeZone?: string;
}

export async function fetchTimelineBuckets(params: TimelineBucketQueryParams): Promise<{
  totalCount: number;
  buckets: TimelineDateBucket[];
  timeZone: string;
}> {
  const safeTz = sanitizeTimeZone(params.timeZone);
  const sort = params.sort === 'asc' ? 'asc' : 'desc';

  const conditions: Prisma.Sql[] = [Prisma.sql`m.deleted_at IS NULL`];
  if (params.role === 'DEMO') {
    conditions.push(Prisma.sql`m.visibility_scope = 'DEMO'::"VisibilityScope"`);
  }
  if (params.type === 'IMAGE' || params.type === 'VIDEO') {
    conditions.push(Prisma.sql`m.type = ${params.type}::"MediaType"`);
  }
  if (params.favoritesOnly) {
    conditions.push(
      Prisma.sql`EXISTS (SELECT 1 FROM media_favorites mf WHERE mf.media_id = m.id AND mf.user_id = ${params.userId}::uuid)`
    );
  }
  if (params.albumId) {
    if (params.role === 'DEMO') {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM album_media am INNER JOIN albums a ON a.id = am.album_id WHERE am.media_id = m.id AND am.album_id = ${params.albumId}::uuid AND a.visibility_scope = 'DEMO'::"VisibilityScope")`
      );
    } else {
      conditions.push(
        Prisma.sql`EXISTS (SELECT 1 FROM album_media am WHERE am.media_id = m.id AND am.album_id = ${params.albumId}::uuid)`
      );
    }
  }

  const whereSql = Prisma.join(conditions, ' AND ');
  const orderSql = sort === 'asc' ? Prisma.sql`ASC` : Prisma.sql`DESC`;

  const runAggregate = (tz: string) =>
    prisma.$queryRaw<Array<{ date_key: string; count: number }>>(Prisma.sql`
      SELECT
        to_char((m.taken_at AT TIME ZONE 'UTC') AT TIME ZONE ${tz}, 'YYYY-MM-DD') AS date_key,
        COUNT(*)::int AS count
      FROM media m
      WHERE ${whereSql}
      GROUP BY date_key
      ORDER BY date_key ${orderSql}
    `);

  let resolvedTz = safeTz;
  let rows: Array<{ date_key: string; count: number }>;
  try {
    rows = await runAggregate(safeTz);
  } catch {
    resolvedTz = 'UTC';
    rows = await runAggregate('UTC');
  }

  let runningStart = 0;
  const buckets: TimelineDateBucket[] = rows.map((row) => {
    const count = Number(row.count) || 0;
    const bucket: TimelineDateBucket = {
      dateKey: row.date_key,
      count,
      startIndex: runningStart,
    };
    runningStart += count;
    return bucket;
  });

  return {
    totalCount: runningStart,
    buckets,
    timeZone: resolvedTz,
  };
}

export async function fetchInitialTimelinePage(params: {
  userId: string;
  role: UserRole;
  albumId?: string;
  limit?: number;
  timeZone?: string;
}): Promise<{
  items: MediaItemDTO[];
  nextCursor: string | null;
  totalCount: number;
  buckets: TimelineDateBucket[];
  timeZone: string;
}> {
  const limit = Math.min(TIMELINE_BATCH_SIZE, Math.max(1, params.limit ?? TIMELINE_BATCH_SIZE));
  const scopeWhere = getVisibilityScopeWhere(params.role);

  const [rows, bucketSummary] = await Promise.all([
    prisma.media.findMany({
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
    }),
    fetchTimelineBuckets({
      userId: params.userId,
      role: params.role,
      albumId: params.albumId,
      type: 'ALL',
      sort: 'desc',
      timeZone: params.timeZone ?? 'UTC',
    }),
  ]);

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
    totalCount: bucketSummary.totalCount,
    buckets: bucketSummary.buckets,
    timeZone: bucketSummary.timeZone,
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
