import fs from 'fs/promises';
import { z } from 'zod';
import type { VisibilityScope } from '@prisma/client';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { isAllowedClaimedMime } from '@/lib/media/magic-bytes';
import { ensureStorageDirectories, resolveChunkDir } from '@/lib/storage/paths';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const MIN_CHUNK_BYTES = 1 * 1024 * 1024; // 1 MiB minimum chunk
const DEFAULT_CHUNK_BYTES = 5 * 1024 * 1024; // 5 MiB default chunk
const MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MiB max chunk (per spec: 5-10 MB)
const UPLOAD_SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const initUploadSchema = z.object({
  originalName: z.string().trim().min(1, 'File name is required').max(255),
  claimedMime: z.string().trim().min(1, 'MIME type is required').max(128),
  totalSize: z.coerce.number().int().positive('File size must be greater than 0'),
  chunkSize: z.coerce
    .number()
    .int()
    .min(MIN_CHUNK_BYTES)
    .max(MAX_CHUNK_BYTES)
    .default(DEFAULT_CHUNK_BYTES),
  albumId: z.string().uuid().optional().nullable(),
  visibilityScope: z.enum(['PRIVATE', 'DEMO']).optional(),
});

function sanitizeDisplayFileName(raw: string): string {
  // Strip any path separators or control chars — purely for display metadata (NEVER used on disk)
  const base = raw.split(/[\\/]/).pop() ?? 'untitled';
  const cleaned = base.replace(/[\x00-\x1f\x7f]/g, '').trim();
  return (cleaned || 'untitled').slice(0, 255);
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
    const parsed = initUploadSchema.parse(body);

    const normalizedMime = parsed.claimedMime.toLowerCase();
    if (!isAllowedClaimedMime(normalizedMime)) {
      return jsonError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Unsupported file type. Only photos (JPEG, PNG, WebP, GIF, AVIF, HEIC) and videos (MP4, MOV, WebM, MKV) are allowed.'
      );
    }

    // Only ADMIN can upload directly into DEMO scope for portfolio curation
    const targetScope: VisibilityScope =
      parsed.visibilityScope === 'DEMO' && auth.user.role === 'ADMIN' ? 'DEMO' : 'PRIVATE';

    if (parsed.albumId) {
      const album = await prisma.album.findFirst({
        where: {
          id: parsed.albumId,
          visibilityScope: targetScope,
        },
        select: { id: true },
      });
      if (!album) {
        return jsonError(404, 'ALBUM_NOT_FOUND', 'Target album not found in this visibility scope');
      }
    }

    const effectiveChunkSize = Math.min(parsed.chunkSize, Math.max(1, parsed.totalSize));
    const totalChunks = Math.ceil(parsed.totalSize / effectiveChunkSize);
    if (totalChunks < 1 || totalChunks > 200_000) {
      return jsonError(400, 'INVALID_CHUNK_COUNT', 'Invalid chunk count for file size');
    }

    const expiresAt = new Date(Date.now() + UPLOAD_SESSION_TTL_MS);

    await ensureStorageDirectories();

    const session = await prisma.uploadSession.create({
      data: {
        userId: auth.user.id,
        visibilityScope: targetScope,
        albumId: parsed.albumId ?? null,
        originalName: sanitizeDisplayFileName(parsed.originalName),
        claimedMime: normalizedMime,
        totalSize: BigInt(parsed.totalSize),
        chunkSize: effectiveChunkSize,
        totalChunks,
        receivedChunks: [],
        status: 'ACTIVE',
        expiresAt,
      },
      select: {
        id: true,
        chunkSize: true,
        totalChunks: true,
        visibilityScope: true,
        expiresAt: true,
      },
    });

    await fs.mkdir(resolveChunkDir(session.id), { recursive: true, mode: 0o750 });

    return jsonOk(
      {
        uploadId: session.id,
        chunkSize: session.chunkSize,
        totalChunks: session.totalChunks,
        visibilityScope: session.visibilityScope,
        expiresAt: session.expiresAt.toISOString(),
      },
      201
    );
  } catch (err) {
    return handleApiError(err);
  }
}
