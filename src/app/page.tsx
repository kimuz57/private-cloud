import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowRight, ShieldAlert } from 'lucide-react';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { isReadOnlyRole } from '@/lib/auth/guards';
import { fetchAccessibleAlbums, fetchInitialTimelinePage } from '@/lib/media/queries';
import { AppShell } from '@/components/app-shell';
import { TimelineGallery } from '@/components/timeline-gallery';

export default async function HomePage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);

  if (!ctx) {
    redirect('/login');
  }

  const [{ items, totalCount, buckets, timeZone }, albums] = await Promise.all([
    fetchInitialTimelinePage({
      userId: ctx.user.id,
      role: ctx.user.role,
    }),
    fetchAccessibleAlbums(ctx.user.role),
  ]);

  const isReadOnly = isReadOnlyRole(ctx.user.role);
  const needsTotpPrompt = !isReadOnly && !ctx.user.totpEnabled;

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <TimelineGallery
        initialItems={items}
        initialTotalCount={totalCount}
        initialBuckets={buckets}
        initialTimeZone={timeZone}
        initialAlbums={albums}
        isReadOnly={isReadOnly}
        isAdmin={ctx.user.role === 'ADMIN'}
        headerSlot={
          <div className="space-y-4">
            <section className="flex flex-col justify-between gap-2 border-b pb-4 sm:flex-row sm:items-end">
              <div className="space-y-0.5">
                <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
                  Timeline
                </h1>
                <p className="text-sm text-[var(--text-muted)]">
                  Photos and videos sorted chronologically by original capture time.
                </p>
              </div>
            </section>

            {needsTotpPrompt && (
              <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--warning)]/30 bg-[var(--warning-soft)] px-4 py-3 sm:flex-row sm:items-center">
                <div className="flex items-center gap-2.5">
                  <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--warning)]" aria-hidden="true" />
                  <p className="text-xs font-medium text-[var(--warning)]">
                    Two-factor authentication (TOTP) is not enabled yet on your account.
                  </p>
                </div>
                <Link
                  href="/settings/security"
                  className="inline-flex h-7 shrink-0 items-center gap-1 self-start rounded-lg bg-[var(--text-primary)] px-2.5 text-[11px] font-medium text-[var(--bg-surface)] transition-opacity hover:opacity-90 sm:self-auto"
                >
                  <span>Enable 2FA</span>
                  <ArrowRight className="h-3 w-3" aria-hidden="true" />
                </Link>
              </div>
            )}
          </div>
        }
      />
    </AppShell>
  );
}
