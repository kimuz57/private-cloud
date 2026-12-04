import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { getVisibilityScopeWhere, isReadOnlyRole } from '@/lib/auth/guards';
import { fetchAccessibleAlbums, fetchInitialTimelinePage } from '@/lib/media/queries';
import { AppShell } from '@/components/app-shell';
import { TimelineGallery } from '@/components/timeline-gallery';
import { AlbumDetailHeader } from '@/components/album-detail-header';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type PageProps = {
  params: Promise<{ id: string }>;
};

export const metadata: Metadata = {
  title: 'Album',
};

export default async function AlbumDetailPage({ params }: PageProps) {
  const [ctx, theme, { id }] = await Promise.all([
    getCurrentSession(),
    getThemeFromCookies(),
    params,
  ]);

  if (!ctx) redirect('/login');
  if (!UUID_PATTERN.test(id)) notFound();

  const album = await prisma.album.findFirst({
    where: {
      id,
      ...getVisibilityScopeWhere(ctx.user.role),
    },
    select: {
      id: true,
      name: true,
      description: true,
      items: {
        where: { media: { deletedAt: null } },
        select: { mediaId: true },
      },
    },
  });

  if (!album) {
    notFound();
  }

  const [{ items, totalCount, buckets, timeZone }, albums] = await Promise.all([
    fetchInitialTimelinePage({
      userId: ctx.user.id,
      role: ctx.user.role,
      albumId: album.id,
    }),
    fetchAccessibleAlbums(ctx.user.role),
  ]);

  const isReadOnly = isReadOnlyRole(ctx.user.role);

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
        albumId={album.id}
        albumName={album.name}
        headerSlot={
          <AlbumDetailHeader
            album={{
              id: album.id,
              name: album.name,
              description: album.description,
              mediaCount: album.items.length,
            }}
            isReadOnly={isReadOnly}
          />
        }
      />
    </AppShell>
  );
}
