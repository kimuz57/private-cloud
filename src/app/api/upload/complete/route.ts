import { randomUUID } from 'crypto';
import fsPromises from 'fs/promises';
import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import {
  ensureStorageDirectories,
  resolveStorageKeyPath,
  resolveTempBucketFilePath,
  safeRemoveChunkDir,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';
import { assembleChunksStreaming } from '@/lib/upload/assemble';
import { detectMediaFormatFromFile } from '@/lib/media/magic-bytes';
import { extractImageMetadata, extractVideoMetadata } from '@/lib/media/metadata';
import { processImageDerivatives } from '@/lib/media/image-processor';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const completeSchema = z.object({
  uploadId: z.string().uuid('Invalid uploadId'),
});

function serializeMedia(media: {
  id: string;
  visibilityScope: string;
  type: string;
  mimeType: string;
  originalName: string;
  sizeBytes: bigint;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  takenAt: Date;
  uploadedAt: Date;
  transcodeStatus: string;
  thumbKey: string | null;
  previewKey: string | null;
}) {
  return {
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
  };
}

export async function POST(request: Request) {
  let tempAssembledPath: string | null = null;
  let finalOriginalPath: string | null = null;
  let sessionLocked = false;
  let uploadIdForRollback: string | null = null;

  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const body = await request.json().catch(() => null);
    const parsed = completeSchema.parse(body);
    uploadIdForRollback = parsed.uploadId;

    const now = new Date();
    // Atomically lock session ACTIVE -> COMPLETING to prevent concurrent double-complete races
    const lockResult = await prisma.uploadSession.updateMany({
      where: {
        id: parsed.uploadId,
        userId: auth.user.id,
        status: 'ACTIVE',
        expiresAt: { gt: now },
      },
      data: { status: 'COMPLETING' },
    });

    if (lockResult.count === 0) {
      const existingSession = await prisma.uploadSession.findFirst({
        where: { id: parsed.uploadId, userId: auth.user.id },
        select: { status: true },
      });
      if (!existingSession) {
        return jsonError(404, 'UPLOAD_NOT_FOUND', 'Upload session not found');
      }
      if (existingSession.status === 'COMPLETING') {
        return jsonError(409, 'UPLOAD_IN_PROGRESS', 'Upload completion is already in progress');
      }
      return jsonError(410, 'UPLOAD_EXPIRED', 'Upload session is no longer active');
    }
    sessionLocked = true;

    const session = await prisma.uploadSession.findUniqueOrThrow({
      where: { id: parsed.uploadId },
    });

    // Verify all chunk indices are present before streaming assembly
    const receivedSet = new Set(session.receivedChunks);
    const missingChunks: number[] = [];
    for (let i = 0; i < session.totalChunks; i += 1) {
      if (!receivedSet.has(i)) {
        missingChunks.push(i);
      }
    }
    if (missingChunks.length > 0) {
      await prisma.uploadSession.update({
        where: { id: session.id },
        data: { status: 'ACTIVE' },
      });
      sessionLocked = false;
      return jsonError(400, 'MISSING_CHUNKS', 'Some upload chunks are missing', undefined, {
        missingChunks: missingChunks.slice(0, 50),
      });
    }

    await ensureStorageDirectories();

    const mediaId = randomUUID();
    tempAssembledPath = resolveTempBucketFilePath('originals', mediaId, 'assembling');

    // 1. Stream all chunks sequentially to disk while computing SHA-256 hash (zero full-file RAM)
    const { sha256Hash, totalBytesWritten } = await assembleChunksStreaming({
      uploadId: session.id,
      totalChunks: session.totalChunks,
      expectedTotalSize: session.totalSize,
      destinationPath: tempAssembledPath,
    });

    // 2. Verify true file type via binary Magic Bytes (never trust filename or client MIME)
    const detected = await detectMediaFormatFromFile(tempAssembledPath);
    if (!detected) {
      await safeUnlinkWithinStorage(tempAssembledPath);
      tempAssembledPath = null;
      await safeRemoveChunkDir(session.id);
      await prisma.uploadSession.update({
        where: { id: session.id },
        data: { status: 'ABORTED' },
      });
      sessionLocked = false;
      return jsonError(
        415,
        'UNSUPPORTED_FILE_SIGNATURE',
        'File signature verification failed. Uploaded binary does not match a supported photo or video format.'
      );
    }

    // 3. Deduplication: check for existing non-deleted media with identical SHA-256 in same scope
    const duplicate = await prisma.media.findFirst({
      where: {
        sha256Hash,
        visibilityScope: session.visibilityScope,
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
      },
    });

    if (duplicate) {
      await safeUnlinkWithinStorage(tempAssembledPath);
      tempAssembledPath = null;
      await safeRemoveChunkDir(session.id);

      // If uploading into a specific album, ensure the existing item is linked to that album
      if (session.albumId) {
        await prisma.albumMedia.upsert({
          where: {
            albumId_mediaId: {
              albumId: session.albumId,
              mediaId: duplicate.id,
            },
          },
          create: {
            albumId: session.albumId,
            mediaId: duplicate.id,
          },
          update: {},
        });
      }

      await prisma.uploadSession.update({
        where: { id: session.id },
        data: { status: 'COMPLETED' },
      });
      sessionLocked = false;

      return jsonOk({
        status: 'DUPLICATE',
        duplicate: true,
        media: serializeMedia(duplicate),
      });
    }

    // 4. Commit original file under strict UUID key (<uuid>.<ext>)
    const originalKey = `${mediaId}.${detected.extension}`;
    finalOriginalPath = resolveStorageKeyPath('originals', originalKey);
    await fsPromises.rename(tempAssembledPath, finalOriginalPath);
    tempAssembledPath = null;

    const uploadedAt = new Date();
    let width: number | null = null;
    let height: number | null = null;
    let durationSec: number | null = null;
    let takenAt: Date = uploadedAt;
    let exifMetadata: Prisma.InputJsonValue | undefined;
    let thumbKey: string | null = null;
    let previewKey: string | null = null;
    let transcodeStatus: 'READY' | 'PENDING' = 'READY';

    if (detected.mediaType === 'IMAGE') {
      const [meta, derivatives] = await Promise.all([
        extractImageMetadata(finalOriginalPath, uploadedAt),
        processImageDerivatives(finalOriginalPath, mediaId),
      ]);
      takenAt = meta.takenAt;
      exifMetadata = meta.exifMetadata ? (meta.exifMetadata as Prisma.InputJsonValue) : undefined;
      width = derivatives.width;
      height = derivatives.height;
      thumbKey = derivatives.thumbKey;
      previewKey = derivatives.previewKey;
      transcodeStatus = 'READY';
    } else {
      const videoMeta = await extractVideoMetadata(finalOriginalPath, uploadedAt);
      takenAt = videoMeta.takenAt;
      width = videoMeta.width;
      height = videoMeta.height;
      durationSec = videoMeta.durationSec;
      exifMetadata = videoMeta.exifMetadata
        ? (videoMeta.exifMetadata as Prisma.InputJsonValue)
        : undefined;
      transcodeStatus = 'PENDING';
    }

    // 5. Persist Media row, optional Album link, and Video Transcode job atomically
    const createdMedia = await prisma.$transaction(async (tx) => {
      const media = await tx.media.create({
        data: {
          id: mediaId,
          uploadedById: auth.user.id,
          visibilityScope: session.visibilityScope,
          type: detected.mediaType,
          mimeType: detected.mimeType,
          originalName: session.originalName,
          sizeBytes: totalBytesWritten,
          sha256Hash,
          width,
          height,
          durationSec,
          takenAt,
          uploadedAt,
          originalKey,
          thumbKey,
          previewKey,
          transcodeStatus,
          exifMetadata,
        },
      });

      if (session.albumId) {
        await tx.albumMedia.create({
          data: {
            albumId: session.albumId,
            mediaId: media.id,
          },
        });
        // Set as album cover if the album does not yet have one
        await tx.album.updateMany({
          where: {
            id: session.albumId,
            coverMediaId: null,
          },
          data: { coverMediaId: media.id },
        });
      }

      if (detected.mediaType === 'VIDEO') {
        await tx.mediaJob.create({
          data: {
            mediaId: media.id,
            type: 'VIDEO_TRANSCODE',
            status: 'PENDING',
          },
        });
      }

      await tx.uploadSession.update({
        where: { id: session.id },
        data: { status: 'COMPLETED' },
      });

      return media;
    });

    sessionLocked = false;
    await safeRemoveChunkDir(session.id).catch(() => undefined);

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_UPLOADED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: {
        mediaId: createdMedia.id,
        type: createdMedia.type,
        mimeType: createdMedia.mimeType,
        sizeBytes: createdMedia.sizeBytes.toString(),
        visibilityScope: createdMedia.visibilityScope,
        albumId: session.albumId,
      },
    });

    return jsonOk(
      {
        status: 'CREATED',
        duplicate: false,
        media: serializeMedia(createdMedia),
      },
      201
    );
  } catch (err) {
    if (tempAssembledPath) {
      await safeUnlinkWithinStorage(tempAssembledPath).catch(() => undefined);
    }
    if (finalOriginalPath) {
      await safeUnlinkWithinStorage(finalOriginalPath).catch(() => undefined);
    }
    if (sessionLocked && uploadIdForRollback) {
      await prisma.uploadSession
        .updateMany({
          where: { id: uploadIdForRollback, status: 'COMPLETING' },
          data: { status: 'ACTIVE' },
        })
        .catch(() => undefined);
    }
    return handleApiError(err);
  }
}
