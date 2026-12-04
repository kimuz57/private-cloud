'use client';

import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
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
  formatDateKeyHeaderLabel,
  formatDateKeyShortLabel,
  formatDuration,
  groupMediaByDate,
  type AlbumDTO,
  type MediaItemDTO,
  type TimelineDateBucket,
} from '@/lib/media/types';
import {
  buildLocalBucketsFromItems,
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
  type IndexInterval,
  type TimelineViewCache,
} from '@/lib/media/window-cache';
import { UploadManager } from '@/components/upload-manager';
import { MediaLightbox } from '@/components/media-lightbox';
import { AddToAlbumModal, AlbumFormModal } from '@/components/album-modal';

type MediaFilter = 'ALL' | 'IMAGE' | 'VIDEO' | 'FAVORITES';
type SortOrder = 'desc' | 'asc';

interface TimelineGalleryProps {
  initialItems: MediaItemDTO[];
  initialTotalCount: number;
  initialBuckets: TimelineDateBucket[];
  initialTimeZone: string;
  initialAlbums: AlbumDTO[];
  isReadOnly: boolean;
  isAdmin?: boolean;
  albumId?: string | null;
  albumName?: string | null;
  headerSlot?: React.ReactNode;
}

interface InFlightFetch {
  viewKey: string;
  start: number;
  end: number;
  controller: AbortController;
}

const FILTER_TABS = [
  { id: 'ALL', label: 'All', Icon: null },
  { id: 'IMAGE', label: 'Photos', Icon: ImageIcon },
  { id: 'VIDEO', label: 'Videos', Icon: Film },
  { id: 'FAVORITES', label: 'Favorites', Icon: Heart },
] as const;

const HEADER_HEIGHT = 24;
const HEADER_GAP = 10;
const SECTION_GAP = 32;
const VIRTUAL_OVERSCAN_PX = 480;
const SCROLL_FETCH_DEBOUNCE_MS = 120;

function getGridMetrics(containerWidth: number): {
  columns: number;
  gap: number;
  tileSize: number;
} {
  const columns =
    containerWidth >= 960 ? 6 : containerWidth >= 704 ? 5 : containerWidth >= 576 ? 4 : 3;
  const gap = containerWidth >= 576 ? 8 : 6;
  const tileSize = Math.max(64, Math.floor((containerWidth - gap * (columns - 1)) / columns));
  return { columns, gap, tileSize };
}

function getBrowserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

interface MediaTileProps {
  item: MediaItemDTO;
  globalIndex: number;
  isSelected: boolean;
  selectMode: boolean;
  hasAnySelection: boolean;
  isReadOnly: boolean;
  alreadyLoadedThumb: boolean;
  onThumbLoaded: (mediaId: string) => void;
  onOpen: (globalIndex: number) => void;
  onToggleSelect: (mediaId: string, enableSelectMode: boolean) => void;
  onToggleFavorite: (mediaId: string, nextValue: boolean) => void;
}

