import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { extractVideoMetadata } from '@/lib/media/metadata';
import { processVideoDerivatives } from '@/lib/media/video-processor';
import {
  resolveStorageKeyPath,
  safeRemoveChunkDir,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';

const STALE_LOCK_MS = 30 * 60 * 1000; // Reclaim jobs stuck PROCESSING > 30 min
const BACKOFF_SECONDS = [60, 300, 900]; // 1m, 5m, 15m retry backoff
const TRASH_RETENTION_DAYS = 30;

export interface ClaimedJob {
  id: string;
  mediaId: string | null;
  type: 'VIDEO_TRANSCODE' | 'CLEANUP';
  attempts: number;
  maxAttempts: number;
}

/**
 * Atomically claims at most ONE pending job using PostgreSQL FOR UPDATE SKIP LOCKED.
 * Enforces strict concurrency = 1 per worker instance without race conditions.
 */
export async function claimNextMediaJob(): Promise<ClaimedJob | null> {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.$queryRaw<ClaimedJob[]>`
      SELECT id, media_id AS "mediaId", type, attempts, max_attempts AS "maxAttempts"
      FROM media_jobs
      WHERE status = 'PENDING'
        AND run_after <= NOW()
      ORDER BY created_at ASC
      FOR UPDATE SKIP LOCKED
      LIMIT 1
    `;

    const job = rows[0];
    if (!job) return null;

    await tx.mediaJob.update({
      where: { id: job.id },
      data: {
        status: 'PROCESSING',
        attempts: { increment: 1 },
        lockedAt: new Date(),
      },
    });

    return {
      ...job,
      attempts: job.attempts + 1,
    };
  });
}

/**
 * Reclaims jobs that were abandoned mid-processing (e.g., container restart/OOM).
 */
export async function recoverStaleJobs(): Promise<number> {
  const cutoff = new Date(Date.now() - STALE_LOCK_MS);
  const result = await prisma.mediaJob.updateMany({
    where: {
      status: 'PROCESSING',
      lockedAt: { lt: cutoff },
    },
    data: {
      status: 'PENDING',
      lockedAt: null,
      error: 'Recovered after stale worker lock timeout',
    },
  });
  return result.count;
}

/**
 * Removes expired abandoned upload sessions and their temporary chunk directories.
 */
export async function cleanupExpiredUploadSessions(): Promise<number> {
  const expired = await prisma.uploadSession.findMany({
    where: {
      status: { in: ['ACTIVE', 'ABORTED'] },
      expiresAt: { lt: new Date() },
    },
    select: { id: true },
    take: 50,
  });

  for (const session of expired) {
    await safeRemoveChunkDir(session.id).catch(() => undefined);
    await prisma.uploadSession.update({
      where: { id: session.id },
      data: { status: 'EXPIRED' },
    });
  }

  return expired.length;
}

/**
 * Prunes expired sessions and stale unlocked rate-limit records so unauthenticated
 * username-spraying cannot grow PostgreSQL tables unboundedly.
 */
export async function cleanupExpiredAuthRecords(): Promise<{
  expiredSessions: number;
  expiredRateLimits: number;
}> {
  const now = new Date();
  const staleWindowCutoff = new Date(now.getTime() - 60 * 60 * 1000); // > 1 hour old

  const [sessionsRes, rateRes] = await Promise.all([
    prisma.session.deleteMany({
      where: { expiresAt: { lt: now } },
    }),
    prisma.rateLimit.deleteMany({
      where: {
        windowStart: { lt: staleWindowCutoff },
        OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
      },
    }),
  ]);

  return {
    expiredSessions: sessionsRes.count,
    expiredRateLimits: rateRes.count,
  };
}

/**
 * Purges soft-deleted media older than 30 days from both disk and PostgreSQL.
 */
