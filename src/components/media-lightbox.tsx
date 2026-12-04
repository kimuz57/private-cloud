'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  FolderPlus,
  Heart,
  Image as ImageIcon,
  Info,
  Loader2,
  Maximize2,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  formatBytes,
  formatDuration,
  formatShutterSpeed,
  type MediaDetailDTO,
  type MediaItemDTO,
} from '@/lib/media/types';

interface MediaLightboxProps {
  activeItem: MediaItemDTO | null;
  activeIndex: number;
  totalCount: number;
  isReadOnly: boolean;
  isAdmin?: boolean;
  currentAlbumId?: string | null;
  onClose: () => void;
  onNavigate: (nextIndex: number) => void;
  onToggleFavorite: (mediaId: string, nextValue: boolean) => Promise<void>;
  onAddToAlbum: (mediaId: string) => void;
  onTrashItem: (mediaId: string) => Promise<void>;
  onSetAlbumCover?: (mediaId: string) => Promise<void>;
  onChangeVisibilityScope?: (mediaId: string, scope: 'PRIVATE' | 'DEMO') => Promise<void>;
}

function formatFullDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'full',
      timeStyle: 'medium',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function MediaLightbox({
  activeItem,
  activeIndex,
  totalCount,
  isReadOnly,
  isAdmin = false,
  currentAlbumId,
  onClose,
  onNavigate,
  onToggleFavorite,
  onAddToAlbum,
  onTrashItem,
  onSetAlbumCover,
  onChangeVisibilityScope,
}: MediaLightboxProps) {
  const item = activeItem;
  const [showOriginal, setShowOriginal] = useState(false);
  const [showInfo, setShowInfo] = useState(false);
  const [detail, setDetail] = useState<MediaDetailDTO | null>(null);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [confirmTrash, setConfirmTrash] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [coverFeedback, setCoverFeedback] = useState<string | null>(null);

  const hasPrev = activeIndex > 0;
  const hasNext = activeIndex < totalCount - 1;

  // Reset per-item viewer toggles when navigating between items
  useEffect(() => {
    setShowOriginal(false);
    setConfirmTrash(false);
    setDetail(null);
    setCoverFeedback(null);
  }, [item?.id]);

  // Fetch rich EXIF / album membership metadata only when Info panel is open
  useEffect(() => {
    if (!showInfo || !item) return;
    let cancelled = false;
    setLoadingDetail(true);

    fetch(`/api/media/${item.id}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { media?: MediaDetailDTO } | null) => {
        if (!cancelled && data?.media) {
          setDetail(data.media);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });

    return () => {
      cancelled = true;
    };
  }, [showInfo, item]);

  const handleFavoriteClick = useCallback(async () => {
    if (!item || isReadOnly || busyAction === 'favorite') return;
    setBusyAction('favorite');
    try {
      await onToggleFavorite(item.id, !item.isFavorite);
    } finally {
      setBusyAction(null);
    }
  }, [busyAction, isReadOnly, item, onToggleFavorite]);

  // Keyboard shortcuts: Escape, Left/Right, I (info), F (favorite)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowLeft' && hasPrev) {
        onNavigate(activeIndex - 1);
      } else if (e.key === 'ArrowRight' && hasNext) {
        onNavigate(activeIndex + 1);
      } else if (e.key.toLowerCase() === 'i') {
        setShowInfo((prev) => !prev);
      } else if (e.key.toLowerCase() === 'f' && !isReadOnly) {
        void handleFavoriteClick();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeIndex, handleFavoriteClick, hasNext, hasPrev, isReadOnly, onClose, onNavigate]);

  if (!item) {
    if (totalCount <= 0 || activeIndex < 0 || activeIndex >= totalCount) {
      return null;
    }
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Loading media item"
        className="fixed inset-0 z-50 flex flex-col bg-zinc-950/96 text-zinc-100 backdrop-blur-md"
        style={{ overscrollBehavior: 'contain' }}
      >
        <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-zinc-800/80 px-3 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close viewer"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <X className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-zinc-300">Loading item…</p>
              <p className="text-[11px] text-zinc-400 tabular-nums">
                {activeIndex + 1} / {totalCount}
              </p>
            </div>
          </div>
        </header>
        <div className="relative flex flex-1 items-center justify-center p-4">
          {hasPrev && (
            <button
              type="button"
              onClick={() => onNavigate(activeIndex - 1)}
              aria-label="Previous item"
              className="absolute left-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-zinc-900/80 text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <ChevronLeft className="h-6 w-6" aria-hidden="true" />
            </button>
          )}
          {hasNext && (
            <button
              type="button"
              onClick={() => onNavigate(activeIndex + 1)}
              aria-label="Next item"
              className="absolute right-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-zinc-900/80 text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <ChevronRight className="h-6 w-6" aria-hidden="true" />
            </button>
          )}
          <div className="flex items-center gap-2 text-sm text-zinc-400">
            <Loader2 className="h-5 w-5 animate-spin" aria-hidden="true" />
            <span>Loading window…</span>
          </div>
        </div>
      </div>
    );
  }

  const handleConfirmTrash = async () => {
    if (isReadOnly) return;
    setBusyAction('trash');
    try {
      await onTrashItem(item.id);
    } finally {
      setBusyAction(null);
      setConfirmTrash(false);
    }
  };

  const handleSetCover = async () => {
    if (!onSetAlbumCover || isReadOnly) return;
    setBusyAction('cover');
    try {
      await onSetAlbumCover(item.id);
      setCoverFeedback('Set as album cover');
      setTimeout(() => setCoverFeedback(null), 2200);
    } finally {
      setBusyAction(null);
    }
  };

  const exif = detail?.exifMetadata ?? item.exifMetadata ?? null;
  const shutter = formatShutterSpeed(exif?.exposureTime);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Viewing ${item.originalName}`}
      className="fixed inset-0 z-50 flex flex-col bg-zinc-950/96 text-zinc-100 backdrop-blur-md"
      style={{ overscrollBehavior: 'contain' }}
    >
      {/* Top Action Bar */}
      <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-zinc-800/80 px-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={onClose}
            aria-label="Close viewer"
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-zinc-800 hover:text-white"
          >
            <X className="h-5 w-5" aria-hidden="true" />
          </button>
          <div className="min-w-0">
            <p className="truncate text-sm font-medium text-zinc-100">{item.originalName}</p>
            <p className="text-[11px] text-zinc-400 tabular-nums">
              {activeIndex + 1} / {totalCount}
              {item.type === 'IMAGE' && (showOriginal ? ' · Full Original' : ' · 1280px WebP Preview')}
              {item.type === 'VIDEO' &&
                (item.hasPreview ? ' · 720p Stream Preview' : ' · Processing preview…')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1 sm:gap-1.5">
          {coverFeedback && (
            <span className="hidden rounded-lg bg-emerald-500/20 px-2.5 py-1 text-xs font-medium text-emerald-300 sm:inline">
              {coverFeedback}
            </span>
          )}

          {item.type === 'IMAGE' && (
            <button
              type="button"
              onClick={() => setShowOriginal((prev) => !prev)}
              className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium transition-colors ${
                showOriginal
                  ? 'bg-blue-600 text-white'
                  : 'text-zinc-200 hover:bg-zinc-800 hover:text-white'
              }`}
              title="Toggle full resolution original image"
            >
              <Maximize2 className="h-4 w-4" aria-hidden="true" />
              <span className="hidden md:inline">
                {showOriginal ? 'Viewing Original' : 'View Original'}
              </span>
            </button>
          )}

          <a
            href={`/api/media/${item.id}/original?download=1`}
            download={item.originalName}
            aria-label="Download original file"
            title="Download original file"
            className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span className="hidden lg:inline">Download</span>
          </a>

          {!isReadOnly && (
            <button
              type="button"
              onClick={handleFavoriteClick}
              disabled={busyAction === 'favorite'}
              aria-label={item.isFavorite ? 'Remove from favorites' : 'Add to favorites'}
              title={item.isFavorite ? 'Remove from favorites (F)' : 'Add to favorites (F)'}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <Heart
                className={`h-4 w-4 ${
                  item.isFavorite ? 'fill-rose-500 text-rose-500' : 'text-zinc-200'
                }`}
                aria-hidden="true"
              />
            </button>
          )}

          {!isReadOnly && (
            <button
              type="button"
              onClick={() => onAddToAlbum(item.id)}
              aria-label="Add to album"
              title="Add to album"
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <FolderPlus className="h-4 w-4" aria-hidden="true" />
            </button>
          )}

          {!isReadOnly && currentAlbumId && onSetAlbumCover && (
            <button
              type="button"
              onClick={handleSetCover}
              disabled={busyAction === 'cover'}
              aria-label="Set as album cover"
              title="Set as album cover"
              className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              <span className="hidden xl:inline">Set Cover</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowInfo((prev) => !prev)}
            aria-label="Toggle EXIF and file info"
            aria-pressed={showInfo}
            title="File info & EXIF (I)"
            className={`inline-flex h-9 w-9 items-center justify-center rounded-xl transition-colors ${
              showInfo
                ? 'bg-zinc-800 text-white'
                : 'text-zinc-200 hover:bg-zinc-800 hover:text-white'
            }`}
          >
            <Info className="h-4 w-4" aria-hidden="true" />
          </button>

          {!isReadOnly && (
            confirmTrash ? (
              <div className="flex items-center gap-1 rounded-xl border border-red-500/40 bg-red-500/15 px-2 py-1">
                <button
                  type="button"
                  onClick={handleConfirmTrash}
                  disabled={busyAction === 'trash'}
                  className="text-xs font-semibold text-red-300 hover:text-red-200"
                >
                  {busyAction === 'trash' ? 'Moving…' : 'Confirm Trash'}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmTrash(false)}
                  className="ml-1 text-xs text-zinc-400 hover:text-zinc-200"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setConfirmTrash(true)}
                aria-label="Move to trash"
                title="Move to trash (30-day recovery)"
                className="inline-flex h-9 w-9 items-center justify-center rounded-xl text-zinc-300 transition-colors hover:bg-red-500/20 hover:text-red-400"
              >
                <Trash2 className="h-4 w-4" aria-hidden="true" />
              </button>
            )
          )}
        </div>
      </header>

      {/* Main Media Stage + Optional Info Drawer */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        <div className="relative flex flex-1 items-center justify-center p-4 sm:p-8">
          {/* Prev / Next Navigation Buttons */}
          {hasPrev && (
            <button
              type="button"
              onClick={() => onNavigate(activeIndex - 1)}
              aria-label="Previous item"
              className="absolute left-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-zinc-900/80 text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <ChevronLeft className="h-6 w-6" aria-hidden="true" />
            </button>
          )}

          {hasNext && (
            <button
              type="button"
              onClick={() => onNavigate(activeIndex + 1)}
              aria-label="Next item"
              className="absolute right-3 z-10 inline-flex h-11 w-11 items-center justify-center rounded-full bg-zinc-900/80 text-zinc-200 transition-colors hover:bg-zinc-800 hover:text-white"
            >
              <ChevronRight className="h-6 w-6" aria-hidden="true" />
            </button>
          )}

          {item.type === 'IMAGE' ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              key={`${item.id}-${showOriginal ? 'orig' : 'prev'}`}
              src={
                showOriginal
                  ? `/api/media/${item.id}/original`
                  : `/api/media/${item.id}/preview`
              }
              alt={item.originalName}
              draggable={false}
              onDragStart={(e) => e.preventDefault()}
              className="no-native-drag max-h-full max-w-full rounded-lg object-contain"
            />
          ) : item.hasPreview ? (
            <video
              key={item.id}
              src={`/api/media/${item.id}/preview`}
              poster={item.hasThumb ? `/api/media/${item.id}/thumb` : undefined}
              controls
              playsInline
              preload="metadata"
              className="max-h-full max-w-full rounded-xl bg-black shadow-2xl"
            />
          ) : (
            <div className="flex max-w-md flex-col items-center rounded-2xl border border-zinc-800 bg-zinc-900/90 px-8 py-10 text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-blue-500/15 text-blue-400">
                {item.transcodeStatus === 'FAILED' ? (
                  <Film className="h-6 w-6 text-red-400" aria-hidden="true" />
                ) : (
                  <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
                )}
              </div>
              <h3 className="mt-4 text-base font-semibold text-white">
                {item.transcodeStatus === 'FAILED'
                  ? 'Video preview failed to transcode'
                  : 'Processing preview…'}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-zinc-400">
                {item.transcodeStatus === 'FAILED'
                  ? 'The background worker could not build a 720p web preview, but your original video is intact.'
                  : 'The background worker is generating a 720p faststart preview to save bandwidth. You can download the original video right now.'}
              </p>
              <a
                href={`/api/media/${item.id}/original?download=1`}
                download={item.originalName}
                className="mt-5 inline-flex h-9 items-center gap-2 rounded-xl bg-blue-600 px-4 text-xs font-medium text-white transition-colors hover:bg-blue-500"
              >
                <Download className="h-4 w-4" aria-hidden="true" />
                <span>Download Original ({formatBytes(item.sizeBytes)})</span>
              </a>
            </div>
          )}
        </div>

        {/* Slide-in EXIF & Metadata Info Drawer */}
        {showInfo && (
          <aside
            aria-label="Media information"
            className="w-80 shrink-0 overflow-y-auto border-l border-zinc-800 bg-zinc-900/95 p-5"
          >
            <div className="flex items-center justify-between border-b border-zinc-800 pb-3">
              <h3 className="text-sm font-semibold text-zinc-100">Info &amp; Metadata</h3>
              <button
                type="button"
                onClick={() => setShowInfo(false)}
                aria-label="Close info panel"
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-800 hover:text-white"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>

            {loadingDetail && (
              <div className="flex items-center gap-2 py-4 text-xs text-zinc-400">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                <span>Loading details…</span>
              </div>
            )}

            <dl className="mt-4 space-y-4 text-xs">
              <div>
                <dt className="text-zinc-400">Captured / Taken</dt>
                <dd className="mt-0.5 font-medium text-zinc-100">
                  {formatFullDateTime(item.takenAt)}
                </dd>
              </div>

              <div>
                <dt className="text-zinc-400">Uploaded</dt>
                <dd className="mt-0.5 text-zinc-200">{formatFullDateTime(item.uploadedAt)}</dd>
              </div>

              <div className="grid grid-cols-2 gap-3 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
                <div>
                  <dt className="text-zinc-400">File size</dt>
                  <dd className="mt-0.5 font-mono text-zinc-100 tabular-nums">
                    {formatBytes(item.sizeBytes)}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-400">Dimensions</dt>
                  <dd className="mt-0.5 font-mono text-zinc-100 tabular-nums">
                    {item.width && item.height ? `${item.width} × ${item.height}` : '—'}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-400">Format</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">{item.mimeType}</dd>
                </div>
                {item.type === 'VIDEO' && (
                  <div>
                    <dt className="text-zinc-400">Duration</dt>
                    <dd className="mt-0.5 font-mono text-zinc-100 tabular-nums">
                      {formatDuration(item.durationSec)}
                    </dd>
                  </div>
                )}
              </div>

              {exif && (
                <div className="space-y-2 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
                  <div className="flex items-center gap-1.5 text-zinc-300">
                    {item.type === 'IMAGE' ? (
                      <Camera className="h-3.5 w-3.5" aria-hidden="true" />
                    ) : (
                      <Film className="h-3.5 w-3.5" aria-hidden="true" />
                    )}
                    <span className="font-medium">
                      {item.type === 'IMAGE' ? 'Camera EXIF' : 'Video Stream'}
                    </span>
                  </div>

                  {(exif.make || exif.model) && (
                    <p className="text-zinc-200">
                      {[exif.make, exif.model].filter(Boolean).join(' ')}
                    </p>
                  )}
                  {exif.lens && <p className="text-zinc-400">{exif.lens}</p>}

                  <div className="flex flex-wrap gap-1.5 pt-1 font-mono text-[11px] text-zinc-300 tabular-nums">
                    {exif.focalLength && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5">{exif.focalLength}mm</span>
                    )}
                    {exif.fNumber && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5">f/{exif.fNumber}</span>
                    )}
                    {shutter && <span className="rounded bg-zinc-800 px-1.5 py-0.5">{shutter}</span>}
                    {exif.iso && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5">ISO {exif.iso}</span>
                    )}
                    {exif.videoCodec && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 uppercase">
                        {exif.videoCodec}
                      </span>
                    )}
                    {exif.audioCodec && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5 uppercase">
                        {exif.audioCodec}
                      </span>
                    )}
                    {exif.fps && (
                      <span className="rounded bg-zinc-800 px-1.5 py-0.5">{exif.fps} fps</span>
                    )}
                  </div>
                </div>
              )}

              {detail && (
                <>
                  <div>
                    <dt className="text-zinc-400">Uploaded by</dt>
                    <dd className="mt-0.5 text-zinc-200">{detail.uploadedBy}</dd>
                  </div>

                  {isAdmin && onChangeVisibilityScope && (
                    <div className="space-y-1.5 rounded-xl border border-zinc-800 bg-zinc-950/60 p-3">
                      <dt className="text-zinc-400">Visibility Scope (Admin)</dt>
                      <dd className="flex items-center gap-1.5 pt-0.5">
                        {(['PRIVATE', 'DEMO'] as const).map((scope) => {
                          const active = item.visibilityScope === scope;
                          return (
                            <button
                              key={scope}
                              type="button"
                              disabled={busyAction === 'scope'}
                              onClick={async () => {
                                if (active) return;
                                setBusyAction('scope');
                                try {
                                  await onChangeVisibilityScope(item.id, scope);
                                } finally {
                                  setBusyAction(null);
                                }
                              }}
                              className={`flex-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition-colors ${
                                active
                                  ? scope === 'DEMO'
                                    ? 'bg-amber-500 text-zinc-950'
                                    : 'bg-blue-600 text-white'
                                  : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                              }`}
                            >
                              {scope}
                            </button>
                          );
                        })}
                      </dd>
                      <p className="text-[10px] text-zinc-500">
                        Only items marked DEMO are visible to read-only portfolio visitors.
                      </p>
                    </div>
                  )}

                  <div>
                    <dt className="text-zinc-400">Albums</dt>
                    <dd className="mt-1.5">
                      {detail.albums.length === 0 ? (
                        <span className="text-zinc-500">Not in any album</span>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {detail.albums.map((album) => (
                            <Link
                              key={album.id}
                              href={`/albums/${album.id}`}
                              onClick={onClose}
                              className="inline-flex items-center gap-1 rounded-lg bg-zinc-800 px-2 py-1 text-xs text-zinc-200 hover:bg-zinc-700"
                            >
                              <ImageIcon className="h-3 w-3" aria-hidden="true" />
                              <span>{album.name}</span>
                            </Link>
                          ))}
                        </div>
                      )}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          </aside>
        )}
      </div>
    </div>
  );
}
