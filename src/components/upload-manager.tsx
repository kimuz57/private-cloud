'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CopyCheck,
  Loader2,
  RotateCcw,
  UploadCloud,
  X,
} from 'lucide-react';
import { formatBytes, type MediaItemDTO } from '@/lib/media/types';
import { isExternalFileDrag, isInternalMediaDrop } from '@/lib/upload/drag-filter';

const CHUNK_SIZE_BYTES = 5 * 1024 * 1024; // 5 MiB per chunk (spec: 5-10 MB)
const MAX_AUTO_CHUNK_RETRIES = 2;

export interface UploadQueueItem {
  clientId: string;
  file: File;
  uploadId: string | null;
  status: 'queued' | 'uploading' | 'processing' | 'done' | 'duplicate' | 'error';
  progressPct: number;
  error: string | null;
  albumId?: string | null;
}

interface UploadManagerProps {
  enabled: boolean;
  targetAlbumId?: string | null;
  targetAlbumName?: string | null;
  onMediaUploaded: (media: MediaItemDTO, duplicate: boolean) => void;
  registerTrigger?: (openPicker: () => void) => void;
}

const ACCEPTED_FILE_INPUT =
  'image/jpeg,image/png,image/webp,image/gif,image/avif,image/heic,image/heif,video/mp4,video/quicktime,video/webm,video/x-matroska,video/x-m4v';

function guessMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase();
  const map: Record<string, string> = {
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    png: 'image/png',
    webp: 'image/webp',
    gif: 'image/gif',
    avif: 'image/avif',
    heic: 'image/heic',
    heif: 'image/heif',
    mp4: 'video/mp4',
    m4v: 'video/x-m4v',
    mov: 'video/quicktime',
    webm: 'video/webm',
    mkv: 'video/x-matroska',
  };
  return (ext && map[ext]) || 'application/octet-stream';
}

