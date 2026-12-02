import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { ShieldAlert } from 'lucide-react';
import { prisma } from '@/lib/db';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { getVisibilityScopeWhere, isReadOnlyRole } from '@/lib/auth/guards';
import { computeTrashRetention, type TrashedMediaDTO } from '@/lib/media/trash';
import { AppShell } from '@/components/app-shell';
import { TrashClient } from '@/components/trash-client';

export const metadata: Metadata = {
  title: 'Trash',
};

export default async function TrashPage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);
  if (!ctx) redirect('/login');

  if (isReadOnlyRole(ctx.user.role)) {
    return (
      <AppShell user={ctx.user} initialTheme={theme}>
        <section className="mx-auto max-w-lg rounded-2xl border bg-[var(--bg-surface)] p-8 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--warning-soft)] text-[var(--warning)]">
            <ShieldAlert className="h-5 w-5" aria-hidden="true" />
          </div>
          <h1 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">
            Trash Unavailable in Demo Mode
          </h1>
          <p className="mt-1.5 text-sm text-[var(--text-muted)]">
            Portfolio DEMO accounts are strictly read-only and cannot view, restore, or permanently
            delete trashed media.
          </p>
        </section>
      </AppShell>
    );
  }

  const rows = await prisma.media.findMany({
    where: {
      ...getVisibilityScopeWhere(ctx.user.role),
      deletedAt: { not: null },
    },
    orderBy: { deletedAt: 'desc' },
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
      deletedAt: true,
      thumbKey: true,
    },
  });

  const now = new Date();
  let totalBytes = BigInt(0);
  const items: TrashedMediaDTO[] = rows.map((row) => {
    totalBytes += row.sizeBytes;
    const deletedAt = row.deletedAt!;
    const retention = computeTrashRetention(deletedAt, now);

    return {
      id: row.id,
      visibilityScope: row.visibilityScope,
      type: row.type,
      mimeType: row.mimeType,
      originalName: row.originalName,
      sizeBytes: row.sizeBytes.toString(),
      width: row.width,
      height: row.height,
      durationSec: row.durationSec,
      takenAt: row.takenAt.toISOString(),
      deletedAt: deletedAt.toISOString(),
      expiresAt: retention.expiresAt.toISOString(),
      daysRemaining: retention.daysRemaining,
      hasThumb: Boolean(row.thumbKey),
    };
  });

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <TrashClient initialItems={items} initialTotalBytes={totalBytes.toString()} />
    </AppShell>
  );
}
