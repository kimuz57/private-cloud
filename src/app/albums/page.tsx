import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { isReadOnlyRole } from '@/lib/auth/guards';
import { fetchAccessibleAlbums } from '@/lib/media/queries';
import { AppShell } from '@/components/app-shell';
import { AlbumsClient } from '@/components/albums-client';

export const metadata: Metadata = {
  title: 'Albums',
};

export default async function AlbumsPage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);
  if (!ctx) redirect('/login');

  const albums = await fetchAccessibleAlbums(ctx.user.role);

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <AlbumsClient initialAlbums={albums} isReadOnly={isReadOnlyRole(ctx.user.role)} />
    </AppShell>
  );
}
