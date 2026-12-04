'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowUpNarrowWide,
  Check,
  CheckSquare,
  Film,
  FolderMinus,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Loader2,
  Play,
  Plus,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  formatDuration,
  groupMediaByDate,
  type AlbumDTO,
  type MediaItemDTO,
} from '@/lib/media/types';
import { UploadManager } from '@/components/upload-manager';
import { MediaLightbox } from '@/components/media-lightbox';
import { AddToAlbumModal, AlbumFormModal } from '@/components/album-modal';

type MediaFilter = 'ALL' | 'IMAGE' | 'VIDEO' | 'FAVORITES';
type SortOrder = 'desc' | 'asc';

interface TimelineGalleryProps {
  initialItems: MediaItemDTO[];
  initialNextCursor: string | null;
  initialAlbums: AlbumDTO[];
  isReadOnly: boolean;
  isAdmin?: boolean;
  albumId?: string | null;
  albumName?: string | null;
  headerSlot?: React.ReactNode;
}

export function TimelineGallery({
  initialItems,
  initialNextCursor,
  initialAlbums,
  isReadOnly,
  isAdmin = false,
  albumId = null,
  albumName = null,
  headerSlot,
}: TimelineGalleryProps) {
  const [items, setItems] = useState<MediaItemDTO[]>(initialItems);
  const [nextCursor, setNextCursor] = useState<string | null>(initialNextCursor);
  const [albums, setAlbums] = useState<AlbumDTO[]>(initialAlbums);

  const [filter, setFilter] = useState<MediaFilter>('ALL');
  const [sort, setSort] = useState<SortOrder>('desc');
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);

  // Selection & modals
  const [selectMode, setSelectMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);
  const [modalState, setModalState] = useState<
    | null
    | { type: 'addToAlbum'; mediaIds: string[] }
    | { type: 'createAlbum'; mediaIds: string[] }
  >(null);
  const [confirmBatchTrash, setConfirmBatchTrash] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const uploadTriggerRef = useRef<(() => void) | null>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const isInitialMountRef = useRef(true);

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3000);
  }, []);

  const buildFeedUrl = useCallback(
    (cursor?: string | null) => {
      const params = new URLSearchParams();
      params.set('sort', sort);
      params.set('limit', '48');
      if (filter === 'IMAGE' || filter === 'VIDEO') {
        params.set('type', filter);
      } else {
        params.set('type', 'ALL');
      }
      if (filter === 'FAVORITES') {
        params.set('favoritesOnly', 'true');
      }
      if (albumId) {
        params.set('albumId', albumId);
      }
      if (cursor) {
        params.set('cursor', cursor);
      }
      return `/api/media?${params.toString()}`;
    },
    [albumId, filter, sort]
  );

  // Refetch from start whenever filter or sort changes
  useEffect(() => {
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      return;
    }

    let cancelled = false;
    setLoadingFeed(true);
    setSelectedIds(new Set());
    setConfirmBatchTrash(false);

    fetch(buildFeedUrl(null))
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { items?: MediaItemDTO[]; nextCursor?: string | null } | null) => {
        if (!cancelled && data?.items) {
          setItems(data.items);
          setNextCursor(data.nextCursor ?? null);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingFeed(false);
      });

    return () => {
      cancelled = true;
    };
  }, [buildFeedUrl]);

  const loadMore = useCallback(async () => {
    if (!nextCursor || loadingMore || loadingFeed) return;
    setLoadingMore(true);
    try {
      const res = await fetch(buildFeedUrl(nextCursor));
      if (!res.ok) return;
      const data = (await res.json()) as { items?: MediaItemDTO[]; nextCursor?: string | null };
      if (data.items) {
        setItems((prev) => {
          const seen = new Set(prev.map((p) => p.id));
          const uniqueNew = data.items!.filter((item) => !seen.has(item.id));
          return [...prev, ...uniqueNew];
        });
        setNextCursor(data.nextCursor ?? null);
      }
    } finally {
      setLoadingMore(false);
    }
  }, [buildFeedUrl, loadingFeed, loadingMore, nextCursor]);

  // Infinite scroll sentinel via IntersectionObserver
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !nextCursor) return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting) {
          void loadMore();
        }
      },
      { rootMargin: '400px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [loadMore, nextCursor]);

  // Gently poll when any visible video is still transcoding in the background worker
  const hasPendingVideos = useMemo(
    () =>
      items.some(
        (item) =>
          item.type === 'VIDEO' &&
          (item.transcodeStatus === 'PENDING' || item.transcodeStatus === 'PROCESSING')
      ),
    [items]
  );

  useEffect(() => {
    if (!hasPendingVideos) return;
    const timer = setInterval(async () => {
      try {
        const res = await fetch(buildFeedUrl(null));
        if (!res.ok) return;
        const data = (await res.json()) as { items?: MediaItemDTO[] };
        if (!data.items) return;
        const freshMap = new Map(data.items.map((m) => [m.id, m]));
        setItems((prev) => prev.map((old) => freshMap.get(old.id) ?? old));
      } catch {
        // Ignore transient poll errors
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [buildFeedUrl, hasPendingVideos]);

  const handleMediaUploaded = useCallback(
    (uploaded: MediaItemDTO, duplicate: boolean) => {
      if (filter === 'IMAGE' && uploaded.type !== 'IMAGE') return;
      if (filter === 'VIDEO' && uploaded.type !== 'VIDEO') return;
      if (filter === 'FAVORITES') return;

      setItems((prev) => {
        const withoutDup = prev.filter((item) => item.id !== uploaded.id);
        const merged = [uploaded, ...withoutDup];
        merged.sort((a, b) => {
          const diff = new Date(a.takenAt).getTime() - new Date(b.takenAt).getTime();
          return sort === 'desc' ? -diff : diff;
        });
        return merged;
      });

      if (duplicate) {
        showToast('Duplicate skipped — linked existing item.');
      }
    },
    [filter, showToast, sort]
  );

  const toggleSelection = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectMode(false);
    setConfirmBatchTrash(false);
  };

  const handleToggleFavorite = useCallback(
    async (mediaId: string, nextValue: boolean) => {
      if (isReadOnly) return;

      // Optimistic UI update
      setItems((prev) => {
        const updated = prev.map((item) =>
          item.id === mediaId ? { ...item, isFavorite: nextValue } : item
        );
        return filter === 'FAVORITES' && !nextValue
          ? updated.filter((item) => item.id !== mediaId)
          : updated;
      });

      const res = await fetch(`/api/media/${mediaId}/favorite`, {
        method: nextValue ? 'POST' : 'DELETE',
      });

      if (!res.ok) {
        // Roll back on failure
        setItems((prev) =>
          prev.map((item) =>
            item.id === mediaId ? { ...item, isFavorite: !nextValue } : item
          )
        );
        showToast('Could not update favorite.');
      }
    },
    [filter, isReadOnly, showToast]
  );

  const handleTrashSingle = useCallback(
    async (mediaId: string) => {
      const res = await fetch(`/api/media/${mediaId}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('Failed to move item to trash.');
        return;
      }

      setItems((prev) => {
        const next = prev.filter((item) => item.id !== mediaId);
        setLightboxIndex((curr) => {
          if (curr === null) return null;
          if (next.length === 0) return null;
          return Math.min(curr, next.length - 1);
        });
        return next;
      });
      showToast('Moved to Trash (recoverable for 30 days).');
    },
    [showToast]
  );

  const handleBatchTrash = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await fetch('/api/media/batch-trash', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds: ids }),
      });
      if (!res.ok) {
        showToast('Failed to move selected items to trash.');
        return;
      }
      const idSet = new Set(ids);
      setItems((prev) => prev.filter((item) => !idSet.has(item.id)));
      clearSelection();
      showToast(`Moved ${ids.length} item${ids.length > 1 ? 's' : ''} to Trash.`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleRemoveFromCurrentAlbum = async () => {
    if (!albumId) return;
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setBatchBusy(true);
    try {
      const res = await fetch(`/api/albums/${albumId}/media`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mediaIds: ids }),
      });
      if (!res.ok) {
        showToast('Failed to remove items from album.');
        return;
      }
      const idSet = new Set(ids);
      setItems((prev) => prev.filter((item) => !idSet.has(item.id)));
      clearSelection();
      showToast(`Removed ${ids.length} item${ids.length > 1 ? 's' : ''} from album.`);
    } finally {
      setBatchBusy(false);
    }
  };

  const handleSetAlbumCover = useCallback(
    async (mediaId: string) => {
      if (!albumId) return;
      const res = await fetch(`/api/albums/${albumId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverMediaId: mediaId }),
      });
      if (!res.ok) {
        showToast('Could not update album cover.');
      }
    },
    [albumId, showToast]
  );

  const handleChangeVisibilityScope = useCallback(
    async (mediaId: string, scope: 'PRIVATE' | 'DEMO') => {
      if (!isAdmin) return;
      const res = await fetch(`/api/media/${mediaId}/scope`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ visibilityScope: scope }),
      });
      if (!res.ok) {
        showToast('Could not change visibility scope.');
        return;
      }
      setItems((prev) =>
        prev.map((item) =>
          item.id === mediaId ? { ...item, visibilityScope: scope } : item
        )
      );
      showToast(`Visibility set to ${scope}.`);
    },
    [isAdmin, showToast]
  );

  const dateGroups = useMemo(() => groupMediaByDate(items), [items]);
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    items.forEach((item, idx) => map.set(item.id, idx));
    return map;
  }, [items]);

  const selectedArray = Array.from(selectedIds);
  const showSelectionBar = selectedArray.length > 0;

  return (
    <div className="space-y-6">
      {headerSlot}

      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-18 left-1/2 z-40 -translate-x-1/2 rounded-full border bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-surface)] shadow-lg"
        >
          {toast}
        </div>
      )}

      {/* Gallery Filter, Sort & Upload Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          role="tablist"
          aria-label="Filter media"
          className="inline-flex flex-wrap items-center gap-1 rounded-xl border bg-[var(--bg-surface)] p-1"
        >
          {(
            [
              { id: 'ALL', label: 'All', Icon: null },
              { id: 'IMAGE', label: 'Photos', Icon: ImageIcon },
              { id: 'VIDEO', label: 'Videos', Icon: Film },
              { id: 'FAVORITES', label: 'Favorites', Icon: Heart },
            ] as const
          ).map(({ id, label, Icon }) => {
            const active = filter === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setFilter(id)}
                className={`inline-flex h-8 items-center gap-1.5 rounded-lg px-3 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-[var(--text-primary)] text-[var(--bg-surface)]'
                    : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
                }`}
              >
                {Icon && (
                  <Icon
                    className={`h-3.5 w-3.5 ${
                      id === 'FAVORITES' && active ? 'fill-current' : ''
                    }`}
                    aria-hidden="true"
                  />
                )}
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSort((prev) => (prev === 'desc' ? 'asc' : 'desc'))}
            aria-label={`Sort by date taken (${sort === 'desc' ? 'newest first' : 'oldest first'})`}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl border bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            {sort === 'desc' ? (
              <ArrowDownWideNarrow className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ArrowUpNarrowWide className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{sort === 'desc' ? 'Newest' : 'Oldest'}</span>
          </button>

          {!isReadOnly && items.length > 0 && (
            <button
              type="button"
              onClick={() => {
                if (selectMode) {
                  clearSelection();
                } else {
                  setSelectMode(true);
                }
              }}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium transition-colors ${
                selectMode
                  ? 'border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]'
                  : 'bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]'
              }`}
            >
              <CheckSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{selectMode ? 'Done' : 'Select'}</span>
            </button>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={() => uploadTriggerRef.current?.()}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3.5 text-xs font-medium text-white shadow-xs transition-colors hover:bg-[var(--accent-hover)]"
            >
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{albumId ? 'Upload to Album' : 'Upload'}</span>
            </button>
          )}
        </div>
      </div>

      {/* Main Content Area */}
      {loadingFeed ? (
        <div className="flex items-center justify-center py-24 text-sm text-[var(--text-muted)]">
          <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
          <span>Loading library…</span>
        </div>
      ) : items.length === 0 ? (
        <section className="rounded-2xl border border-dashed bg-[var(--bg-surface)] px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            {filter === 'FAVORITES' ? (
              <Heart className="h-6 w-6" aria-hidden="true" />
            ) : filter === 'VIDEO' ? (
              <Film className="h-6 w-6" aria-hidden="true" />
            ) : (
              <ImageIcon className="h-6 w-6" aria-hidden="true" />
            )}
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
            {filter === 'FAVORITES'
              ? 'No favorited items yet'
              : albumId
                ? 'This album is empty'
                : 'Your private library is empty'}
          </h2>
          <p className="mx-auto mt-1.5 max-w-sm text-sm text-[var(--text-muted)]">
            {filter === 'FAVORITES'
              ? 'Click the heart icon on any photo or video to collect your favorite moments here.'
              : isReadOnly
                ? 'No media items are published in the DEMO scope yet.'
                : 'Drag and drop photos or videos anywhere on this page, or click Upload to get started.'}
          </p>
          {!isReadOnly && filter !== 'FAVORITES' && (
            <button
              type="button"
              onClick={() => uploadTriggerRef.current?.()}
              className="mt-5 inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white transition-colors hover:bg-[var(--accent-hover)]"
            >
              <Upload className="h-4 w-4" aria-hidden="true" />
              <span>Upload Photos &amp; Videos</span>
            </button>
          )}
        </section>
      ) : (
        <div className="space-y-8">
          {dateGroups.map((group) => (
            <section key={group.dateKey} aria-label={group.label} className="space-y-2.5">
              <div className="flex items-baseline justify-between gap-2">
                <h2 className="text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                  {group.label}
                </h2>
                <span className="text-xs text-[var(--text-muted)] tabular-nums">
                  {group.items.length} item{group.items.length === 1 ? '' : 's'}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-4 sm:gap-2 md:grid-cols-5 lg:grid-cols-6">
                {group.items.map((item) => {
                  const isSelected = selectedIds.has(item.id);
                  const flatIndex = indexById.get(item.id) ?? 0;

                  return (
                    <div
                      key={item.id}
                      className={`group relative aspect-square overflow-hidden rounded-xl bg-[var(--bg-elevated)] transition-transform ${
                        isSelected ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]' : ''
                      }`}
                    >
                      <button
                        type="button"
                        draggable={false}
                        onDragStart={(e) => e.preventDefault()}
                        onClick={() => {
                          if (selectMode || selectedIds.size > 0) {
                            toggleSelection(item.id);
                          } else {
                            setLightboxIndex(flatIndex);
                          }
                        }}
                        aria-label={`Open ${item.originalName}`}
                        className="no-native-drag block h-full w-full text-left"
                      >
                        {item.hasThumb ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img
                            src={`/api/media/${item.id}/thumb`}
                            alt={item.originalName}
                            loading="lazy"
                            draggable={false}
                            width={400}
                            height={400}
                            className={`no-native-drag pointer-events-none h-full w-full object-cover transition-transform duration-300 ${
                              isSelected ? 'scale-95 rounded-lg' : 'group-hover:scale-[1.03]'
                            }`}
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 p-2 text-center text-[var(--text-muted)]">
                            {item.transcodeStatus === 'FAILED' ? (
                              <Film className="h-5 w-5 text-[var(--danger)]" aria-hidden="true" />
                            ) : (
                              <Loader2 className="h-5 w-5 animate-spin text-[var(--accent)]" aria-hidden="true" />
                            )}
                            <span className="text-[10px] font-medium">
                              {item.transcodeStatus === 'FAILED' ? 'Preview failed' : 'Processing…'}
                            </span>
                          </div>
                        )}
                      </button>

                      {/* Selection Checkbox (Top-Left) */}
                      {!isReadOnly && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (!selectMode) setSelectMode(true);
                            toggleSelection(item.id);
                          }}
                          aria-label={isSelected ? 'Deselect item' : 'Select item'}
                          aria-pressed={isSelected}
                          className={`absolute top-2 left-2 inline-flex h-6 w-6 items-center justify-center rounded-full border transition-opacity ${
                            isSelected
                              ? 'border-[var(--accent)] bg-[var(--accent)] text-white opacity-100'
                              : selectMode
                                ? 'border-white/80 bg-black/40 text-transparent opacity-100'
                                : 'border-white/80 bg-black/40 text-transparent opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                          }`}
                        >
                          <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      )}

                      {/* Favorite Heart Button (Top-Right) */}
                      {!isReadOnly && !selectMode && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleFavorite(item.id, !item.isFavorite);
                          }}
                          aria-label={item.isFavorite ? 'Remove favorite' : 'Favorite item'}
                          className={`absolute top-2 right-2 inline-flex h-7 w-7 items-center justify-center rounded-full bg-black/45 backdrop-blur-xs transition-opacity ${
                            item.isFavorite
                              ? 'opacity-100'
                              : 'opacity-0 group-hover:opacity-100 focus-visible:opacity-100'
                          }`}
                        >
                          <Heart
                            className={`h-3.5 w-3.5 ${
                              item.isFavorite ? 'fill-rose-500 text-rose-500' : 'text-white'
                            }`}
                            aria-hidden="true"
                          />
                        </button>
                      )}

                      {/* Video Duration / Processing Pill (Bottom-Right) */}
                      {item.type === 'VIDEO' && (
                        <span className="pointer-events-none absolute right-2 bottom-2 inline-flex items-center gap-1 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] font-medium text-white tabular-nums backdrop-blur-xs">
                          <Play className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                          <span>
                            {item.hasPreview
                              ? formatDuration(item.durationSec)
                              : item.transcodeStatus === 'FAILED'
                                ? 'Original only'
                                : 'Processing…'}
                          </span>
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </section>
          ))}

          {/* Infinite Scroll Sentinel */}
          <div ref={sentinelRef} className="flex justify-center py-4">
            {loadingMore ? (
              <div className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)]">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Loading more…</span>
              </div>
            ) : nextCursor ? (
              <button
                type="button"
                onClick={() => void loadMore()}
                className="inline-flex h-9 items-center rounded-xl border bg-[var(--bg-surface)] px-4 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              >
                Load more
              </button>
            ) : null}
          </div>
        </div>
      )}

      {/* Floating Multi-Select Action Bar */}
      {showSelectionBar && !isReadOnly && (
        <div
          role="region"
          aria-label="Selection actions"
          className="fixed bottom-20 left-1/2 z-40 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-2 rounded-2xl border bg-[var(--bg-surface)]/95 px-4 py-2.5 shadow-2xl backdrop-blur-md md:bottom-6"
        >
          <span className="text-xs font-semibold text-[var(--text-primary)] tabular-nums">
            {selectedArray.length} selected
          </span>

          <div className="h-4 w-px bg-[var(--border-subtle)]" aria-hidden="true" />

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => setModalState({ type: 'createAlbum', mediaIds: selectedArray })}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--accent)] px-3 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New Album</span>
          </button>

          <button
            type="button"
            disabled={batchBusy}
            onClick={() => setModalState({ type: 'addToAlbum', mediaIds: selectedArray })}
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-60"
          >
            <FolderPlus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Add to Album</span>
          </button>

          {albumId && (
            <button
              type="button"
              disabled={batchBusy}
              onClick={handleRemoveFromCurrentAlbum}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-[var(--bg-canvas)] px-3 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)] disabled:opacity-60"
            >
              <FolderMinus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Remove</span>
            </button>
          )}

          {confirmBatchTrash ? (
            <button
              type="button"
              disabled={batchBusy}
              onClick={handleBatchTrash}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-[var(--danger)] px-3 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
            >
              {batchBusy ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Confirm Trash</span>
            </button>
          ) : (
            <button
              type="button"
              disabled={batchBusy}
              onClick={() => setConfirmBatchTrash(true)}
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 text-xs font-medium text-[var(--danger)] hover:opacity-90 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Trash</span>
            </button>
          )}

          <button
            type="button"
            onClick={clearSelection}
            aria-label="Clear selection"
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Drag & Drop + Chunked Upload Drawer */}
      <UploadManager
        enabled={!isReadOnly}
        targetAlbumId={albumId}
        targetAlbumName={albumName}
        onMediaUploaded={handleMediaUploaded}
        registerTrigger={(fn) => {
          uploadTriggerRef.current = fn;
        }}
      />

      {/* Lightbox Viewer */}
      {lightboxIndex !== null && (
        <MediaLightbox
          items={items}
          activeIndex={lightboxIndex}
          isReadOnly={isReadOnly}
          isAdmin={isAdmin}
          currentAlbumId={albumId}
          onClose={() => setLightboxIndex(null)}
          onNavigate={setLightboxIndex}
          onToggleFavorite={handleToggleFavorite}
          onAddToAlbum={(mediaId) => setModalState({ type: 'addToAlbum', mediaIds: [mediaId] })}
          onTrashItem={handleTrashSingle}
          onSetAlbumCover={albumId ? handleSetAlbumCover : undefined}
          onChangeVisibilityScope={isAdmin ? handleChangeVisibilityScope : undefined}
        />
      )}

      {/* Add to Existing Album Modal */}
      {modalState?.type === 'addToAlbum' && (
        <AddToAlbumModal
          albums={albums}
          mediaIds={modalState.mediaIds}
          onClose={() => setModalState(null)}
          onAdded={(_albumId, targetName) => {
            setModalState(null);
            clearSelection();
            showToast(`Added to "${targetName}".`);
          }}
          onRequestCreateNew={() =>
            setModalState({ type: 'createAlbum', mediaIds: modalState.mediaIds })
          }
        />
      )}

      {/* Create New Album Modal */}
      {modalState?.type === 'createAlbum' && (
        <AlbumFormModal
          mode="create"
          selectedMediaIds={modalState.mediaIds}
          onClose={() => setModalState(null)}
          onSaved={(created) => {
            setAlbums((prev) => [created, ...prev]);
            setModalState(null);
            clearSelection();
            showToast(`Created album "${created.name}".`);
          }}
        />
      )}
    </div>
  );
}
