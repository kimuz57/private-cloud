import {
  toLocalDayKey,
  type MediaItemDTO,
  type TimelineDateBucket,
} from '@/lib/media/types';

export const TIMELINE_BATCH_SIZE = 100;
export const TIMELINE_HALF_WINDOW = 50;

export interface FetchRange {
  offset: number;
  limit: number;
}

export interface IndexInterval {
  start: number; // inclusive
  end: number;   // exclusive
}

export interface TimelineViewCache {
  totalCount: number;
  buckets: TimelineDateBucket[];
  items: Map<number, MediaItemDTO>;
  idToIndex: Map<string, number>;
  timeZone: string;
  updatedAt: number;
}

export interface VirtualSectionLayout {
  dateKey: string;
  count: number;
  startIndex: number;
  endIndex: number; // exclusive
  rows: number;
  top: number;
  gridTop: number;
  height: number;
}

export interface VirtualTimelineLayout {
  sections: VirtualSectionLayout[];
  totalHeight: number;
}

/**
 * Computes a centered [start, end) window around targetIndex (e.g. 500 -> [450, 550)),
 * clamped cleanly to [0, totalCount] while preserving full batchSize when possible.
 */
export function computeCenteredWindow(
  targetIndex: number,
  totalCount: number,
  batchSize = TIMELINE_BATCH_SIZE
): IndexInterval {
  if (totalCount <= 0 || batchSize <= 0) {
    return { start: 0, end: 0 };
  }

  const effectiveSize = Math.min(batchSize, totalCount);
  const half = Math.floor(effectiveSize / 2);
  const clampedTarget = Math.max(0, Math.min(totalCount - 1, Math.floor(targetIndex)));

  let start = Math.max(0, clampedTarget - half);
  const end = Math.min(totalCount, start + effectiveSize);
  if (end - start < effectiveSize) {
    start = Math.max(0, end - effectiveSize);
  }

  return { start, end };
}

function isIndexCovered(
  index: number,
  cachedItems: ReadonlyMap<number, MediaItemDTO>,
  inFlightRanges: readonly IndexInterval[]
): boolean {
  if (cachedItems.has(index)) return true;
  for (let i = 0; i < inFlightRanges.length; i += 1) {
    const r = inFlightRanges[i]!;
    if (index >= r.start && index < r.end) {
      return true;
    }
  }
  return false;
}

/**
 * Plans minimal, non-overlapping API fetch ranges (each <= batchSize) to cover
 * the centered window around targetIndex without ever re-fetching cached or in-flight items.
 *
 * - Isolated jump (e.g. target=500 with [0,100) cached): returns [{ offset: 450, limit: 100 }].
 * - Cached revisit (e.g. target=30 with [0,100) cached): returns [].
 * - Smooth forward scroll past [0,100) at target=75: expands gap [100,125) to [{ offset: 100, limit: 100 }].
 * - Smooth backward scroll before [450,550) at target=475: expands gap [425,450) to [{ offset: 350, limit: 100 }].
 * - Bounded hole between [0,100) and [150,250): returns [{ offset: 100, limit: 50 }].
 */