const MediaTile = memo(function MediaTile({
  item,
  globalIndex,
  isSelected,
  selectMode,
  hasAnySelection,
  isReadOnly,
  alreadyLoadedThumb,
  onThumbLoaded,
  onOpen,
  onToggleSelect,
  onToggleFavorite,
}: MediaTileProps) {
  const [imgLoaded, setImgLoaded] = useState(alreadyLoadedThumb);

  useEffect(() => {
    if (alreadyLoadedThumb) {
      setImgLoaded(true);
    }
  }, [alreadyLoadedThumb, item.id]);

  return (
    <div
      className={`group relative aspect-square overflow-hidden rounded-xl bg-[var(--bg-elevated)] transition-transform ${
        isSelected
          ? 'ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--bg-canvas)]'
          : ''
      }`}
    >
      <button
        type="button"
        draggable={false}
        onDragStart={(e) => e.preventDefault()}
        onClick={() => {
          if (selectMode || hasAnySelection) {
            onToggleSelect(item.id, false);
          } else {
            onOpen(globalIndex);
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
            loading="eager"
            decoding="async"
            draggable={false}
            width={400}
            height={400}
            onLoad={() => {
              if (!imgLoaded) setImgLoaded(true);
              onThumbLoaded(item.id);
            }}
            className={`no-native-drag pointer-events-none h-full w-full object-cover transition-[transform,opacity] duration-200 ${
              imgLoaded ? 'opacity-100' : 'opacity-0'
            } ${isSelected ? 'scale-95 rounded-lg' : 'group-hover:scale-[1.03]'}`}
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
            onToggleSelect(item.id, !selectMode);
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
            onToggleFavorite(item.id, !item.isFavorite);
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
});

export function TimelineGallery({
  initialItems,
  initialTotalCount,
  initialBuckets,
  initialTimeZone,
  initialAlbums,
  isReadOnly,
  isAdmin = false,
  albumId = null,
  albumName = null,
  headerSlot,
}: TimelineGalleryProps) {
  const initialViewKey = `${albumId ?? 'all'}|ALL|desc`;

  const [filter, setFilter] = useState<MediaFilter>('ALL');
  const [sort, setSort] = useState<SortOrder>('desc');
  const activeViewKey = `${albumId ?? 'all'}|${filter}|${sort}`;

  // Pure in-memory LRU cache across filter/sort views (zero localStorage/sessionStorage)
  const viewCacheStoreRef = useRef<TimelineViewCacheStore | null>(null);
  if (!viewCacheStoreRef.current) {
    viewCacheStoreRef.current = new TimelineViewCacheStore(12);
    viewCacheStoreRef.current.set(
      initialViewKey,
      createTimelineViewCache({
        initialItems,
        totalCount: initialTotalCount,
        buckets: initialBuckets,
        timeZone: initialTimeZone,
      })
    );
  }

  const [viewCache, setViewCache] = useState<TimelineViewCache>(() =>
    viewCacheStoreRef.current!.get(initialViewKey)!
  );
  const viewCacheRef = useRef<TimelineViewCache>(viewCache);
  viewCacheRef.current = viewCache;

  const activeViewKeyRef = useRef<string>(activeViewKey);
  activeViewKeyRef.current = activeViewKey;

  const [albums, setAlbums] = useState<AlbumDTO[]>(initialAlbums);
  const [loadingFeed, setLoadingFeed] = useState(false);
  const [activeFetchCount, setActiveFetchCount] = useState(0);

  // Virtualization & viewport measurement
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [viewport, setViewport] = useState({
    relativeTop: 0,
    relativeBottom: 1200,
    centerIndex: 0,
  });

  // Scrubber interaction state
  const scrubberTrackRef = useRef<HTMLDivElement>(null);
  const [scrubberState, setScrubberState] = useState<{
    dragging: boolean;
    targetIndex: number;
    ratio: number;
  } | null>(null);

  // Track already-decoded thumbnail IDs in RAM so returning tiles paint without shimmer
  const loadedThumbIdsRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef<Map<string, InFlightFetch>>(new Map());
  const scrollFetchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isInitialMountRef = useRef(true);
  const clientTzRef = useRef<string>(initialTimeZone);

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

  const showToast = useCallback((message: string) => {
    setToast(message);
    setTimeout(() => {
      setToast((prev) => (prev === message ? null : prev));
    }, 3000);
  }, []);

  const commitViewCache = useCallback(
    (viewKey: string, updater: (prev: TimelineViewCache) => TimelineViewCache) => {
      setViewCache((prev) => {
        if (activeViewKeyRef.current !== viewKey) return prev;
        const next = updater(prev);
        viewCacheStoreRef.current!.set(viewKey, next);
        viewCacheRef.current = next;
        return next;
      });
    },
    []
  );

  const abortAllInFlight = useCallback(() => {
    if (scrollFetchTimerRef.current) {
      clearTimeout(scrollFetchTimerRef.current);
      scrollFetchTimerRef.current = null;
    }
    for (const entry of inFlightRef.current.values()) {
      entry.controller.abort();
    }
    inFlightRef.current.clear();
    setActiveFetchCount(0);
  }, []);

  const buildWindowUrl = useCallback(
    (opts: {
      offset: number;
      limit: number;
      includeBuckets?: boolean;
      targetFilter?: MediaFilter;
      targetSort?: SortOrder;
    }) => {
      const f = opts.targetFilter ?? filter;
      const s = opts.targetSort ?? sort;
      const params = new URLSearchParams();
      params.set('sort', s);
      params.set('offset', String(opts.offset));
      params.set('limit', String(opts.limit));
      params.set('type', f === 'IMAGE' || f === 'VIDEO' ? f : 'ALL');
      if (f === 'FAVORITES') {
        params.set('favoritesOnly', 'true');
      }
      if (albumId) {
        params.set('albumId', albumId);
      }
      if (opts.includeBuckets) {
        params.set('includeBuckets', '1');
        params.set('tz', clientTzRef.current);
      }
      return `/api/media?${params.toString()}`;
    },
    [albumId, filter, sort]
  );

  const fetchWindowRanges = useCallback(
    async (
      targetIndex: number,
      options?: {
        immediate?: boolean;
        viewKey?: string;
        targetFilter?: MediaFilter;
        targetSort?: SortOrder;
      }
    ) => {
      const targetViewKey = options?.viewKey ?? activeViewKeyRef.current;

      const executeFetches = () => {
        const currentCache = viewCacheRef.current;
        if (activeViewKeyRef.current !== targetViewKey || currentCache.totalCount <= 0) {
          return;
        }

        // Abort any obsolete in-flight requests far away from the settled target position
        for (const [reqKey, entry] of Array.from(inFlightRef.current.entries())) {
          const isFarAway =
            entry.viewKey !== targetViewKey ||
            entry.end < targetIndex - TIMELINE_BATCH_SIZE * 1.5 ||
            entry.start > targetIndex + TIMELINE_BATCH_SIZE * 1.5;
          if (isFarAway) {
            entry.controller.abort();
            inFlightRef.current.delete(reqKey);
          }
        }
        setActiveFetchCount(inFlightRef.current.size);

        const activeInFlightIntervals: IndexInterval[] = [];
        for (const entry of inFlightRef.current.values()) {
          if (entry.viewKey === targetViewKey) {
            activeInFlightIntervals.push({ start: entry.start, end: entry.end });
          }
        }

        const planned = planMissingFetchRanges({
          targetIndex,
          totalCount: currentCache.totalCount,
          cachedItems: currentCache.items,
          inFlightRanges: activeInFlightIntervals,
          batchSize: TIMELINE_BATCH_SIZE,
        });

        if (planned.length === 0) {
          return;
        }

        for (const range of planned) {
          const reqKey = `${targetViewKey}:${range.offset}:${range.limit}`;
          if (inFlightRef.current.has(reqKey)) continue;

          const controller = new AbortController();
          inFlightRef.current.set(reqKey, {
            viewKey: targetViewKey,
            start: range.offset,
            end: range.offset + range.limit,
            controller,
          });
          setActiveFetchCount(inFlightRef.current.size);

          const url = buildWindowUrl({
            offset: range.offset,
            limit: range.limit,
            targetFilter: options?.targetFilter,
            targetSort: options?.targetSort,
          });

          fetch(url, { signal: controller.signal })
            .then((res) => (res.ok ? res.json() : null))
            .then((data: { items?: MediaItemDTO[]; offset?: number } | null) => {
              if (!data?.items || activeViewKeyRef.current !== targetViewKey) return;
              const responseOffset = typeof data.offset === 'number' ? data.offset : range.offset;
              commitViewCache(targetViewKey, (prev) =>
                mergeWindowIntoCache(prev, responseOffset, data.items!)
              );
            })
            .catch((err: unknown) => {
              if ((err as { name?: string })?.name === 'AbortError') return;
              // Silently ignore transient network glitches; next scroll will retry cleanly
            })
            .finally(() => {
              inFlightRef.current.delete(reqKey);
              setActiveFetchCount(inFlightRef.current.size);
            });
        }
      };

      if (scrollFetchTimerRef.current) {
        clearTimeout(scrollFetchTimerRef.current);
        scrollFetchTimerRef.current = null;
      }

      if (options?.immediate) {
        executeFetches();
      } else {
        scrollFetchTimerRef.current = setTimeout(() => {
          scrollFetchTimerRef.current = null;
          executeFetches();
        }, SCROLL_FETCH_DEBOUNCE_MS);
      }
    },
    [buildWindowUrl, commitViewCache]
  );

  // Align initial SSR buckets with browser local timezone on mount without re-fetching the first 100 items
  useEffect(() => {
    const browserTz = getBrowserTimeZone();
    clientTzRef.current = browserTz;

    const current = viewCacheRef.current;
    if (current.totalCount <= current.items.size) {
      // Every item is already cached locally; derive exact local buckets with zero network I/O
      const orderedItems: MediaItemDTO[] = [];
      for (let i = 0; i < current.totalCount; i += 1) {
        const it = current.items.get(i);
        if (it) orderedItems.push(it);
      }
      const localBuckets = buildLocalBucketsFromItems(orderedItems);
      commitViewCache(initialViewKey, (prev) => ({
        ...prev,
        buckets: localBuckets,
        timeZone: browserTz,
      }));
      return;
    }

    if (browserTz === initialTimeZone) {
      return;
    }

    // Large library (> 100 items) and local timezone differs from SSR UTC:
    // fetch only the lightweight date bucket skeleton (limit=0) while preserving cached items 0..99
    let cancelled = false;
    fetch(buildWindowUrl({ offset: 0, limit: 0, includeBuckets: true }))
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            totalCount?: number;
            buckets?: TimelineDateBucket[];
            timeZone?: string;
          } | null
        ) => {
          if (cancelled || !data?.buckets) return;
          commitViewCache(initialViewKey, (prev) => ({
            ...prev,
            totalCount: data.totalCount ?? prev.totalCount,
            buckets: data.buckets!,
            timeZone: data.timeZone ?? browserTz,
          }));
        }
      )
      .catch(() => {
        // Keep UTC buckets if transient error occurs
      });

    return () => {
      cancelled = true;
    };
    // Run once on mount for SSR hydration timezone alignment
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Measure gallery width via ResizeObserver
  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;

    const updateWidth = () => {
      const nextWidth = node.clientWidth;
      if (nextWidth > 0) {
        setContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
      }
    };

    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Switch filter or sort: reuse in-memory cached view immediately or load first 100 + buckets
  useEffect(() => {
    if (isInitialMountRef.current) {
      isInitialMountRef.current = false;
      return;
    }

    abortAllInFlight();
    setSelectedIds(new Set());
    setConfirmBatchTrash(false);
    setLightboxIndex(null);

    const cachedView = viewCacheStoreRef.current!.get(activeViewKey);
    if (cachedView) {
      setViewCache(cachedView);
      viewCacheRef.current = cachedView;
      setLoadingFeed(false);
      setViewport((prev) => ({ ...prev, relativeTop: 0, centerIndex: 0 }));
      return;
    }

    let cancelled = false;
    setLoadingFeed(true);

    fetch(buildWindowUrl({ offset: 0, limit: TIMELINE_BATCH_SIZE, includeBuckets: true }))
      .then((res) => (res.ok ? res.json() : null))
      .then(
        (
          data: {
            items?: MediaItemDTO[];
            totalCount?: number;
            buckets?: TimelineDateBucket[];
            timeZone?: string;
          } | null
        ) => {
          if (cancelled || !data?.items) return;
          const total = data.totalCount ?? data.items.length;
          const buckets =
            total <= data.items.length
              ? buildLocalBucketsFromItems(data.items)
              : (data.buckets ?? buildLocalBucketsFromItems(data.items));
          const created = createTimelineViewCache({
            initialItems: data.items,
            totalCount: total,
            buckets,
            timeZone: data.timeZone ?? clientTzRef.current,
          });
          viewCacheStoreRef.current!.set(activeViewKey, created);
          viewCacheRef.current = created;
          setViewCache(created);
          setViewport((prev) => ({ ...prev, relativeTop: 0, centerIndex: 0 }));
        }
      )
      .finally(() => {
        if (!cancelled) setLoadingFeed(false);
      });

    return () => {
      cancelled = true;
    };
  }, [abortAllInFlight, activeViewKey, buildWindowUrl]);

  // Clean up timers & in-flight requests on unmount
  useEffect(() => {
    return () => {
      abortAllInFlight();
    };
  }, [abortAllInFlight]);

  const gridMetrics = useMemo(
    () => (containerWidth > 0 ? getGridMetrics(containerWidth) : null),
    [containerWidth]
  );

  const layout = useMemo(() => {
    if (!gridMetrics) return { sections: [], totalHeight: 0 };
    return computeVirtualTimelineLayout({
      buckets: viewCache.buckets,
      columns: gridMetrics.columns,
      tileSize: gridMetrics.tileSize,
      gap: gridMetrics.gap,
      headerHeight: HEADER_HEIGHT,
      headerGap: HEADER_GAP,
      sectionGap: SECTION_GAP,
    });
  }, [gridMetrics, viewCache.buckets]);

  // Keep layout & metrics in refs so passive scroll listener never re-binds unnecessarily
  const layoutRef = useRef(layout);
  layoutRef.current = layout;
  const gridMetricsRef = useRef(gridMetrics);
  gridMetricsRef.current = gridMetrics;

  // Passive window scroll & resize tracking (requestAnimationFrame throttled)
  useEffect(() => {
    if (!gridMetrics) return;

    let rafId: number | null = null;

    const measureViewport = () => {
      rafId = null;
      const node = containerRef.current;
      const metrics = gridMetricsRef.current;
      const currentLayout = layoutRef.current;
      if (!node || !metrics) return;

      const rect = node.getBoundingClientRect();
      const relativeTop = Math.max(0, -rect.top);
      const relativeBottom = Math.max(relativeTop + window.innerHeight, window.innerHeight - rect.top);
      const centerY = relativeTop + window.innerHeight * 0.5;

      const centerIndex = getIndexAtScrollY({
        sections: currentLayout.sections,
        targetY: centerY,
        columns: metrics.columns,
        tileSize: metrics.tileSize,
        gap: metrics.gap,
        totalCount: viewCacheRef.current.totalCount,
      });

      setViewport((prev) => {
        if (
          Math.abs(prev.relativeTop - relativeTop) < 8 &&
          Math.abs(prev.relativeBottom - relativeBottom) < 8 &&
          prev.centerIndex === centerIndex
        ) {
          return prev;
        }
        return { relativeTop, relativeBottom, centerIndex };
      });
    };

    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(measureViewport);
    };

    measureViewport();
    window.addEventListener('scroll', scheduleMeasure, { passive: true });
    window.addEventListener('resize', scheduleMeasure, { passive: true });

    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', scheduleMeasure);
      window.removeEventListener('resize', scheduleMeasure);
    };
  }, [gridMetrics, viewCache.totalCount]);

  // Trigger windowed fetch (center ± 50) whenever viewport moves onto uncached slots
  useEffect(() => {
    if (loadingFeed || viewCache.totalCount <= 0) return;
    if (scrubberState?.dragging) return; // Wait for scrubber release to avoid intermediate spam
    void fetchWindowRanges(viewport.centerIndex, { immediate: false });
  }, [
    fetchWindowRanges,
    loadingFeed,
    scrubberState?.dragging,
    viewCache.totalCount,
    viewport.centerIndex,
  ]);

  // Ensure Lightbox navigation immediately fetches the centered window around activeIndex
  useEffect(() => {
    if (lightboxIndex === null) return;
    void fetchWindowRanges(lightboxIndex, { immediate: true });
  }, [fetchWindowRanges, lightboxIndex]);

  // Gently poll currently loaded pending videos without re-fetching the whole feed
  const pendingVideoIds = useMemo(() => {
    const ids: string[] = [];
    for (const item of viewCache.items.values()) {
      if (
        item.type === 'VIDEO' &&
        (item.transcodeStatus === 'PENDING' || item.transcodeStatus === 'PROCESSING')
      ) {
        ids.push(item.id);
        if (ids.length >= 10) break;
      }
    }
    return ids;
  }, [viewCache.items]);

  const pendingVideoKey = pendingVideoIds.join(',');

  useEffect(() => {
    if (!pendingVideoKey) return;
    const idsToPoll = pendingVideoKey.split(',');
    const targetViewKey = activeViewKey;

    const timer = setInterval(async () => {
      try {
        const results = await Promise.all(
          idsToPoll.map(async (id) => {
            const res = await fetch(`/api/media/${id}`);
            if (!res.ok) return null;
            const data = (await res.json()) as { media?: MediaItemDTO };
            return data.media ?? null;
          })
        );
        const freshItems = results.filter((m): m is MediaItemDTO => m !== null);
        if (freshItems.length === 0) return;
        commitViewCache(targetViewKey, (prev) => {
          let next = prev;
          for (const fresh of freshItems) {
            next = updateMediaItemInCache(next, fresh.id, () => fresh);
          }
          return next;
        });
      } catch {
        // Ignore transient poll errors
      }
    }, 5000);

    return () => clearInterval(timer);
  }, [activeViewKey, commitViewCache, pendingVideoKey]);

  const refreshActiveViewFromServer = useCallback(async () => {
    const targetViewKey = activeViewKeyRef.current;
    abortAllInFlight();
    viewCacheStoreRef.current!.clearExcept();

    try {
      const res = await fetch(
        buildWindowUrl({ offset: 0, limit: TIMELINE_BATCH_SIZE, includeBuckets: true })
      );
      if (!res.ok) return;
      const data = (await res.json()) as {
        items?: MediaItemDTO[];
        totalCount?: number;
        buckets?: TimelineDateBucket[];
        timeZone?: string;
      };
      if (!data.items || activeViewKeyRef.current !== targetViewKey) return;
      const total = data.totalCount ?? data.items.length;
      const buckets =
        total <= data.items.length
          ? buildLocalBucketsFromItems(data.items)
          : (data.buckets ?? buildLocalBucketsFromItems(data.items));
      const refreshed = createTimelineViewCache({
        initialItems: data.items,
        totalCount: total,
        buckets,
        timeZone: data.timeZone ?? clientTzRef.current,
      });
      viewCacheStoreRef.current!.set(targetViewKey, refreshed);
      viewCacheRef.current = refreshed;
      setViewCache(refreshed);
    } catch {
      // Ignore refresh failure
    }
  }, [abortAllInFlight, buildWindowUrl]);

  const handleMediaUploaded = useCallback(
    (uploaded: MediaItemDTO, duplicate: boolean) => {
      if (duplicate) {
        showToast('Duplicate skipped — linked existing item.');
      }

      if (filter === 'IMAGE' && uploaded.type !== 'IMAGE') {
        viewCacheStoreRef.current!.clearExcept(activeViewKey);
        return;
      }
      if (filter === 'VIDEO' && uploaded.type !== 'VIDEO') {
        viewCacheStoreRef.current!.clearExcept(activeViewKey);
        return;
      }
      if (filter === 'FAVORITES') {
        viewCacheStoreRef.current!.clearExcept(activeViewKey);
        return;
      }

      // Invalidate other cached views because total counts changed
      viewCacheStoreRef.current!.clearExcept(activeViewKey);

      const current = viewCacheRef.current;
      if (current.totalCount <= current.items.size) {
        // Full view is cached locally — insert and re-sort in memory with zero network calls
        const list: MediaItemDTO[] = [];
        for (let i = 0; i < current.totalCount; i += 1) {
          const existing = current.items.get(i);
          if (existing && existing.id !== uploaded.id) {
            list.push(existing);
          }
        }
        list.push(uploaded);
        list.sort((a, b) => {
          const diff = new Date(a.takenAt).getTime() - new Date(b.takenAt).getTime();
          if (diff !== 0) return sort === 'desc' ? -diff : diff;
          return sort === 'desc' ? b.id.localeCompare(a.id) : a.id.localeCompare(b.id);
        });
        const rebuilt = createTimelineViewCache({
          initialItems: list,
          totalCount: list.length,
          buckets: buildLocalBucketsFromItems(list),
          timeZone: clientTzRef.current,
        });
        viewCacheStoreRef.current!.set(activeViewKey, rebuilt);
        viewCacheRef.current = rebuilt;
        setViewCache(rebuilt);
      } else {
        // Sparse large library: refresh bucket skeleton + initial window cleanly
        void refreshActiveViewFromServer();
      }
    },
    [activeViewKey, filter, refreshActiveViewFromServer, showToast, sort]
  );

  const handleThumbLoaded = useCallback((mediaId: string) => {
    loadedThumbIdsRef.current.add(mediaId);
  }, []);

  const handleToggleSelect = useCallback((mediaId: string, enableSelectMode: boolean) => {
    if (enableSelectMode) {
      setSelectMode(true);
    }
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(mediaId)) {
        next.delete(mediaId);
      } else {
        next.add(mediaId);
      }
      return next;
    });
  }, []);

  const clearSelection = useCallback(() => {
    setSelectedIds(new Set());
    setSelectMode(false);
    setConfirmBatchTrash(false);
  }, []);

  const handleToggleFavorite = useCallback(
    async (mediaId: string, nextValue: boolean) => {
      if (isReadOnly) return;

      const targetViewKey = activeViewKey;
      const previousCache = viewCacheRef.current;

      // Invalidate FAVORITES view cache whenever favorite status changes
      if (filter !== 'FAVORITES') {
        viewCacheStoreRef.current!.delete(`${albumId ?? 'all'}|FAVORITES|desc`);
        viewCacheStoreRef.current!.delete(`${albumId ?? 'all'}|FAVORITES|asc`);
      } else {
        viewCacheStoreRef.current!.clearExcept(targetViewKey);
      }

      // Optimistic UI update
      commitViewCache(targetViewKey, (prev) => {
        if (filter === 'FAVORITES' && !nextValue) {
          return removeMediaIdsFromCache(prev, [mediaId]);
        }
        return updateMediaItemInCache(prev, mediaId, (item) => ({
          ...item,
          isFavorite: nextValue,
        }));
      });

      const res = await fetch(`/api/media/${mediaId}/favorite`, {
        method: nextValue ? 'POST' : 'DELETE',
      });

      if (!res.ok) {
        // Roll back on failure
        commitViewCache(targetViewKey, () => previousCache);
        showToast('Could not update favorite.');
      }
    },
    [activeViewKey, albumId, commitViewCache, filter, isReadOnly, showToast]
  );

  const handleTrashSingle = useCallback(
    async (mediaId: string) => {
      const res = await fetch(`/api/media/${mediaId}`, { method: 'DELETE' });
      if (!res.ok) {
        showToast('Failed to move item to trash.');
        return;
      }

      const targetViewKey = activeViewKey;
      viewCacheStoreRef.current!.clearExcept(targetViewKey);

      commitViewCache(targetViewKey, (prev) => {
        const next = removeMediaIdsFromCache(prev, [mediaId]);
        setLightboxIndex((curr) => {
          if (curr === null) return null;
          if (next.totalCount === 0) return null;
          return Math.min(curr, next.totalCount - 1);
        });
        return next;
      });
      showToast('Moved to Trash (recoverable for 30 days).');
    },
    [activeViewKey, commitViewCache, showToast]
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
      const targetViewKey = activeViewKey;
      viewCacheStoreRef.current!.clearExcept(targetViewKey);
      commitViewCache(targetViewKey, (prev) => removeMediaIdsFromCache(prev, ids));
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
      const targetViewKey = activeViewKey;
      viewCacheStoreRef.current!.clearExcept(targetViewKey);
      commitViewCache(targetViewKey, (prev) => removeMediaIdsFromCache(prev, ids));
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
      commitViewCache(activeViewKey, (prev) =>
        updateMediaItemInCache(prev, mediaId, (item) => ({
          ...item,
          visibilityScope: scope,
        }))
      );
      showToast(`Visibility set to ${scope}.`);
    },
    [activeViewKey, commitViewCache, isAdmin, showToast]
  );

  // Scrubber pointer interaction: jump directly to any index 0..totalCount-1
  const jumpToScrubberPointer = useCallback(
    (clientY: number, commitFetch: boolean) => {
      const track = scrubberTrackRef.current;
      const node = containerRef.current;
      const metrics = gridMetricsRef.current;
      const total = viewCacheRef.current.totalCount;
      if (!track || !node || !metrics || total <= 1) return;

      const rect = track.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / Math.max(1, rect.height)));
      const targetIndex = Math.round(ratio * (total - 1));

      const targetOffsetInContainer = getScrollYForIndex({
        sections: layoutRef.current.sections,
        index: targetIndex,
        columns: metrics.columns,
        tileSize: metrics.tileSize,
        gap: metrics.gap,
      });

      const containerDocTop = node.getBoundingClientRect().top + window.scrollY;
      const desiredScrollY = Math.max(
        0,
        containerDocTop + targetOffsetInContainer - window.innerHeight * 0.35
      );
      window.scrollTo({ top: desiredScrollY, behavior: 'auto' });

      if (commitFetch) {
        setScrubberState(null);
        void fetchWindowRanges(targetIndex, { immediate: true });
      } else {
        setScrubberState({ dragging: true, targetIndex, ratio });
      }
    },
    [fetchWindowRanges]
  );

  const handleScrubberPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    jumpToScrubberPointer(e.clientY, false);
  };

  const handleScrubberPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubberState?.dragging) return;
    jumpToScrubberPointer(e.clientY, false);
  };

  const handleScrubberPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!scrubberState?.dragging) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    jumpToScrubberPointer(e.clientY, true);
  };

  // SSR fallback grouping before ResizeObserver measures containerWidth
  const ssrFallbackGroups = useMemo(() => {
    if (gridMetrics) return [];
    const list: MediaItemDTO[] = [];
    for (let i = 0; i < Math.min(viewCache.totalCount, TIMELINE_BATCH_SIZE); i += 1) {
      const it = viewCache.items.get(i);
      if (it) list.push(it);
    }
    return groupMediaByDate(list);
  }, [gridMetrics, viewCache.items, viewCache.totalCount]);

  // Visible virtual sections (binary search O(log S))
  const visibleSections = useMemo(() => {
    if (!gridMetrics || layout.sections.length === 0) return [];
    const rangeTop = Math.max(0, viewport.relativeTop - VIRTUAL_OVERSCAN_PX);
    const rangeBottom = viewport.relativeBottom + VIRTUAL_OVERSCAN_PX;
    return findVisibleSections(layout.sections, rangeTop, rangeBottom);
  }, [gridMetrics, layout.sections, viewport.relativeBottom, viewport.relativeTop]);

  const activeScrubberIndex = scrubberState?.dragging
    ? scrubberState.targetIndex
    : viewport.centerIndex;
  const activeScrubberRatio =
    scrubberState?.dragging
      ? scrubberState.ratio
      : viewCache.totalCount > 1
        ? Math.max(0, Math.min(1, viewport.centerIndex / (viewCache.totalCount - 1)))
        : 0;
  const activeScrubberBucket = useMemo(
    () => findBucketForIndex(viewCache.buckets, activeScrubberIndex),
    [activeScrubberIndex, viewCache.buckets]
  );

  const selectedArray = useMemo(() => Array.from(selectedIds), [selectedIds]);
  const showSelectionBar = selectedArray.length > 0;
  const hasAnySelection = selectedIds.size > 0;
  const isSparseLibrary = viewCache.totalCount > TIMELINE_BATCH_SIZE;
  const lightboxItem =
    lightboxIndex !== null ? (viewCache.items.get(lightboxIndex) ?? null) : null;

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
        <div className="flex flex-wrap items-center gap-2.5">
          <div
            role="tablist"
            aria-label="Filter media"
            className="inline-flex flex-wrap items-center gap-1 rounded-xl border bg-[var(--bg-surface)] p-1"
          >
            {FILTER_TABS.map(({ id, label, Icon }) => {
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

          {viewCache.totalCount > 0 && (
            <div className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)] tabular-nums">
              <span>
                {viewCache.totalCount.toLocaleString()} item
                {viewCache.totalCount === 1 ? '' : 's'}
              </span>
              {isSparseLibrary && (
                <span className="hidden text-[var(--text-muted)]/80 sm:inline">
                  · {viewCache.items.size.toLocaleString()} cached
                </span>
              )}
              {activeFetchCount > 0 && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-[var(--accent)]"
                  aria-label="Loading media window"
                />
              )}
            </div>
          )}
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

          {!isReadOnly && viewCache.totalCount > 0 && (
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
      <div ref={containerRef} className="relative min-h-[240px]">
        {loadingFeed ? (
          <div className="flex items-center justify-center py-24 text-sm text-[var(--text-muted)]">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Loading library…</span>
          </div>
        ) : viewCache.totalCount === 0 ? (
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
        ) : gridMetrics ? (
          /* Row-level Virtualized Sparse Timeline Canvas */
          <div className="relative w-full" style={{ height: `${layout.totalHeight}px` }}>
            {visibleSections.map((section) => {
              const rowStride = gridMetrics.tileSize + gridMetrics.gap;
              const overscanTop = Math.max(0, viewport.relativeTop - VIRTUAL_OVERSCAN_PX);
              const overscanBottom = viewport.relativeBottom + VIRTUAL_OVERSCAN_PX;

              const firstRow = Math.max(
                0,
                Math.floor((overscanTop - section.gridTop) / rowStride)
              );
              const lastRow = Math.min(
                section.rows - 1,
                Math.max(0, Math.floor((overscanBottom - section.gridTop) / rowStride))
              );

              const slotStart = section.startIndex + firstRow * gridMetrics.columns;
              const slotEnd = Math.min(
                section.endIndex,
                section.startIndex + (lastRow + 1) * gridMetrics.columns
              );
              const gridHeight =
                section.rows * gridMetrics.tileSize +
                Math.max(0, section.rows - 1) * gridMetrics.gap;

              const slots: number[] = [];
              for (let idx = slotStart; idx < slotEnd; idx += 1) {
                slots.push(idx);
              }

              const label = formatDateKeyHeaderLabel(section.dateKey);

              return (
                <section
                  key={`${section.dateKey}-${section.startIndex}`}
                  aria-label={label}
                  className="absolute right-0 left-0"
                  style={{
                    transform: `translate3d(0, ${section.top}px, 0)`,
                    height: `${section.height}px`,
                  }}
                >
                  <div
                    className="flex items-baseline justify-between gap-2"
                    style={{ height: `${HEADER_HEIGHT}px`, marginBottom: `${HEADER_GAP}px` }}
                  >
                    <h2 className="truncate text-sm font-semibold tracking-tight text-[var(--text-primary)]">
                      {label}
                    </h2>
                    <span className="shrink-0 text-xs text-[var(--text-muted)] tabular-nums">
                      {section.count} item{section.count === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="relative w-full" style={{ height: `${gridHeight}px` }}>
                    <div
                      className="grid"
                      style={{
                        transform: `translate3d(0, ${firstRow * rowStride}px, 0)`,
                        gridTemplateColumns: `repeat(${gridMetrics.columns}, ${gridMetrics.tileSize}px)`,
                        gap: `${gridMetrics.gap}px`,
                      }}
                    >
                      {slots.map((globalIdx) => {
                        const item = viewCache.items.get(globalIdx);
                        if (!item) {
                          return (
                            <div
                              key={`slot-${globalIdx}`}
                              aria-hidden="true"
                              className="aspect-square animate-pulse rounded-xl bg-[var(--bg-elevated)]"
                              style={{
                                width: `${gridMetrics.tileSize}px`,
                                height: `${gridMetrics.tileSize}px`,
                              }}
                            />
                          );
                        }

                        return (
                          <MediaTile
                            key={item.id}
                            item={item}
                            globalIndex={globalIdx}
                            isSelected={selectedIds.has(item.id)}
                            selectMode={selectMode}
                            hasAnySelection={hasAnySelection}
                            isReadOnly={isReadOnly}
                            alreadyLoadedThumb={loadedThumbIdsRef.current.has(item.id)}
                            onThumbLoaded={handleThumbLoaded}
                            onOpen={setLightboxIndex}
                            onToggleSelect={handleToggleSelect}
                            onToggleFavorite={handleToggleFavorite}
                          />
                        );
                      })}
                    </div>
                  </div>
                </section>
              );
            })}
          </div>
        ) : (
          /* Initial SSR / Pre-measurement Fallback Grid */
          <div className="space-y-8">
            {ssrFallbackGroups.map((group) => (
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
                    const globalIdx = viewCache.idToIndex.get(item.id) ?? 0;
                    return (
                      <MediaTile
                        key={item.id}
                        item={item}
                        globalIndex={globalIdx}
                        isSelected={selectedIds.has(item.id)}
                        selectMode={selectMode}
                        hasAnySelection={hasAnySelection}
                        isReadOnly={isReadOnly}
                        alreadyLoadedThumb={loadedThumbIdsRef.current.has(item.id)}
                        onThumbLoaded={handleThumbLoaded}
                        onOpen={setLightboxIndex}
                        onToggleSelect={handleToggleSelect}
                        onToggleFavorite={handleToggleFavorite}
                      />
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>

      {/* Right-Edge Quick-Jump Timeline Scrubber (for libraries > 100 items) */}
      {isSparseLibrary && gridMetrics && !loadingFeed && (
        <div
          ref={scrubberTrackRef}
          role="slider"
          aria-label="Timeline quick jump"
          aria-valuemin={1}
          aria-valuemax={viewCache.totalCount}
          aria-valuenow={activeScrubberIndex + 1}
          tabIndex={0}
          onPointerDown={handleScrubberPointerDown}
          onPointerMove={handleScrubberPointerMove}
          onPointerUp={handleScrubberPointerUp}
          onPointerCancel={handleScrubberPointerUp}
          onKeyDown={(e) => {
            const step = e.shiftKey ? TIMELINE_BATCH_SIZE : 25;
            if (e.key === 'ArrowDown' || e.key === 'PageDown') {
              e.preventDefault();
              const nextIdx = Math.min(viewCache.totalCount - 1, viewport.centerIndex + step);
              const node = containerRef.current;
              if (node) {
                const y = getScrollYForIndex({
                  sections: layout.sections,
                  index: nextIdx,
                  columns: gridMetrics.columns,
                  tileSize: gridMetrics.tileSize,
                  gap: gridMetrics.gap,
                });
                const top = node.getBoundingClientRect().top + window.scrollY;
                window.scrollTo({ top: Math.max(0, top + y - window.innerHeight * 0.35) });
                void fetchWindowRanges(nextIdx, { immediate: true });
              }
            } else if (e.key === 'ArrowUp' || e.key === 'PageUp') {
              e.preventDefault();
              const nextIdx = Math.max(0, viewport.centerIndex - step);
              const node = containerRef.current;
              if (node) {
                const y = getScrollYForIndex({
                  sections: layout.sections,
                  index: nextIdx,
                  columns: gridMetrics.columns,
                  tileSize: gridMetrics.tileSize,
                  gap: gridMetrics.gap,
                });
                const top = node.getBoundingClientRect().top + window.scrollY;
                window.scrollTo({ top: Math.max(0, top + y - window.innerHeight * 0.35) });
                void fetchWindowRanges(nextIdx, { immediate: true });
              }
            }
          }}
          className="group/scrub fixed top-28 right-2 bottom-24 z-30 hidden w-5 cursor-ns-resize touch-none select-none items-center justify-center sm:flex"
        >
          {/* Vertical Track Rail */}
          <div className="h-full w-1 rounded-full bg-[var(--border-subtle)]/80 transition-colors group-hover/scrub:bg-[var(--accent)]/40" />

          {/* Draggable Thumb + Date/Index Tooltip */}
          <div
            className="pointer-events-none absolute right-0.5 flex items-center gap-2"
            style={{
              top: `calc(${(activeScrubberRatio * 100).toFixed(2)}% - 12px)`,
            }}
          >
            <div
              className={`rounded-full border bg-[var(--bg-surface)]/95 px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-[var(--text-primary)] shadow-md backdrop-blur-md transition-opacity tabular-nums ${
                scrubberState?.dragging
                  ? 'opacity-100'
                  : 'opacity-0 group-hover/scrub:opacity-100'
              }`}
            >
              <span>#{(activeScrubberIndex + 1).toLocaleString()}</span>
              {activeScrubberBucket && (
                <span className="text-[var(--text-muted)]">
                  {' '}
                  · {formatDateKeyShortLabel(activeScrubberBucket.dateKey)}
                </span>
              )}
            </div>
            <div
              className={`h-6 w-2 rounded-full transition-all ${
                scrubberState?.dragging
                  ? 'scale-110 bg-[var(--accent)] shadow-sm'
                  : 'bg-[var(--text-muted)]/70 group-hover/scrub:bg-[var(--accent)]'
              }`}
            />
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

      {/* Lightbox Viewer (supports sparse global-index navigation) */}
      {lightboxIndex !== null && (
        <MediaLightbox
          activeItem={lightboxItem}
          activeIndex={lightboxIndex}
          totalCount={viewCache.totalCount}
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
