import { describe, expect, it } from 'vitest';
import type { MediaItemDTO, TimelineDateBucket } from '@/lib/media/types';
import {
  computeCenteredWindow,
  computeVirtualTimelineLayout,
  createTimelineViewCache,
  findBucketForIndex,
  findVisibleSections,
  getIndexAtScrollY,
  getScrollYForIndex,
  mergeWindowIntoCache,
  planMissingFetchRanges,
  removeMediaIdsFromCache,
  TIMELINE_BATCH_SIZE,
  TimelineViewCacheStore,
  updateMediaItemInCache,
} from '@/lib/media/window-cache';
import { sanitizeTimeZone } from '@/lib/media/queries';

function makeMedia(index: number, isoDate = '2026-11-20T12:00:00.000Z'): MediaItemDTO {
  return {
    id: `media-${index}`,
    visibilityScope: 'PRIVATE',
    type: 'IMAGE',
    mimeType: 'image/jpeg',
    originalName: `photo-${index}.jpg`,
    sizeBytes: '2048000',
    width: 1920,
    height: 1080,
    durationSec: null,
    takenAt: isoDate,
    uploadedAt: isoDate,
    transcodeStatus: 'READY',
    hasThumb: true,
    hasPreview: true,
    isFavorite: false,
  };
}

function populateRange(map: Map<number, MediaItemDTO>, start: number, end: number): void {
  for (let i = start; i < end; i += 1) {
    map.set(i, makeMedia(i));
  }
}