export function planMissingFetchRanges(params: {
  targetIndex: number;
  totalCount: number;
  cachedItems: ReadonlyMap<number, MediaItemDTO>;
  inFlightRanges?: readonly IndexInterval[];
  batchSize?: number;
}): FetchRange[] {
  const {
    targetIndex,
    totalCount,
    cachedItems,
    inFlightRanges = [],
    batchSize = TIMELINE_BATCH_SIZE,
  } = params;

  if (totalCount <= 0 || batchSize <= 0) {
    return [];
  }

  const desired = computeCenteredWindow(targetIndex, totalCount, batchSize);
  const gaps: IndexInterval[] = [];

  let gapStart: number | null = null;
  for (let idx = desired.start; idx < desired.end; idx += 1) {
    const covered = isIndexCovered(idx, cachedItems, inFlightRanges);
    if (!covered && gapStart === null) {
      gapStart = idx;
    } else if (covered && gapStart !== null) {
      gaps.push({ start: gapStart, end: idx });
      gapStart = null;
    }
  }
  if (gapStart !== null) {
    gaps.push({ start: gapStart, end: desired.end });
  }

  if (gaps.length === 0) {
    return [];
  }

  // If there is a single partial gap touching a cached edge (sequential scrolling),
  // expand it up to a full batchSize in the open direction while never overlapping cached/in-flight slots.
  if (gaps.length === 1) {
    const gap = gaps[0]!;
    const currentLen = gap.end - gap.start;
    if (currentLen < batchSize) {
      const touchesLeftCached =
        gap.start > 0 && isIndexCovered(gap.start - 1, cachedItems, inFlightRanges);
      const touchesRightCached =
        gap.end < totalCount && isIndexCovered(gap.end, cachedItems, inFlightRanges);

      if (touchesLeftCached && !touchesRightCached) {
        let expandedEnd = gap.end;
        const maxEnd = Math.min(totalCount, gap.start + batchSize);
        while (
          expandedEnd < maxEnd &&
          !isIndexCovered(expandedEnd, cachedItems, inFlightRanges)
        ) {
          expandedEnd += 1;
        }
        gap.end = expandedEnd;
      } else if (touchesRightCached && !touchesLeftCached) {
        let expandedStart = gap.start;
        const minStart = Math.max(0, gap.end - batchSize);
        while (
          expandedStart > minStart &&
          !isIndexCovered(expandedStart - 1, cachedItems, inFlightRanges)
        ) {
          expandedStart -= 1;
        }
        gap.start = expandedStart;
      }
    }
  }

  const planned: FetchRange[] = [];
  for (const gap of gaps) {
    let cursor = gap.start;
    while (cursor < gap.end) {
      const limit = Math.min(batchSize, gap.end - cursor);
      planned.push({ offset: cursor, limit });
      cursor += limit;
    }
  }

  return planned;
}

/**
 * Builds local-timezone date buckets directly from an already-sorted contiguous list of items.
 * Used when the entire view fits within the initial loaded window (no UTC/local mismatch).
 */
export function buildLocalBucketsFromItems(items: readonly MediaItemDTO[]): TimelineDateBucket[] {
  const buckets: TimelineDateBucket[] = [];
  let runningStart = 0;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const takenDate = new Date(item.takenAt);
    const dateKey = Number.isNaN(takenDate.getTime()) ? 'unknown' : toLocalDayKey(takenDate);

    const last = buckets[buckets.length - 1];
    if (last && last.dateKey === dateKey) {
      last.count += 1;
    } else {
      buckets.push({
        dateKey,
        count: 1,
        startIndex: runningStart,
      });
    }
    runningStart += 1;
  }

  return buckets;
}

export function createTimelineViewCache(params: {
  initialItems: readonly MediaItemDTO[];
  totalCount: number;
  buckets: TimelineDateBucket[];
  timeZone: string;
}): TimelineViewCache {
  const items = new Map<number, MediaItemDTO>();
  const idToIndex = new Map<string, number>();

  for (let i = 0; i < params.initialItems.length; i += 1) {
    const item = params.initialItems[i]!;
    items.set(i, item);
    idToIndex.set(item.id, i);
  }

  return {
    totalCount: params.totalCount,
    buckets: params.buckets,
    items,
    idToIndex,
    timeZone: params.timeZone,
    updatedAt: Date.now(),
  };
}

export function mergeWindowIntoCache(
  cache: TimelineViewCache,
  offset: number,
  windowItems: readonly MediaItemDTO[],
  nextTotalCount?: number,
  nextBuckets?: TimelineDateBucket[],
  nextTimeZone?: string
): TimelineViewCache {
  const items = new Map(cache.items);
  const idToIndex = new Map(cache.idToIndex);

  for (let i = 0; i < windowItems.length; i += 1) {
    const idx = offset + i;
    const item = windowItems[i]!;

    // If an old item occupied this slot with a different ID, remove its stale reverse index
    const previous = items.get(idx);
    if (previous && previous.id !== item.id && idToIndex.get(previous.id) === idx) {
      idToIndex.delete(previous.id);
    }

    items.set(idx, item);
    idToIndex.set(item.id, idx);
  }

  return {
    totalCount: nextTotalCount ?? cache.totalCount,
    buckets: nextBuckets ?? cache.buckets,
    items,
    idToIndex,
    timeZone: nextTimeZone ?? cache.timeZone,
    updatedAt: Date.now(),
  };
}

