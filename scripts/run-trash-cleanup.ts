#!/usr/bin/env tsx
/**
 * One-shot CLI to run 30-day Trash auto-purge and expired upload chunk cleanup immediately.
 * Usage: npm run worker:cleanup
 */

import { prisma } from '../src/lib/db';
import { ensureStorageDirectories } from '../src/lib/storage/paths';
import {
  cleanupExpiredUploadSessions,
  purgeExpiredTrashMedia,
  recoverStaleJobs,
} from '../src/worker/processor';

async function main() {
  await ensureStorageDirectories();
  const recoveredJobs = await recoverStaleJobs();
  const expiredUploads = await cleanupExpiredUploadSessions();
  const purgedTrash = await purgeExpiredTrashMedia();

  console.log(
    JSON.stringify(
      {
        status: 'ok',
        recoveredJobs,
        expiredUploads,
        purgedTrash,
        ranAt: new Date().toISOString(),
      },
      null,
      2
    )
  );
}

main()
  .catch((err) => {
    console.error('[worker:cleanup] failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
