'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { FolderHeart, FolderPlus, Pencil, Trash2 } from 'lucide-react';
import type { AlbumDTO } from '@/lib/media/types';
import { AlbumFormModal } from '@/components/album-modal';

interface AlbumsClientProps {
  initialAlbums: AlbumDTO[];
  isReadOnly: boolean;
}

export function AlbumsClient({ initialAlbums, isReadOnly }: AlbumsClientProps) {
  const router = useRouter();
  const [albums, setAlbums] = useState<AlbumDTO[]>(initialAlbums);
  const [creating, setCreating] = useState(false);
  const [editingAlbum, setEditingAlbum] = useState<AlbumDTO | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);

  const handleDelete = async (albumId: string) => {
    setBusyDeleteId(albumId);
    try {
      const res = await fetch(`/api/albums/${albumId}`, { method: 'DELETE' });
      if (res.ok) {
        setAlbums((prev) => prev.filter((a) => a.id !== albumId));
        setConfirmDeleteId(null);
      }
    } finally {
      setBusyDeleteId(null);
    }
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col justify-between gap-4 border-b pb-5 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            Albums
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Create curated albums, upload directly into an album, or group items from your Timeline.
          </p>
        </div>

        {!isReadOnly && (
          <button
            type="button"
            onClick={() => setCreating(true)}
            className="inline-flex h-9 items-center gap-2 self-start rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-hover)] sm:self-auto"
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>New Album</span>
          </button>
        )}
      </section>

      {albums.length === 0 ? (
        <section className="rounded-2xl border border-dashed bg-[var(--bg-surface)] px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <FolderHeart className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">No albums yet</h2>
          <p className="mx-auto mt-1.5 max-w-sm text-sm text-[var(--text-muted)]">
            {isReadOnly
              ? 'No curated DEMO albums are available yet.'
              : 'Create an album first to upload photos directly into it, or multi-select items on your Timeline.'}
          </p>
          {!isReadOnly && (
            <button
              type="button"
              onClick={() => setCreating(true)}
              className="mt-5 inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
              <span>Create First Album</span>
            </button>
          )}
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {albums.map((album) => (
            <article
              key={album.id}
              className="group flex flex-col overflow-hidden rounded-2xl border bg-[var(--bg-surface)] transition-shadow hover:shadow-md"
            >
              <Link
                href={`/albums/${album.id}`}
                draggable={false}
                onDragStart={(e) => e.preventDefault()}
                className="no-native-drag relative block aspect-[4/3] overflow-hidden bg-[var(--bg-elevated)]"
              >
                {album.coverMediaId ? (
                  /* eslint-disable-next-line @next/next/no-img-element */
                  <img
                    src={`/api/media/${album.coverMediaId}/thumb`}
                    alt={`${album.name} cover`}
                    loading="lazy"
                    draggable={false}
                    width={400}
                    height={300}
                    className="no-native-drag pointer-events-none h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                  />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                    <FolderHeart className="h-8 w-8 opacity-50" aria-hidden="true" />
                  </div>
                )}
              </Link>

              <div className="flex flex-1 flex-col justify-between gap-3 p-4">
                <div className="min-w-0">
                  <Link
                    href={`/albums/${album.id}`}
                    className="block truncate text-sm font-semibold text-[var(--text-primary)] hover:text-[var(--accent)]"
                  >
                    {album.name}
                  </Link>
                  {album.description && (
                    <p className="mt-0.5 line-clamp-2 text-xs text-[var(--text-muted)]">
                      {album.description}
                    </p>
                  )}
                </div>

                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="text-xs text-[var(--text-muted)] tabular-nums">
                    {album.mediaCount} item{album.mediaCount === 1 ? '' : 's'}
                  </span>

                  {!isReadOnly && (
                    <div className="flex items-center gap-1">
                      {confirmDeleteId === album.id ? (
                        <>
                          <button
                            type="button"
                            disabled={busyDeleteId === album.id}
                            onClick={() => handleDelete(album.id)}
                            className="rounded-lg bg-[var(--danger)] px-2 py-1 text-[11px] font-medium text-white disabled:opacity-60"
                          >
                            Delete
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-lg border px-2 py-1 text-[11px] text-[var(--text-muted)]"
                          >
                            Cancel
                          </button>
                        </>
                      ) : (
                        <>
                          <button
                            type="button"
                            onClick={() => setEditingAlbum(album)}
                            aria-label={`Edit ${album.name}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                          >
                            <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(album.id)}
                            aria-label={`Delete ${album.name}`}
                            className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </article>
          ))}
        </div>
      )}

      {creating && (
        <AlbumFormModal
          mode="create"
          onClose={() => setCreating(false)}
          onSaved={(created) => {
            setAlbums((prev) => [created, ...prev]);
            setCreating(false);
            router.push(`/albums/${created.id}`);
          }}
        />
      )}

      {editingAlbum && (
        <AlbumFormModal
          mode="edit"
          initialAlbum={editingAlbum}
          onClose={() => setEditingAlbum(null)}
          onSaved={(updated) => {
            setAlbums((prev) =>
              prev.map((a) =>
                a.id === updated.id
                  ? { ...a, name: updated.name, description: updated.description }
                  : a
              )
            );
            setEditingAlbum(null);
          }}
        />
      )}
    </div>
  );
}
