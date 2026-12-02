'use client';

import { useEffect, useState } from 'react';
import { FolderPlus, Loader2, X } from 'lucide-react';
import type { AlbumDTO } from '@/lib/media/types';

interface CreateOrEditAlbumModalProps {
  mode: 'create' | 'edit';
  initialAlbum?: { id: string; name: string; description: string | null } | null;
  selectedMediaIds?: string[];
  onClose: () => void;
  onSaved: (album: AlbumDTO) => void;
}

export function AlbumFormModal({
  mode,
  initialAlbum,
  selectedMediaIds,
  onClose,
  onSaved,
}: CreateOrEditAlbumModalProps) {
  const [name, setName] = useState(initialAlbum?.name ?? '');
  const [description, setDescription] = useState(initialAlbum?.description ?? '');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Enter an album name.');
      return;
    }

    setSubmitting(true);
    try {
      const endpoint = mode === 'create' ? '/api/albums' : `/api/albums/${initialAlbum!.id}`;
      const method = mode === 'create' ? 'POST' : 'PATCH';
      const payload =
        mode === 'create'
          ? {
              name: name.trim(),
              description: description.trim() || null,
              ...(selectedMediaIds?.length ? { mediaIds: selectedMediaIds } : {}),
            }
          : {
              name: name.trim(),
              description: description.trim() || null,
            };

      const res = await fetch(endpoint, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const data = (await res.json().catch(() => ({}))) as {
        album?: AlbumDTO;
        error?: { message?: string };
      };

      if (!res.ok || !data.album) {
        setError(data.error?.message ?? 'Could not save album.');
        return;
      }

      onSaved(data.album);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="album-modal-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      style={{ overscrollBehavior: 'contain' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b pb-3.5">
          <h2 id="album-modal-title" className="text-base font-semibold text-[var(--text-primary)]">
            {mode === 'create'
              ? selectedMediaIds?.length
                ? `New Album (${selectedMediaIds.length} selected)`
                : 'Create New Album'
              : 'Edit Album'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="album-name" className="block text-xs font-medium text-[var(--text-secondary)]">
              Album name
            </label>
            <input
              id="album-name"
              type="text"
              maxLength={120}
              required
              autoFocus
              placeholder="e.g., Tokyo Autumn 2026…"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="album-description"
              className="block text-xs font-medium text-[var(--text-secondary)]"
            >
              Description (optional)
            </label>
            <textarea
              id="album-description"
              rows={2}
              maxLength={500}
              placeholder="Add a short note…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full resize-none rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
            />
          </div>

          {error && (
            <p role="alert" className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
              {error}
            </p>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-9 items-center rounded-xl border px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
            >
              {submitting ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>{mode === 'create' ? 'Create Album' : 'Save Changes'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface AddToAlbumModalProps {
  albums: AlbumDTO[];
  mediaIds: string[];
  onClose: () => void;
  onAdded: (albumId: string, albumName: string) => void;
  onRequestCreateNew: () => void;
}

export function AddToAlbumModal({
  albums,
  mediaIds,
  onClose,
  onAdded,
  onRequestCreateNew,
}: AddToAlbumModalProps) {
  const [busyAlbumId, setBusyAlbumId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const handleSelectAlbum = async (album: AlbumDTO) => {
    setError(null);
    setBusyAlbumId(album.id);
    try {
      const res = await fetch(`/api/albums/${album.id}/media`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? 'Failed to add items to album.');
        return;
      }
      onAdded(album.id, album.name);
    } finally {
      setBusyAlbumId(null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="add-to-album-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
      style={{ overscrollBehavior: 'contain' }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border bg-[var(--bg-surface)] p-6 shadow-2xl">
        <div className="flex items-center justify-between gap-2 border-b pb-3.5">
          <h2 id="add-to-album-title" className="text-base font-semibold text-[var(--text-primary)]">
            Add {mediaIds.length} item{mediaIds.length > 1 ? 's' : ''} to album
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="mt-4 space-y-3">
          <button
            type="button"
            onClick={onRequestCreateNew}
            className="flex w-full items-center gap-3 rounded-xl border border-dashed border-[var(--border-strong)] px-3.5 py-3 text-left text-sm font-medium text-[var(--accent)] transition-colors hover:bg-[var(--accent-soft)]"
          >
            <FolderPlus className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>Create new album with selected items</span>
          </button>

          {error && (
            <p role="alert" className="rounded-xl bg-[var(--danger-soft)] px-3 py-2 text-xs text-[var(--danger)]">
              {error}
            </p>
          )}

          {albums.length === 0 ? (
            <p className="py-4 text-center text-xs text-[var(--text-muted)]">
              No albums yet. Create your first album above.
            </p>
          ) : (
            <ul className="max-h-64 divide-y overflow-y-auto rounded-xl border">
              {albums.map((album) => (
                <li key={album.id}>
                  <button
                    type="button"
                    disabled={busyAlbumId !== null}
                    onClick={() => handleSelectAlbum(album)}
                    className="flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-60"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-[var(--text-primary)]">
                        {album.name}
                      </p>
                      <p className="text-xs text-[var(--text-muted)] tabular-nums">
                        {album.mediaCount} item{album.mediaCount === 1 ? '' : 's'}
                      </p>
                    </div>
                    {busyAlbumId === album.id && (
                      <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" aria-hidden="true" />
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
