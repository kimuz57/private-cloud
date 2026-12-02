import type { MediaType, TranscodeStatus, VisibilityScope } from '@prisma/client';
import { prisma } from '@/lib/db';
import { AuthError, getVisibilityScopeWhere, type AuthContext } from '@/lib/auth/guards';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface AuthorizedMediaAsset {
  id: string;
  visibilityScope: VisibilityScope;
  type: MediaType;
  mimeType: string;
  originalName: string;
  sizeBytes: bigint;
  sha256Hash: string;
  originalKey: string;
  thumbKey: string | null;
  previewKey: string | null;
  transcodeStatus: TranscodeStatus;
  deletedAt: Date | null;
}

export function assertValidUuid(id: string): void {
  if (!UUID_PATTERN.test(id)) {
    throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Media item not found');
  }
}

/**
 * Loads a media item strictly scoped to the authenticated user's allowed visibility scopes.
 * - DEMO users can ONLY access non-deleted DEMO items (never PRIVATE, never trashed).
 * - ADMIN / MEMBER can access PRIVATE & DEMO items; `allowDeleted` permits Trash previews only.
 * Always returns 404 when out-of-scope so private media UUIDs cannot be enumerated (BOLA/IDOR defense).
 */
export async function getAuthorizedMediaAsset(
  auth: AuthContext,
  mediaId: string,
  options?: { allowDeletedForWriters?: boolean }
): Promise<AuthorizedMediaAsset> {
  assertValidUuid(mediaId);

  const allowDeleted =
    Boolean(options?.allowDeletedForWriters) && auth.user.role !== 'DEMO';

  const media = await prisma.media.findFirst({
    where: {
      id: mediaId,
      ...getVisibilityScopeWhere(auth.user.role),
      ...(allowDeleted ? {} : { deletedAt: null }),
    },
    select: {
      id: true,
      visibilityScope: true,
      type: true,
      mimeType: true,
      originalName: true,
      sizeBytes: true,
      sha256Hash: true,
      originalKey: true,
      thumbKey: true,
      previewKey: true,
      transcodeStatus: true,
      deletedAt: true,
    },
  });

  if (!media) {
    throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Media item not found');
  }

  return media;
}
