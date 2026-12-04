export interface ExifSummaryDTO {
  make?: string;
  model?: string;
  lens?: string;
  iso?: number;
  fNumber?: number;
  exposureTime?: number;
  focalLength?: number;
  videoCodec?: string;
  audioCodec?: string;
  bitrate?: number;
  fps?: number;
}

export interface MediaItemDTO {
  id: string;
  visibilityScope: 'PRIVATE' | 'DEMO';
  type: 'IMAGE' | 'VIDEO';
  mimeType: string;
  originalName: string;
  sizeBytes: string;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  takenAt: string;
  uploadedAt: string;
  transcodeStatus: 'READY' | 'PENDING' | 'PROCESSING' | 'FAILED';
  hasThumb: boolean;
  hasPreview: boolean;
  exifMetadata?: ExifSummaryDTO | null;
  isFavorite: boolean;
}

export interface MediaDetailDTO extends MediaItemDTO {
  uploadedBy: string;
  albums: Array<{ id: string; name: string }>;
}

export interface AlbumDTO {
  id: string;
  name: string;
  description: string | null;
  visibilityScope: 'PRIVATE' | 'DEMO';
  coverMediaId: string | null;
  mediaCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface MediaDateGroup {
  dateKey: string;
  label: string;
  items: MediaItemDTO[];
}

export interface TimelineDateBucket {
  dateKey: string; // YYYY-MM-DD in target timezone
  count: number;
  startIndex: number; // 0-based global index of the first item in this bucket
}

export function formatBytes(raw: string | number): string {
  const bytes = typeof raw === 'string' ? Number(raw) : raw;
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIdx = 0;
  while (value >= 1024 && unitIdx < units.length - 1) {
    value /= 1024;
    unitIdx += 1;
  }
  return `${value >= 100 ? value.toFixed(0) : value.toFixed(1)}\u00A0${units[unitIdx]}`;
}

export function formatDuration(seconds: number | null | undefined): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatShutterSpeed(exposureTime?: number): string | null {
  if (!exposureTime || !Number.isFinite(exposureTime) || exposureTime <= 0) return null;
  if (exposureTime >= 1) return `${exposureTime.toFixed(1)}s`;
  const denom = Math.round(1 / exposureTime);
  return `1/${denom}s`;
}

export function formatDateHeaderLabel(date: Date): string {
  const now = new Date();
  const todayKey = toLocalDayKey(now);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const yesterdayKey = toLocalDayKey(yesterday);
  const targetKey = toLocalDayKey(date);

  if (targetKey === todayKey) return 'Today';
  if (targetKey === yesterdayKey) return 'Yesterday';

  const sameYear = date.getFullYear() === now.getFullYear();
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'long',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date);
}

/**
 * Formats a YYYY-MM-DD bucket key into a localized human heading without timezone shift.
 */
export function formatDateKeyHeaderLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return 'Unknown Date';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const localNoon = new Date(year, month - 1, day, 12, 0, 0);
  if (Number.isNaN(localNoon.getTime())) return dateKey;
  return formatDateHeaderLabel(localNoon);
}

/**
 * Short month + year badge (e.g. "Nov 2026") for the quick-jump timeline scrubber tooltip.
 */
export function formatDateKeyShortLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  const localNoon = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12, 0, 0);
  if (Number.isNaN(localNoon.getTime())) return dateKey;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    year: 'numeric',
  }).format(localNoon);
}

export function toLocalDayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/**
 * Groups an already-sorted list of media items into day-based timeline sections.
 */
export function groupMediaByDate(items: MediaItemDTO[]): MediaDateGroup[] {
  const groups: MediaDateGroup[] = [];
  const map = new Map<string, MediaDateGroup>();

  for (const item of items) {
    const takenDate = new Date(item.takenAt);
    const key = Number.isNaN(takenDate.getTime()) ? 'unknown' : toLocalDayKey(takenDate);

    let group = map.get(key);
    if (!group) {
      group = {
        dateKey: key,
        label: key === 'unknown' ? 'Unknown Date' : formatDateHeaderLabel(takenDate),
        items: [],
      };
      map.set(key, group);
      groups.push(group);
    }
    group.items.push(item);
  }

  return groups;
}