export function UploadManager({
  enabled,
  targetAlbumId,
  targetAlbumName,
  onMediaUploaded,
  registerTrigger,
}: UploadManagerProps) {
  const [queue, setQueue] = useState<UploadQueueItem[]>([]);
  const [collapsed, setCollapsed] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const processingRef = useRef(false);
  const queueRef = useRef<UploadQueueItem[]>([]);
  const dragDepthRef = useRef(0);
  const internalDragRef = useRef(false);

  useEffect(() => {
    queueRef.current = queue;
  }, [queue]);

  const updateItem = useCallback(
    (clientId: string, updater: (prev: UploadQueueItem) => UploadQueueItem) => {
      setQueue((prev) => prev.map((item) => (item.clientId === clientId ? updater(item) : item)));
    },
    []
  );

  const uploadSingleItem = useCallback(
    async (item: UploadQueueItem) => {
      const { clientId, file } = item;
      const claimedMime = guessMimeType(file);

      try {
        updateItem(clientId, (prev) => ({
          ...prev,
          status: 'uploading',
          error: null,
        }));

        let uploadId = item.uploadId;
        let chunkSize = CHUNK_SIZE_BYTES;
        let totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
        let receivedSet = new Set<number>();

        // 1. Resume existing session if retrying after network drop
        if (uploadId) {
          const statusRes = await fetch(`/api/upload/status?uploadId=${encodeURIComponent(uploadId)}`);
          if (statusRes.ok) {
            const statusData = (await statusRes.json()) as {
              status: string;
              chunkSize: number;
              totalChunks: number;
              receivedChunks: number[];
            };
            if (statusData.status === 'ACTIVE') {
              chunkSize = statusData.chunkSize;
              totalChunks = statusData.totalChunks;
              receivedSet = new Set(statusData.receivedChunks);
            } else {
              uploadId = null;
            }
          } else {
            uploadId = null;
          }
        }

        // 2. Initialize new chunked upload session
        if (!uploadId) {
          const initRes = await fetch('/api/upload/init', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              originalName: file.name,
              claimedMime,
              totalSize: file.size,
              chunkSize: CHUNK_SIZE_BYTES,
              albumId: item.albumId ?? null,
            }),
          });

          const initData = (await initRes.json().catch(() => ({}))) as {
            uploadId?: string;
            chunkSize?: number;
            totalChunks?: number;
            error?: { message?: string };
          };

          if (!initRes.ok || !initData.uploadId || !initData.chunkSize || !initData.totalChunks) {
            throw new Error(initData.error?.message ?? 'Unable to initialize upload');
          }

          uploadId = initData.uploadId;
          chunkSize = initData.chunkSize;
          totalChunks = initData.totalChunks;

          updateItem(clientId, (prev) => ({ ...prev, uploadId }));
        }

        // 3. Stream each missing chunk sequentially with automatic transient retry
        for (let index = 0; index < totalChunks; index += 1) {
          if (receivedSet.has(index)) {
            const pct = Math.min(95, Math.round(((index + 1) / totalChunks) * 95));
            updateItem(clientId, (prev) => ({ ...prev, progressPct: pct }));
            continue;
          }

          const start = index * chunkSize;
          const end = Math.min(file.size, start + chunkSize);
          const blob = file.slice(start, end);

          let attempt = 0;
          while (true) {
            try {
              const chunkRes = await fetch('/api/upload/chunk', {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/octet-stream',
                  'X-Upload-Id': uploadId,
                  'X-Chunk-Index': String(index),
                },
                body: blob,
              });

              if (!chunkRes.ok) {
                const errBody = (await chunkRes.json().catch(() => ({}))) as {
                  error?: { message?: string };
                };
                throw new Error(errBody.error?.message ?? `Chunk ${index + 1} failed`);
              }
              break;
            } catch (chunkErr) {
              attempt += 1;
              if (attempt > MAX_AUTO_CHUNK_RETRIES) {
                throw chunkErr;
              }
              await new Promise((resolve) => setTimeout(resolve, 600 * attempt));
            }
          }

          const pct = Math.min(95, Math.round(((index + 1) / totalChunks) * 95));
          updateItem(clientId, (prev) => ({ ...prev, progressPct: pct }));
        }

        // 4. Complete & process (SHA-256 dedupe, Magic Bytes, EXIF, sharp / video queue)
        updateItem(clientId, (prev) => ({
          ...prev,
          status: 'processing',
          progressPct: 97,
        }));

        const completeRes = await fetch('/api/upload/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ uploadId }),
        });

        const completeData = (await completeRes.json().catch(() => ({}))) as {
          duplicate?: boolean;
          media?: MediaItemDTO;
          error?: { message?: string };
        };

        if (!completeRes.ok || !completeData.media) {
          throw new Error(completeData.error?.message ?? 'Upload finalization failed');
        }

        const isDuplicate = Boolean(completeData.duplicate);
        updateItem(clientId, (prev) => ({
          ...prev,
          status: isDuplicate ? 'duplicate' : 'done',
          progressPct: 100,
        }));

        onMediaUploaded(
          {
            ...completeData.media,
            isFavorite: false,
          },
          isDuplicate
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Upload failed';
        updateItem(clientId, (prev) => ({
          ...prev,
          status: 'error',
          error: message,
        }));
      }
    },
    [onMediaUploaded, updateItem]
  );

  const drainQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;

    try {
      while (true) {
        const nextItem = queueRef.current.find((item) => item.status === 'queued');
        if (!nextItem) break;
        await uploadSingleItem(nextItem);
      }
    } finally {
      processingRef.current = false;
    }
  }, [uploadSingleItem]);

  useEffect(() => {
    if (queue.some((item) => item.status === 'queued')) {
      void drainQueue();
    }
  }, [queue, drainQueue]);

  const enqueueFiles = useCallback(
    (files: FileList | File[]) => {
      if (!enabled) return;
      const list = Array.from(files).filter((f) => f.size > 0);
      if (list.length === 0) return;

      setCollapsed(false);
      const additions: UploadQueueItem[] = list.map((file) => ({
        clientId: `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`,
        file,
        uploadId: null,
        status: 'queued',
        progressPct: 0,
        error: null,
        albumId: targetAlbumId ?? null,
      }));

      setQueue((prev) => [...additions, ...prev]);
    },
    [enabled, targetAlbumId]
  );

  // Expose picker trigger to parent toolbar button
  useEffect(() => {
    if (registerTrigger) {
      registerTrigger(() => {
        fileInputRef.current?.click();
      });
    }
  }, [registerTrigger]);

  // Global drag-and-drop overlay when dragging external OS files into the browser window
  useEffect(() => {
    if (!enabled) return;

    const handleDragStart = (e: DragEvent) => {
      if (e.defaultPrevented) return;
      internalDragRef.current = true;
      dragDepthRef.current = 0;
      setIsDragging(false);
    };

    const resetDragState = () => {
      internalDragRef.current = false;
      dragDepthRef.current = 0;
      setIsDragging(false);
    };

    const handleDragEnter = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer, internalDragRef.current)) return;
      e.preventDefault();
      dragDepthRef.current += 1;
      setIsDragging(true);
    };

    const handleDragOver = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer, internalDragRef.current)) return;
      e.preventDefault();
    };

    const handleDragLeave = (e: DragEvent) => {
      if (!isExternalFileDrag(e.dataTransfer, internalDragRef.current)) return;
      e.preventDefault();
      dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
      if (dragDepthRef.current === 0) {
        setIsDragging(false);
      }
    };

    const handleDrop = (e: DragEvent) => {
      const wasInternal = internalDragRef.current;
      const isOwnMedia = isInternalMediaDrop(e.dataTransfer, window.location.origin);
      resetDragState();

      if (!isExternalFileDrag(e.dataTransfer, wasInternal) || isOwnMedia) {
        if (wasInternal || isOwnMedia) {
          e.preventDefault();
        }
        return;
      }

      e.preventDefault();
      if (e.dataTransfer?.files?.length) {
        enqueueFiles(e.dataTransfer.files);
      }
    };

    window.addEventListener('dragstart', handleDragStart);
    window.addEventListener('dragend', resetDragState);
    window.addEventListener('blur', resetDragState);
    window.addEventListener('dragenter', handleDragEnter);
    window.addEventListener('dragover', handleDragOver);
    window.addEventListener('dragleave', handleDragLeave);
    window.addEventListener('drop', handleDrop);

    return () => {
      window.removeEventListener('dragstart', handleDragStart);
      window.removeEventListener('dragend', resetDragState);
      window.removeEventListener('blur', resetDragState);
      window.removeEventListener('dragenter', handleDragEnter);
      window.removeEventListener('dragover', handleDragOver);
      window.removeEventListener('dragleave', handleDragLeave);
      window.removeEventListener('drop', handleDrop);
    };
  }, [enabled, enqueueFiles]);

  const handleRetry = (clientId: string) => {
    updateItem(clientId, (prev) => ({
      ...prev,
      status: 'queued',
      error: null,
    }));
  };

  const handleClearFinished = () => {
    setQueue((prev) =>
      prev.filter((item) => item.status === 'queued' || item.status === 'uploading' || item.status === 'processing')
    );
  };

  if (!enabled) return null;

  const activeCount = queue.filter(
    (i) => i.status === 'queued' || i.status === 'uploading' || i.status === 'processing'
  ).length;
  const doneCount = queue.filter((i) => i.status === 'done' || i.status === 'duplicate').length;
  const failedCount = queue.filter((i) => i.status === 'error').length;

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept={ACCEPTED_FILE_INPUT}
        className="sr-only"
        aria-label="Choose photos and videos to upload"
        onChange={(e) => {
          if (e.target.files?.length) {
            enqueueFiles(e.target.files);
            e.target.value = '';
          }
        }}
      />

      {/* Full-viewport drag-and-drop veil */}
      {isDragging && (
        <div
          aria-live="polite"
          className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--bg-canvas)]/85 p-6 backdrop-blur-md"
        >
          <div className="flex max-w-md flex-col items-center rounded-3xl border-2 border-dashed border-[var(--accent)] bg-[var(--bg-surface)] px-10 py-12 text-center shadow-xl">
            <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
              <UploadCloud className="h-7 w-7" aria-hidden="true" />
            </div>
            <h2 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">
              Drop photos &amp; videos to upload
            </h2>
            <p className="mt-1.5 text-sm text-[var(--text-muted)]">
              {targetAlbumName
                ? `Files will be added directly to "${targetAlbumName}".`
                : 'Chunked resumable upload with automatic WebP previews and duplicate protection.'}
            </p>
          </div>
        </div>
      )}

      {/* Upload Queue Drawer */}
      {queue.length > 0 && (
        <aside
          aria-label="Upload manager"
          className="fixed right-4 bottom-20 z-40 w-[calc(100vw-2rem)] max-w-sm overflow-hidden rounded-2xl border bg-[var(--bg-surface)] shadow-xl md:right-6 md:bottom-6"
          style={{ overscrollBehavior: 'contain' }}
        >
          <div className="flex items-center justify-between gap-2 border-b bg-[var(--bg-elevated)]/60 px-4 py-3">
            <div className="flex min-w-0 items-center gap-2">
              {activeCount > 0 ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[var(--accent)]" aria-hidden="true" />
              ) : failedCount > 0 ? (
                <AlertCircle className="h-4 w-4 shrink-0 text-[var(--danger)]" aria-hidden="true" />
              ) : (
                <CheckCircle2 className="h-4 w-4 shrink-0 text-[var(--success)]" aria-hidden="true" />
              )}
              <div className="min-w-0">
                <p className="truncate text-xs font-semibold text-[var(--text-primary)] tabular-nums">
                  {activeCount > 0
                    ? `Uploading ${activeCount} item${activeCount > 1 ? 's' : ''}…`
                    : `Uploads complete (${doneCount}/${queue.length})`}
                </p>
                {targetAlbumName && (
                  <p className="truncate text-[11px] text-[var(--text-muted)]">
                    Into album: {targetAlbumName}
                  </p>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setCollapsed((prev) => !prev)}
                aria-label={collapsed ? 'Expand upload drawer' : 'Collapse upload drawer'}
                className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
              >
                {collapsed ? (
                  <ChevronUp className="h-4 w-4" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4" aria-hidden="true" />
                )}
              </button>
              {activeCount === 0 && (
                <button
                  type="button"
                  onClick={handleClearFinished}
                  aria-label="Close upload drawer"
                  className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              )}
            </div>
          </div>

          {!collapsed && (
            <ul className="max-h-72 divide-y overflow-y-auto px-4 py-1">
              {queue.map((item) => (
                <li key={item.clientId} className="space-y-1.5 py-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="min-w-0 flex-1 truncate text-xs font-medium text-[var(--text-primary)]">
                      {item.file.name}
                    </p>
                    <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {formatBytes(item.file.size)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--bg-elevated)]">
                      <div
                        className={`h-full rounded-full transition-[width] duration-200 ${
                          item.status === 'error'
                            ? 'bg-[var(--danger)]'
                            : item.status === 'done' || item.status === 'duplicate'
                              ? 'bg-[var(--success)]'
                              : 'bg-[var(--accent)]'
                        }`}
                        style={{ width: `${item.progressPct}%` }}
                      />
                    </div>

                    {item.status === 'error' ? (
                      <button
                        type="button"
                        onClick={() => handleRetry(item.clientId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md bg-[var(--danger-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--danger)] hover:opacity-90"
                      >
                        <RotateCcw className="h-3 w-3" aria-hidden="true" />
                        <span>Retry</span>
                      </button>
                    ) : item.status === 'duplicate' ? (
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-[var(--success)]">
                        <CopyCheck className="h-3 w-3" aria-hidden="true" />
                        Exists
                      </span>
                    ) : item.status === 'done' ? (
                      <span className="shrink-0 text-[11px] font-medium text-[var(--success)]">
                        Done
                      </span>
                    ) : item.status === 'processing' ? (
                      <span className="shrink-0 text-[11px] text-[var(--accent)]">Processing…</span>
                    ) : (
                      <span className="shrink-0 text-[11px] text-[var(--text-muted)] tabular-nums">
                        {item.progressPct}%
                      </span>
                    )}
                  </div>

                  {item.error && (
                    <p className="text-[11px] text-[var(--danger)]">{item.error}</p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </aside>
      )}
    </>
  );
}
