'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ArrowLeft, Pencil, Trash2 } from 'lucide-react';
import { AlbumFormModal } from '@/components/album-modal';

interface AlbumDetailHeaderProps {
  album: {
    id: string;
    name: string;
    description: string | null;
    mediaCount: number;
  };
  isReadOnly: boolean;
}

export function AlbumDetailHeader({ album: initialAlbum, isReadOnly }: AlbumDetailHeaderProps) {
  const router = useRouter();
  const [album, setAlbum] = useState(initialAlbum);
  const [editing, setEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const handleDelete = async () => {
    setDeleting(true);
    try {
      const res = await fetch(`/api/albums/${album.id}`, { method: 'DELETE' });
      if (res.ok) {
        router.replace('/albums');
        router.refresh();
      }
    } finally {
      setDeleting(false);
    }
  };

  return (
    <section className="space-y-3 border-b pb-5">
      <Link
        href="/albums"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
      >
        <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
        <span>All Albums</span>
      </Link>

      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="min-w-0 space-y-1">
          <h1 className="truncate text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            {album.name}
          </h1>
          {album.description && (
            <p className="max-w-2xl text-sm text-[var(--text-muted)]">{album.description}</p>
          )}
        </div>

        {!isReadOnly && (
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={() => setEditing(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-xl border bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Edit</span>
            </button>

            {confirmDelete ? (
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={deleting}
                  onClick={handleDelete}
                  className="inline-flex h-8 items-center rounded-xl bg-[var(--danger)] px-3 text-xs font-medium text-white disabled:opacity-60"
                >
                  {deleting ? 'Deleting…' : 'Confirm Delete'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="inline-flex h-8 items-center rounded-xl border px-2.5 text-xs text-[var(--text-muted)]"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 text-xs font-medium text-[var(--danger)] hover:opacity-90"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Delete Album</span>
              </button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <AlbumFormModal
          mode="edit"
          initialAlbum={album}
          onClose={() => setEditing(false)}
          onSaved={(updated) => {
            setAlbum((prev) => ({
              ...prev,
              name: updated.name,
              description: updated.description,
            }));
            setEditing(false);
          }}
        />
      )}
    </section>
  );
}
