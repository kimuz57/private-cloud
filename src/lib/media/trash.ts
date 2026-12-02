import type { UserRole } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getVisibilityScopeWhere } from '@/lib/auth/guards';
import { resolveStorageKeyPath, safeUnlinkWithinStorage } from '@/lib/storage/paths';

export const TRASH_RETENTION_DAYS = 30;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface TrashRetentionInfo {
  daysRemaining: number;
  expiresAt: Date;
  isExpired: boolean;
}

export interface TrashedMediaDTO {
  id: string;
  visibilityScope: 'PRIVATE' | 'DEMO';
  type: 'IMAGE' | 'VIDEO';
  mimeType: string;
  originalName: string;
  sizeBytes: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  takenAt: string;
  deletedAt: string;
  expiresAt: string;
  daysRemaining: number;
  hasThumb: boolean;
}

/**
 * Computes remaining 30-day trash recovery window from `deletedAt`.
 */
export function computeTrashRetention(deletedAt: Date, now = new Date()): TrashRetentionInfo {
  const expiresAt = new Date(deletedAt.getTime() + TRASH_RETENTION_DAYS * MS_PER_DAY);
  const diffMs = expiresAt.getTime() - now.getTime();
  if (diffMs <= 0) {
    return {
      daysRemaining: 0,
      expiresAt,
      isExpired: true,
    };
  }
  return {
    daysRemaining: Math.min(TRASH_RETENTION_DAYS, Math.ceil(diffMs / MS_PER_DAY)),
    expiresAt,
    isExpired: false,
  };
}

/**
 * Permanently deletes trashed media items from BOTH physical storage (original + thumbnail + preview)
 * and PostgreSQL. Only operates on items already in Trash (`deletedAt != null`) within allowed scope.
 */
export async function permanentlyPurgeTrashedMedia(params: {
  role: UserRole;
  mediaIds?: string[];
  purgeAll?: boolean;
}): Promise<{ purgedIds: string[]; freedBytes: bigint }> {
  const { role, mediaIds, purgeAll } = params;
  if (role === 'DEMO') {
    throw new Error('DEMO role cannot purge media');
  }

  if (!purgeAll && (!mediaIds || mediaIds.length === 0)) {
    return { purgedIds: [], freedBytes: BigInt(0) };
  }

  const targets = await prisma.media.findMany({
    where: {
      ...getVisibilityScopeWhere(role),
      deletedAt: { not: null },
      ...(purgeAll ? {} : { id: { in: mediaIds } }),
    },
    select: {
      id: true,
      sizeBytes: true,
      originalKey: true,
      thumbKey: true,
      previewKey: true,
    },
  });

  const purgedIds: string[] = [];
  let freedBytes = BigInt(0);

  for (const item of targets) {
    const filePaths: string[] = [resolveStorageKeyPath('originals', item.originalKey)];
    if (item.thumbKey) {
      filePaths.push(resolveStorageKeyPath('thumbnails', item.thumbKey));
    }
    if (item.previewKey) {
      filePaths.push(resolveStorageKeyPath('previews', item.previewKey));
    }

    // Delete physical files first so we never leave unreferenced orphan files behind
    await Promise.all(filePaths.map((p) => safeUnlinkWithinStorage(p)));
    await prisma.media.delete({ where: { id: item.id } });

    purgedIds.push(item.id);
    freedBytes += item.sizeBytes;
  }

  return { purgedIds, freedBytes };
}
