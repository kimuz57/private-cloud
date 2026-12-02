import { prisma } from '@/lib/db';
import { ensureStorageDirectories } from '@/lib/storage/paths';
import {
  claimNextMediaJob,
  cleanupExpiredAuthRecords,
  cleanupExpiredUploadSessions,
  executeMediaJob,
  recoverStaleJobs,
} from '@/worker/processor';

const POLL_INTERVAL_MS = 2_000;
const HOURLY_SWEEP_INTERVAL_MS = 60 * 60 * 1000; // Hourly stale-lock & expired-chunk check
const DAILY_CLEANUP_INTERVAL_MS = 24 * 60 * 60 * 1000; // Daily 30-day Trash Auto-Purge job

let shuttingDown = false;
let lastHourlySweepAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ensures a daily CLEANUP job is enqueued in `media_jobs` at most once every 24 hours.
 */
async function ensureDailyCleanupJobScheduled(): Promise<void> {
  const cutoff = new Date(Date.now() - DAILY_CLEANUP_INTERVAL_MS);
  const recentOrPending = await prisma.mediaJob.findFirst({
    where: {
      type: 'CLEANUP',
      OR: [
        { status: { in: ['PENDING', 'PROCESSING'] } },
        { status: 'DONE', updatedAt: { gte: cutoff } },
      ],
    },
    select: { id: true },
  });

  if (!recentOrPending) {
    await prisma.mediaJob.create({
      data: {
        mediaId: null,
        type: 'CLEANUP',
        status: 'PENDING',
      },
    });
    console.log('[worker] scheduled daily 30-day Trash CLEANUP job');
  }
}

async function runMaintenanceIfDue(): Promise<void> {
  const now = Date.now();
  if (now - lastHourlySweepAt < HOURLY_SWEEP_INTERVAL_MS) {
    return;
  }
  lastHourlySweepAt = now;

  try {
    const recovered = await recoverStaleJobs();
    const expiredUploads = await cleanupExpiredUploadSessions();
    const authCleanup = await cleanupExpiredAuthRecords();
    await ensureDailyCleanupJobScheduled();
    if (
      recovered > 0 ||
      expiredUploads > 0 ||
      authCleanup.expiredSessions > 0 ||
      authCleanup.expiredRateLimits > 0
    ) {
      console.log(
        `[worker] hourly sweep complete: recoveredJobs=${recovered}, expiredUploads=${expiredUploads}, expiredSessions=${authCleanup.expiredSessions}, expiredRateLimits=${authCleanup.expiredRateLimits}`
      );
    }
  } catch (err) {
    console.error('[worker] maintenance sweep error:', err);
  }
}

async function main(): Promise<void> {
  await ensureStorageDirectories();
  console.log('[worker] Private Media Cloud worker started (concurrency=1)');

  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[worker] received ${signal}, finishing current job before exit…`);
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  while (!shuttingDown) {
    await runMaintenanceIfDue();

    try {
      const job = await claimNextMediaJob();
      if (job) {
        console.log(`[worker] processing job ${job.id} (${job.type}, attempt ${job.attempts})`);
        await executeMediaJob(job);
        console.log(`[worker] finished job ${job.id}`);
        continue;
      }
    } catch (err) {
      console.error('[worker] poll loop error:', err);
    }

    await sleep(POLL_INTERVAL_MS);
  }

  await prisma.$disconnect();
  console.log('[worker] shutdown complete');
}

main().catch(async (err) => {
  console.error('[worker] fatal startup error:', err);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