export async function purgeExpiredTrashMedia(): Promise<number> {
  const cutoff = new Date(Date.now() - TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const expiredMedia = await prisma.media.findMany({
    where: {
      deletedAt: { lt: cutoff },
    },
    select: {
      id: true,
      originalKey: true,
      thumbKey: true,
      previewKey: true,
    },
    take: 100,
  });

  let purged = 0;
  for (const item of expiredMedia) {
    const filesToDelete: string[] = [];
    try {
      filesToDelete.push(resolveStorageKeyPath('originals', item.originalKey));
      if (item.thumbKey) {
        filesToDelete.push(resolveStorageKeyPath('thumbnails', item.thumbKey));
      }
      if (item.previewKey) {
        filesToDelete.push(resolveStorageKeyPath('previews', item.previewKey));
      }

      await Promise.all(filesToDelete.map((p) => safeUnlinkWithinStorage(p)));

      await prisma.media.delete({ where: { id: item.id } });
      await prisma.auditLog.create({
        data: {
          userId: null,
          action: 'MEDIA_PURGED',
          ipAddress: 'worker',
          userAgent: 'media-worker',
          metadata: { mediaId: item.id, reason: '30-day-auto-purge' },
        },
      });
      purged += 1;
    } catch (err) {
      console.error(`[worker] failed to purge expired media ${item.id}:`, err);
    }
  }

  return purged;
}

async function handleVideoTranscodeJob(job: ClaimedJob): Promise<void> {
  if (!job.mediaId) {
    throw new Error('VIDEO_TRANSCODE job missing mediaId');
  }

  const media = await prisma.media.findUnique({
    where: { id: job.mediaId },
    select: {
      id: true,
      originalKey: true,
      width: true,
      height: true,
      durationSec: true,
      takenAt: true,
      uploadedAt: true,
      exifMetadata: true,
      deletedAt: true,
    },
  });

  if (!media) {
    // Media was permanently deleted before worker picked it up
    await prisma.mediaJob.update({
      where: { id: job.id },
      data: { status: 'DONE', lockedAt: null, error: null },
    });
    return;
  }

  await prisma.media.update({
    where: { id: media.id },
    data: { transcodeStatus: 'PROCESSING' },
  });

  const originalPath = resolveStorageKeyPath('originals', media.originalKey);

  // Fill in video metadata if ffprobe was unavailable at upload time
  let width = media.width;
  let height = media.height;
  let durationSec = media.durationSec;
  let takenAt = media.takenAt;
  let exifMetadata: Prisma.InputJsonValue | undefined =
    (media.exifMetadata as Prisma.InputJsonValue | null) ?? undefined;

  if (!width || !height || !durationSec) {
    const probed = await extractVideoMetadata(originalPath, media.uploadedAt);
    width = width ?? probed.width;
    height = height ?? probed.height;
    durationSec = durationSec ?? probed.durationSec;
    if (takenAt.getTime() === media.uploadedAt.getTime() && probed.takenAt) {
      takenAt = probed.takenAt;
    }
    if (!exifMetadata && probed.exifMetadata) {
      exifMetadata = probed.exifMetadata as Prisma.InputJsonValue;
    }
  }

  const { thumbKey, previewKey } = await processVideoDerivatives(
    originalPath,
    media.id,
    durationSec
  );

  await prisma.$transaction([
    prisma.media.update({
      where: { id: media.id },
      data: {
        width,
        height,
        durationSec,
        takenAt,
        exifMetadata,
        thumbKey,
        previewKey,
        transcodeStatus: 'READY',
      },
    }),
    prisma.mediaJob.update({
      where: { id: job.id },
      data: {
        status: 'DONE',
        lockedAt: null,
        error: null,
      },
    }),
  ]);
}

async function handleCleanupJob(job: ClaimedJob): Promise<void> {
  await cleanupExpiredUploadSessions();
  await cleanupExpiredAuthRecords();
  await purgeExpiredTrashMedia();

  await prisma.mediaJob.update({
    where: { id: job.id },
    data: {
      status: 'DONE',
      lockedAt: null,
      error: null,
    },
  });
}

/**
 * Processes a single claimed job with retry/backoff semantics.
 */
export async function executeMediaJob(job: ClaimedJob): Promise<void> {
  try {
    if (job.type === 'VIDEO_TRANSCODE') {
      await handleVideoTranscodeJob(job);
    } else if (job.type === 'CLEANUP') {
      await handleCleanupJob(job);
    } else {
      throw new Error(`Unsupported job type: ${String(job.type)}`);
    }
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(0, 1000);
    const exhausted = job.attempts >= job.maxAttempts;
    const backoffSec = BACKOFF_SECONDS[Math.min(job.attempts - 1, BACKOFF_SECONDS.length - 1)] ?? 900;

    console.error(
      `[worker] job ${job.id} (${job.type}) failed (attempt ${job.attempts}/${job.maxAttempts}): ${message}`
    );

    await prisma.mediaJob.update({
      where: { id: job.id },
      data: {
        status: exhausted ? 'FAILED' : 'PENDING',
        lockedAt: null,
        error: message,
        ...(exhausted ? {} : { runAfter: new Date(Date.now() + backoffSec * 1000) }),
      },
    });

    if (exhausted && job.type === 'VIDEO_TRANSCODE' && job.mediaId) {
      await prisma.media
        .update({
          where: { id: job.mediaId },
          data: { transcodeStatus: 'FAILED' },
        })
        .catch(() => undefined);
    }
  }
}
