import { prisma } from '@/lib/db';
import { ensureStorageDirectories } from '@/lib/storage/paths';
import {
  claimNextMediaJob,
  cleanupExpiredUploadSessions,
  executeMediaJob,
  purgeExpiredTrashMedia,
  recoverStaleJobs,
} from '@/worker/processor';

const POLL_INTERVAL_MS = 2_000;
const MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000; // Hourly expired-upload & daily trash sweep

let shuttingDown = false;
let lastMaintenanceAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function runMaintenanceIfDue(): Promise<void> {
  const now = Date.now();
  if (now - lastMaintenanceAt < MAINTENANCE_INTERVAL_MS) {
    return;
  }
  lastMaintenanceAt = now;

  try {
    const recovered = await recoverStaleJobs();
    const expiredUploads = await cleanupExpiredUploadSessions();
    const purgedMedia = await purgeExpiredTrashMedia();
    if (recovered > 0 || expiredUploads > 0 || purgedMedia > 0) {
      console.log(
        `[worker] maintenance complete: recoveredJobs=${recovered}, expiredUploads=${expiredUploads}, purgedTrash=${purgedMedia}`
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
        // Immediately loop to pick up next queued job without idle sleep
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
