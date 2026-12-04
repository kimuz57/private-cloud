import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere, requireAuth } from '@/lib/auth/guards';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';
import { fetchTimelineBuckets } from '@/lib/media/queries';
import { TIMELINE_BATCH_SIZE } from '@/lib/media/window-cache';

const listQuerySchema = z.object({
  type: z.enum(['ALL', 'IMAGE', 'VIDEO']).default('ALL'),
  sort: z.enum(['desc', 'asc']).default('desc'),
  favoritesOnly: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  albumId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(0).max(TIMELINE_BATCH_SIZE).default(TIMELINE_BATCH_SIZE),
  offset: z.coerce.number().int().min(0).max(1_000_000).optional(),
  includeBuckets: z
    .enum(['true', 'false', '1', '0'])
    .optional()
    .transform((v) => v === 'true' || v === '1'),
  tz: z.string().max(64).optional(),
  cursor: z.string().optional(),
});

interface TimelineCursor {
  takenAt: string;
  id: string;
}

function encodeCursor(item: { takenAt: Date; id: string }): string {
  const payload: TimelineCursor = {
    takenAt: item.takenAt.toISOString(),
    id: item.id,
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw?: string): TimelineCursor | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Partial<TimelineCursor>;
    if (
      typeof parsed.takenAt === 'string' &&
      typeof parsed.id === 'string' &&
      !Number.isNaN(new Date(parsed.takenAt).getTime())
    ) {
      return { takenAt: parsed.takenAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export async function GET(request: Request) {
  try {
    const auth = await requireAuth();
    const url = new URL(request.url);

    const parsed = listQuerySchema.parse({
      type: url.searchParams.get('type') ?? undefined,
      sort: url.searchParams.get('sort') ?? undefined,
      favoritesOnly: url.searchParams.get('favoritesOnly') ?? undefined,
      albumId: url.searchParams.get('albumId') ?? undefined,
      limit: url.searchParams.get('limit') ?? undefined,
      offset: url.searchParams.get('offset') ?? undefined,
      includeBuckets: url.searchParams.get('includeBuckets') ?? undefined,
      tz: url.searchParams.get('tz') ?? undefined,
      cursor: url.searchParams.get('cursor') ?? undefined,
    });

    if (parsed.limit === 0 && !parsed.includeBuckets) {
      return jsonError(400, 'INVALID_LIMIT', 'limit must be at least 1 unless includeBuckets is requested');
    }

    const useOffsetMode = parsed.offset !== undefined;
    const cursorObj = !useOffsetMode && parsed.cursor ? decodeCursor(parsed.cursor) : null;
    if (!useOffsetMode && parsed.cursor && !cursorObj) {
      return jsonError(400, 'INVALID_CURSOR', 'Pagination cursor is malformed');
    }

    const andConditions: Prisma.MediaWhereInput[] = [
      getVisibilityScopeWhere(auth.user.role),
      { deletedAt: null },
    ];

    if (parsed.type === 'IMAGE' || parsed.type === 'VIDEO') {
      andConditions.push({ type: parsed.type });
    }

    if (parsed.favoritesOnly) {
      andConditions.push({
        favorites: {
          some: { userId: auth.user.id },
        },
      });
    }

    if (parsed.albumId) {
      // Also confirm album itself is in allowed visibility scope
      andConditions.push({
        albums: {
          some: {
            albumId: parsed.albumId,
            album: getVisibilityScopeWhere(auth.user.role),
          },
        },
      });
    }

    if (cursorObj) {
      const cursorDate = new Date(cursorObj.takenAt);
      if (parsed.sort === 'desc') {
        andConditions.push({
          OR: [
            { takenAt: { lt: cursorDate } },
            { takenAt: cursorDate, id: { lt: cursorObj.id } },
          ],
        });
      } else {
        andConditions.push({
          OR: [
            { takenAt: { gt: cursorDate } },
            { takenAt: cursorDate, id: { gt: cursorObj.id } },
          ],
        });
      }
    }

    const rowsPromise =
      parsed.limit > 0
        ? prisma.media.findMany({
            where: { AND: andConditions },
            orderBy: [{ takenAt: parsed.sort }, { id: parsed.sort }],
            ...(useOffsetMode ? { skip: parsed.offset } : {}),
            take: parsed.limit + 1,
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
                where: { userId: auth.user.id },
                select: { userId: true },
              },
            },
          })
        : Promise.resolve([]);

    const bucketsPromise = parsed.includeBuckets
      ? fetchTimelineBuckets({
          userId: auth.user.id,
          role: auth.user.role,
          type: parsed.type,
          sort: parsed.sort,
          favoritesOnly: parsed.favoritesOnly,
          albumId: parsed.albumId,
          timeZone: parsed.tz,
        })
      : Promise.resolve(null);

    const [rows, bucketSummary] = await Promise.all([rowsPromise, bucketsPromise]);

    const hasMore = parsed.limit > 0 && rows.length > parsed.limit;
    const pageItems = hasMore ? rows.slice(0, parsed.limit) : rows;
    const lastItem = pageItems[pageItems.length - 1];

    return jsonOk({
      items: pageItems.map((item) => ({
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
        exifMetadata: item.exifMetadata,
        isFavorite: item.favorites.length > 0,
      })),
      offset: parsed.offset ?? 0,
      limit: parsed.limit,
      nextCursor: hasMore && lastItem ? encodeCursor(lastItem) : null,
      ...(bucketSummary
        ? {
            totalCount: bucketSummary.totalCount,
            buckets: bucketSummary.buckets,
            timeZone: bucketSummary.timeZone,
          }
        : {}),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
