import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { FolderHeart } from 'lucide-react';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { AppShell } from '@/components/app-shell';

export const metadata: Metadata = {
  title: 'Albums',
};

export default async function AlbumsPlaceholderPage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);
  if (!ctx) redirect('/login');

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <div className="rounded-2xl border bg-[var(--bg-surface)] p-10 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
          <FolderHeart className="h-5 w-5" aria-hidden="true" />
        </div>
        <h1 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">Albums</h1>
        <p className="mt-1 text-sm text-[var(--text-muted)]">
          Album management, multi-select organization, and direct album uploads will be implemented
          in Phase 4.
        </p>
      </div>
    </AppShell>
  );
}