export function updateMediaItemInCache(
  cache: TimelineViewCache,
  mediaId: string,
  updater: (item: MediaItemDTO) => MediaItemDTO
): TimelineViewCache {
  const index = cache.idToIndex.get(mediaId);
  if (index === undefined) return cache;
  const existing = cache.items.get(index);
  if (!existing) return cache;

  const updated = updater(existing);
  const items = new Map(cache.items);
  items.set(index, updated);

  return {
    ...cache,
    items,
    updatedAt: Date.now(),
  };
}

/**
 * Removes one or more loaded media IDs from the sparse cache, accurately shifting
 * every higher global index and adjusting bucket counts + startIndex offsets in-place.
 */
export function removeMediaIdsFromCache(
  cache: TimelineViewCache,
  mediaIds: readonly string[]
): TimelineViewCache {
  const removedIndices: number[] = [];
  for (const id of mediaIds) {
    const idx = cache.idToIndex.get(id);
    if (idx !== undefined) {
      removedIndices.push(idx);
    }
  }

  if (removedIndices.length === 0) {
    return cache;
  }

  removedIndices.sort((a, b) => a - b);
  const removedSet = new Set(removedIndices);

  const nextItems = new Map<number, MediaItemDTO>();
  const nextIdToIndex = new Map<string, number>();

  for (const [idx, item] of cache.items) {
    if (removedSet.has(idx)) continue;
    // Count how many removed indices are strictly less than idx
    let shift = 0;
    while (shift < removedIndices.length && removedIndices[shift]! < idx) {
      shift += 1;
    }
    const newIdx = idx - shift;
    nextItems.set(newIdx, item);
    nextIdToIndex.set(item.id, newIdx);
  }

  // Update date buckets and recalculate startIndex
  const nextBuckets: TimelineDateBucket[] = [];
  let runningStart = 0;

  for (const bucket of cache.buckets) {
    const bucketEnd = bucket.startIndex + bucket.count;
    let removedInBucket = 0;
    for (const rIdx of removedIndices) {
      if (rIdx >= bucket.startIndex && rIdx < bucketEnd) {
        removedInBucket += 1;
      }
    }
    const remaining = bucket.count - removedInBucket;
    if (remaining > 0) {
      nextBuckets.push({
        dateKey: bucket.dateKey,
        count: remaining,
        startIndex: runningStart,
      });
      runningStart += remaining;
    }
  }

  return {
    ...cache,
    totalCount: Math.max(0, cache.totalCount - removedIndices.length),
    buckets: nextBuckets,
    items: nextItems,
    idToIndex: nextIdToIndex,
    updatedAt: Date.now(),
  };
}

/**
 * Computes deterministic vertical positions for all date-grouped sections.
 */
export function computeVirtualTimelineLayout(params: {
  buckets: readonly TimelineDateBucket[];
  columns: number;
  tileSize: number;
  gap: number;
  headerHeight?: number;
  headerGap?: number;
  sectionGap?: number;
}): VirtualTimelineLayout {
  const {
    buckets,
    columns,
    tileSize,
    gap,
    headerHeight = 24,
    headerGap = 10,
    sectionGap = 32,
  } = params;

  if (buckets.length === 0 || columns <= 0 || tileSize <= 0) {
    return { sections: [], totalHeight: 0 };
  }

  const sections: VirtualSectionLayout[] = [];
  let y = 0;

  for (let i = 0; i < buckets.length; i += 1) {
    const bucket = buckets[i]!;
    const rows = Math.max(1, Math.ceil(bucket.count / columns));
    const gridHeight = rows * tileSize + Math.max(0, rows - 1) * gap;
    const height = headerHeight + headerGap + gridHeight;

    sections.push({
      dateKey: bucket.dateKey,
      count: bucket.count,
      startIndex: bucket.startIndex,
      endIndex: bucket.startIndex + bucket.count,
      rows,
      top: y,
      gridTop: y + headerHeight + headerGap,
      height,
    });

    y += height + (i < buckets.length - 1 ? sectionGap : 0);
  }

  return { sections, totalHeight: y };
}

/**
 * Binary-searches sections intersecting [rangeTop, rangeBottom].
 */