describe('Windowed sparse timeline cache & fetch planner', () => {
  it('computes exact 500 ± 50 centered window clamped cleanly to library bounds', () => {
    expect(computeCenteredWindow(500, 1000, TIMELINE_BATCH_SIZE)).toEqual({
      start: 450,
      end: 550,
    });
    expect(computeCenteredWindow(0, 1000, TIMELINE_BATCH_SIZE)).toEqual({
      start: 0,
      end: 100,
    });
    expect(computeCenteredWindow(985, 1000, TIMELINE_BATCH_SIZE)).toEqual({
      start: 900,
      end: 1000,
    });
    expect(computeCenteredWindow(20, 60, TIMELINE_BATCH_SIZE)).toEqual({
      start: 0,
      end: 60,
    });
    expect(computeCenteredWindow(0, 0, TIMELINE_BATCH_SIZE)).toEqual({
      start: 0,
      end: 0,
    });
  });

  it('jumps directly to 500 ± 50 without fetching intermediate items and returns 0 fetches on cached revisits', () => {
    const cached = new Map<number, MediaItemDTO>();
    populateRange(cached, 0, 100);

    // Jump straight to 500 -> only fetches [450, 550) (100 items), skipping 100..449
    const jumpPlan = planMissingFetchRanges({
      targetIndex: 500,
      totalCount: 1200,
      cachedItems: cached,
    });
    expect(jumpPlan).toEqual([{ offset: 450, limit: 100 }]);

    // Simulate response merged into cache
    populateRange(cached, 450, 550);

    // Scroll back to 30 -> fully cached, 0 fetches!
    expect(
      planMissingFetchRanges({
        targetIndex: 30,
        totalCount: 1200,
        cachedItems: cached,
      })
    ).toEqual([]);

    // Stay around 500 -> fully cached, 0 fetches!
    expect(
      planMissingFetchRanges({
        targetIndex: 500,
        totalCount: 1200,
        cachedItems: cached,
      })
    ).toEqual([]);
  });

  it('expands sequential edge scrolling to 100-item batches while never re-fetching cached or in-flight ranges', () => {
    const cached = new Map<number, MediaItemDTO>();
    populateRange(cached, 0, 100);

    // Smooth forward scroll to index 75 (needs [25, 125)) -> expands open right edge to [100, 200)
    expect(
      planMissingFetchRanges({
        targetIndex: 75,
        totalCount: 1000,
        cachedItems: cached,
      })
    ).toEqual([{ offset: 100, limit: 100 }]);

    // Smooth backward scroll before cached [450, 550) at index 475 -> expands open left edge to [350, 450)
    const cachedMid = new Map<number, MediaItemDTO>();
    populateRange(cachedMid, 450, 550);
    expect(
      planMissingFetchRanges({
        targetIndex: 475,
        totalCount: 1000,
        cachedItems: cachedMid,
      })
    ).toEqual([{ offset: 350, limit: 100 }]);

    // Bounded hole between [0, 100) and [150, 250) -> only fills exact 50-item gap
    const cachedWithHole = new Map<number, MediaItemDTO>();
    populateRange(cachedWithHole, 0, 100);
    populateRange(cachedWithHole, 150, 250);
    expect(
      planMissingFetchRanges({
        targetIndex: 125,
        totalCount: 1000,
        cachedItems: cachedWithHole,
      })
    ).toEqual([{ offset: 100, limit: 50 }]);

    // Respects in-flight ranges so duplicate concurrent requests are never fired
    expect(
      planMissingFetchRanges({
        targetIndex: 500,
        totalCount: 1000,
        cachedItems: new Map(),
        inFlightRanges: [{ start: 450, end: 550 }],
      })
    ).toEqual([]);
  });

  it('merges sparse windows and accurately shifts indices & buckets on deletions', () => {
    const buckets: TimelineDateBucket[] = [
      { dateKey: '2026-11-20', count: 100, startIndex: 0 },
      { dateKey: '2026-11-19', count: 350, startIndex: 100 },
      { dateKey: '2026-11-18', count: 150, startIndex: 450 },
    ];

    let cache = createTimelineViewCache({
      initialItems: Array.from({ length: 100 }, (_, i) => makeMedia(i)),
      totalCount: 600,
      buckets,
      timeZone: 'UTC',
    });

    // Jump-load [450, 550)
    cache = mergeWindowIntoCache(
      cache,
      450,
      Array.from({ length: 100 }, (_, i) => makeMedia(450 + i))
    );
    expect(cache.items.size).toBe(200);
    expect(cache.items.get(500)?.id).toBe('media-500');
    expect(cache.idToIndex.get('media-500')).toBe(500);

    // Update favorite in-place
    cache = updateMediaItemInCache(cache, 'media-500', (it) => ({ ...it, isFavorite: true }));
    expect(cache.items.get(500)?.isFavorite).toBe(true);

    // Delete 2 items from the first bucket (indices 2 and 50)
    cache = removeMediaIdsFromCache(cache, ['media-2', 'media-50']);
    expect(cache.totalCount).toBe(598);
    expect(cache.buckets[0]).toEqual({ dateKey: '2026-11-20', count: 98, startIndex: 0 });
    expect(cache.buckets[1]).toEqual({ dateKey: '2026-11-19', count: 350, startIndex: 98 });
    expect(cache.buckets[2]).toEqual({ dateKey: '2026-11-18', count: 150, startIndex: 448 });

    // Item that was at 500 shifted cleanly to 498 even across the unloaded gap!
    expect(cache.items.get(498)?.id).toBe('media-500');
    expect(cache.idToIndex.get('media-500')).toBe(498);
    expect(cache.idToIndex.has('media-2')).toBe(false);
  });

  it('maps virtual scroll positions cleanly to and from global indices and date buckets', () => {
    const buckets: TimelineDateBucket[] = [
      { dateKey: '2026-11-20', count: 120, startIndex: 0 },
      { dateKey: '2026-11-19', count: 300, startIndex: 120 },
      { dateKey: '2026-11-18', count: 280, startIndex: 420 },
    ];

    const layout = computeVirtualTimelineLayout({
      buckets,
      columns: 6,
      tileSize: 160,
      gap: 8,
    });
    expect(layout.sections).toHaveLength(3);
    expect(layout.totalHeight).toBeGreaterThan(0);

    const y500 = getScrollYForIndex({
      sections: layout.sections,
      index: 500,
      columns: 6,
      tileSize: 160,
      gap: 8,
    });
    const resolvedIdx = getIndexAtScrollY({
      sections: layout.sections,
      targetY: y500 + 10,
      columns: 6,
      tileSize: 160,
      gap: 8,
      totalCount: 700,
    });
    // Within the same 6-column row as index 500
    expect(Math.abs(resolvedIdx - 500)).toBeLessThanOrEqual(6);

    const visibleAt500 = findVisibleSections(layout.sections, y500, y500 + 800);
    expect(visibleAt500.map((s) => s.dateKey)).toContain('2026-11-18');
    expect(visibleAt500.map((s) => s.dateKey)).not.toContain('2026-11-20');

    expect(findBucketForIndex(buckets, 500)?.dateKey).toBe('2026-11-18');
    expect(findBucketForIndex(buckets, 10)?.dateKey).toBe('2026-11-20');
  });

  it('evicts least-recently-used views in TimelineViewCacheStore and sanitizes timezones', () => {
    const store = new TimelineViewCacheStore(2);
    const makeEmpty = () =>
      createTimelineViewCache({
        initialItems: [],
        totalCount: 0,
        buckets: [],
        timeZone: 'UTC',
      });

    store.set('a', makeEmpty());
    store.set('b', makeEmpty());
    // Touch 'a' so 'b' becomes LRU
    expect(store.get('a')).toBeDefined();
    store.set('c', makeEmpty());

    expect(store.keys()).toEqual(['a', 'c']);
    expect(store.get('b')).toBeUndefined();

    expect(sanitizeTimeZone('Asia/Bangkok')).toBe('Asia/Bangkok');
    expect(sanitizeTimeZone('UTC')).toBe('UTC');
    expect(sanitizeTimeZone('Invalid/Zone')).toBe('UTC');
    expect(sanitizeTimeZone("UTC'; DROP TABLE media;--")).toBe('UTC');
  });
});
