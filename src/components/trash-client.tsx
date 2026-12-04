'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  Check,
  Clock,
  Film,
  Loader2,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { formatBytes, formatDuration } from '@/lib/media/types';
import type { TrashedMediaDTO } from '@/lib/media/trash';

interface TrashClientProps {
  initialItems: TrashedMediaDTO[];
  initialTotalBytes: string;
}

function formatShortDate(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function TrashClient({ initialItems, initialTotalBytes }: TrashClientProps) {
  const [items, setItems] = useState<TrashedMediaDTO[]>(initialItems);
  const [totalBytes, setTotalBytes] = useState<bigint>(BigInt(initialTotalBytes));
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmItemDeleteId, setConfirmItemDeleteId] = useState<string | null>(null);
  const [confirmEmptyAll, setConfirmEmptyAll] = useState(false);
  const [confirmBatchDelete, setConfirmBatchDelete] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((prev) => (prev === msg ? null : prev)), 3200);
  };

  const subtractBytes = (removed: TrashedMediaDTO[]) => {
    const freed = removed.reduce((acc, item) => acc + BigInt(item.sizeBytes), BigInt(0));
    setTotalBytes((prev) => (prev > freed ? prev - freed : BigInt(0)));
  };

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleRestoreOne = async (item: TrashedMediaDTO) => {
    setBusyKey(`restore-${item.id}`);
    try {
      const res = await fetch(`/api/trash/${item.id}/restore`, { method: 'POST' });
      if (!res.ok) {
        showToast('Failed to restore item.');
        return;
      }
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      subtractBytes([item]);
      showToast(`Restored "${item.originalName}" to Timeline.`);
    } finally {
      setBusyKey(null);
    }
  };

  const handlePurgeOne = async (item: TrashedMediaDTO) => {
    setBusyKey(`purge-${item.id}`);
    try {
      const res = await fetch(`/api/trash/${item.id}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('Failed to permanently delete item.');
        return;
      }
      setItems((prev) => prev.filter((i) => i.id !== item.id));
      setSelectedIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
      setConfirmItemDeleteId(null);
      subtractBytes([item]);
      showToast(`Permanently deleted "${item.originalName}".`);
    } finally {
      setBusyKey(null);
    }
  };

  const handleBatch = async (action: 'restore' | 'purge', all = false) => {
    const ids = Array.from(selectedIds);
    if (!all && ids.length === 0) return;

    setBusyKey(`batch-${action}-${all ? 'all' : 'sel'}`);
    try {
      const res = await fetch('/api/trash/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(all ? { action, all: true } : { action, mediaIds: ids }),
      });

      if (!res.ok) {
        showToast(action === 'restore' ? 'Failed to restore items.' : 'Failed to purge items.');
        return;
      }

      if (all) {
        setItems([]);
        setSelectedIds(new Set());
        setTotalBytes(BigInt(0));
        setConfirmEmptyAll(false);
        showToast('Trash emptied permanently.');
      } else {
        const idSet = new Set(ids);
        const removed = items.filter((item) => idSet.has(item.id));
        setItems((prev) => prev.filter((item) => !idSet.has(item.id)));
        setSelectedIds(new Set());
        setConfirmBatchDelete(false);
        subtractBytes(removed);
        showToast(
          action === 'restore'
            ? `Restored ${removed.length} item${removed.length === 1 ? '' : 's'}.`
            : `Permanently deleted ${removed.length} item${removed.length === 1 ? '' : 's'}.`
        );
      }
    } finally {
      setBusyKey(null);
    }
  };

  const selectedCount = selectedIds.size;

  return (
    <div className="space-y-6">
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-18 left-1/2 z-40 -translate-x-1/2 rounded-full border bg-[var(--text-primary)] px-4 py-2 text-xs font-medium text-[var(--bg-surface)] shadow-lg"
        >
          {toast}
        </div>
      )}

      <section className="flex flex-col justify-between gap-4 border-b pb-5 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            Trash
          </h1>
          <p className="text-sm text-[var(--text-muted)] tabular-nums">
            {items.length} item{items.length === 1 ? '' : 's'} · {formatBytes(totalBytes.toString())}{' '}
            reclaimable · Items are auto-purged 30 days after deletion.
          </p>
        </div>

        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            {selectedCount > 0 && (
              <>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => handleBatch('restore', false)}
                  className="inline-flex h-9 items-center gap-1.5 rounded-xl border bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-elevated)] disabled:opacity-60"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Restore ({selectedCount})</span>
                </button>

                {confirmBatchDelete ? (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => handleBatch('purge', false)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--danger)] px-3.5 text-xs font-medium text-white disabled:opacity-60"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Confirm Permanent Delete ({selectedCount})</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => setConfirmBatchDelete(true)}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--danger)]/35 bg-[var(--danger-soft)] px-3.5 text-xs font-medium text-[var(--danger)] hover:opacity-90 disabled:opacity-60"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Delete Permanently ({selectedCount})</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setSelectedIds(new Set());
                    setConfirmBatchDelete(false);
                  }}
                  aria-label="Clear selection"
                  className="inline-flex h-9 w-9 items-center justify-center rounded-xl border text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </>
            )}

            <button
              type="button"
              disabled={busyKey !== null}
              onClick={() => setConfirmEmptyAll(true)}
              className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3.5 text-xs font-medium text-[var(--danger)] transition-opacity hover:opacity-90 disabled:opacity-60"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Empty Trash</span>
            </button>
          </div>
        )}
      </section>

      {items.length === 0 ? (
        <section className="rounded-2xl border border-dashed bg-[var(--bg-surface)] px-6 py-16 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <Trash2 className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">Trash is empty</h2>
          <p className="mx-auto mt-1.5 max-w-sm text-sm text-[var(--text-muted)]">
            Deleted photos and videos stay here for 30 days before the background cleanup worker
            removes them permanently from PostgreSQL and disk.
          </p>
        </section>
      ) : (
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {items.map((item) => {
            const isSelected = selectedIds.has(item.id);
            const urgent = item.daysRemaining <= 3;
            const warning = item.daysRemaining > 3 && item.daysRemaining <= 7;

            return (
              <article
                key={item.id}
                className={`flex flex-col overflow-hidden rounded-2xl border bg-[var(--bg-surface)] transition-shadow hover:shadow-sm ${
                  isSelected ? 'ring-2 ring-[var(--accent)]' : ''
                }`}
              >
                <div className="relative aspect-[4/3] overflow-hidden bg-[var(--bg-elevated)]">
                  {item.hasThumb ? (
                    /* eslint-disable-next-line @next/next/no-img-element */
                    <img
                      src={`/api/media/${item.id}/thumb?includeDeleted=1`}
                      alt={item.originalName}
                      loading="lazy"
                      draggable={false}
                      width={400}
                      height={300}
                      className="no-native-drag pointer-events-none h-full w-full object-cover opacity-90"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                      <Film className="h-7 w-7 opacity-60" aria-hidden="true" />
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => toggleSelect(item.id)}
                    aria-label={isSelected ? 'Deselect item' : 'Select item'}
                    aria-pressed={isSelected}
                    className={`absolute top-2.5 left-2.5 inline-flex h-6 w-6 items-center justify-center rounded-full border transition-colors ${
                      isSelected
                        ? 'border-[var(--accent)] bg-[var(--accent)] text-white'
                        : 'border-white/80 bg-black/45 text-transparent hover:border-white'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>

                  <span
                    className={`absolute top-2.5 right-2.5 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums backdrop-blur-xs ${
                      urgent
                        ? 'bg-red-600/90 text-white'
                        : warning
                          ? 'bg-amber-500/90 text-zinc-950'
                          : 'bg-black/65 text-white'
                    }`}
                  >
                    <Clock className="h-3 w-3" aria-hidden="true" />
                    <span>
                      {item.daysRemaining === 0
                        ? 'Expiring today'
                        : `${item.daysRemaining} day${item.daysRemaining === 1 ? '' : 's'} left`}
                    </span>
                  </span>

                  {item.type === 'VIDEO' && item.durationSec && (
                    <span className="absolute right-2.5 bottom-2.5 rounded-md bg-black/65 px-1.5 py-0.5 font-mono text-[10px] text-white tabular-nums">
                      {formatDuration(item.durationSec)}
                    </span>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                  <div className="min-w-0">
                    <p className="truncate text-xs font-semibold text-[var(--text-primary)]">
                      {item.originalName}
                    </p>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)] tabular-nums">
                      {formatBytes(item.sizeBytes)} · Deleted {formatShortDate(item.deletedAt)}
                    </p>
                  </div>

                  {confirmItemDeleteId === item.id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handlePurgeOne(item)}
                        className="inline-flex h-8 flex-1 items-center justify-center gap-1 rounded-lg bg-[var(--danger)] px-2.5 text-xs font-medium text-white disabled:opacity-60"
                      >
                        {busyKey === `purge-${item.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <span>Delete Forever</span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmItemDeleteId(null)}
                        className="inline-flex h-8 items-center rounded-lg border px-2.5 text-xs text-[var(--text-secondary)]"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => handleRestoreOne(item)}
                        className="inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg border bg-[var(--bg-canvas)] px-2.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] disabled:opacity-60"
                      >
                        {busyKey === `restore-${item.id}` ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                        ) : (
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                        <span>Restore</span>
                      </button>
                      <button
                        type="button"
                        disabled={busyKey !== null}
                        onClick={() => setConfirmItemDeleteId(item.id)}
                        aria-label={`Delete ${item.originalName} permanently`}
                        className="inline-flex h-8 items-center justify-center rounded-lg border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-2.5 text-xs font-medium text-[var(--danger)] hover:opacity-90 disabled:opacity-60"
                      >
                        <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Empty Trash Confirmation Modal */}
      {confirmEmptyAll && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="empty-trash-title"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs"
          style={{ overscrollBehavior: 'contain' }}
          onClick={(e) => {
            if (e.target === e.currentTarget) setConfirmEmptyAll(false);
          }}
        >
          <div className="w-full max-w-md rounded-2xl border bg-[var(--bg-surface)] p-6 shadow-2xl">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--danger-soft)] text-[var(--danger)]">
                <AlertTriangle className="h-5 w-5" aria-hidden="true" />
              </span>
              <div className="space-y-1">
                <h2 id="empty-trash-title" className="text-base font-semibold text-[var(--text-primary)]">
                  Empty Trash permanently?
                </h2>
                <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                  This will permanently erase all {items.length} trashed item
                  {items.length === 1 ? '' : 's'} ({formatBytes(totalBytes.toString())}) from
                  PostgreSQL and delete their original, thumbnail, and preview files from disk. This
                  action cannot be undone.
                </p>
              </div>
            </div>

            <div className="mt-5 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setConfirmEmptyAll(false)}
                className="inline-flex h-9 items-center rounded-xl border px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => handleBatch('purge', true)}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-[var(--danger)] px-4 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60"
              >
                {busyKey === 'batch-purge-all' && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>Delete Permanently</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