export function findVisibleSections(
  sections: readonly VirtualSectionLayout[],
  rangeTop: number,
  rangeBottom: number
): VirtualSectionLayout[] {
  if (sections.length === 0) return [];

  // Find first section whose bottom >= rangeTop
  let lo = 0;
  let hi = sections.length - 1;
  let firstIdx = sections.length;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sec = sections[mid]!;
    if (sec.top + sec.height >= rangeTop) {
      firstIdx = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }

  const visible: VirtualSectionLayout[] = [];
  for (let i = firstIdx; i < sections.length; i += 1) {
    const sec = sections[i]!;
    if (sec.top > rangeBottom) break;
    visible.push(sec);
  }
  return visible;
}

/**
 * Maps a vertical scroll coordinate (relative to the virtual container's top)
 * to the corresponding global 0-based media item index.
 */
export function getIndexAtScrollY(params: {
  sections: readonly VirtualSectionLayout[];
  targetY: number;
  columns: number;
  tileSize: number;
  gap: number;
  totalCount: number;
}): number {
  const { sections, targetY, columns, tileSize, gap, totalCount } = params;
  if (sections.length === 0 || totalCount <= 0) return 0;
  if (targetY <= 0) return 0;

  // Binary search last section with top <= targetY
  let lo = 0;
  let hi = sections.length - 1;
  let matchIdx = 0;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sections[mid]!.top <= targetY) {
      matchIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  const sec = sections[matchIdx]!;
  const rowStride = tileSize + gap;
  if (targetY < sec.gridTop || rowStride <= 0) {
    return sec.startIndex;
  }

  const row = Math.min(sec.rows - 1, Math.max(0, Math.floor((targetY - sec.gridTop) / rowStride)));
  const indexInSection = Math.min(sec.count - 1, row * columns + Math.floor(columns / 2));
  return Math.min(totalCount - 1, sec.startIndex + indexInSection);
}

/**
 * Maps a global 0-based media item index to its vertical pixel offset inside the virtual container.
 */
export function getScrollYForIndex(params: {
  sections: readonly VirtualSectionLayout[];
  index: number;
  columns: number;
  tileSize: number;
  gap: number;
}): number {
  const { sections, index, columns, tileSize, gap } = params;
  if (sections.length === 0 || index <= 0) return 0;

  let lo = 0;
  let hi = sections.length - 1;
  let matchIdx = sections.length - 1;

  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const sec = sections[mid]!;
    if (index < sec.startIndex) {
      hi = mid - 1;
    } else if (index >= sec.endIndex) {
      lo = mid + 1;
    } else {
      matchIdx = mid;
      break;
    }
  }

  const sec = sections[matchIdx]!;
  const clampedOffset = Math.max(0, Math.min(sec.count - 1, index - sec.startIndex));
  const row = Math.floor(clampedOffset / Math.max(1, columns));
  if (row === 0) {
    return sec.top;
  }
  return sec.gridTop + row * (tileSize + gap);
}

/**
 * Binary-searches the date bucket containing a given global item index.
 */
export function findBucketForIndex(
  buckets: readonly TimelineDateBucket[],
  index: number
): TimelineDateBucket | null {
  if (buckets.length === 0) return null;
  const clamped = Math.max(0, index);

  let lo = 0;
  let hi = buckets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const bucket = buckets[mid]!;
    if (clamped < bucket.startIndex) {
      hi = mid - 1;
    } else if (clamped >= bucket.startIndex + bucket.count) {
      lo = mid + 1;
    } else {
      return bucket;
    }
  }

  return buckets[buckets.length - 1] ?? null;
}

/**
 * Bounded in-memory LRU cache for timeline views (zero localStorage/sessionStorage).
 * Keeps previously fetched windows across filter/sort/album switches in the current session.
 */
export class TimelineViewCacheStore {
  private readonly store = new Map<string, TimelineViewCache>();
  private readonly maxEntries: number;

  constructor(maxEntries = 12) {
    this.maxEntries = maxEntries;
  }

  get(key: string): TimelineViewCache | undefined {
    const existing = this.store.get(key);
    if (!existing) return undefined;
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, existing);
    return existing;
  }

  set(key: string, value: TimelineViewCache): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey !== undefined) {
        this.store.delete(oldestKey);
      }
    }
    this.store.set(key, value);
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  clearExcept(keepKey?: string): void {
    if (!keepKey) {
      this.store.clear();
      return;
    }
    for (const key of Array.from(this.store.keys())) {
      if (key !== keepKey) {
        this.store.delete(key);
      }
    }
  }

  keys(): string[] {
    return Array.from(this.store.keys());
  }
}
