import { describe, expect, it } from 'vitest';
import {
  formatBytes,
  formatDuration,
  formatShutterSpeed,
  groupMediaByDate,
  type MediaItemDTO,
} from '@/lib/media/types';

function makeItem(id: string, takenAt: string): MediaItemDTO {
  return {
    id,
    visibilityScope: 'PRIVATE',
    type: 'IMAGE',
    mimeType: 'image/jpeg',
    originalName: `${id}.jpg`,
    sizeBytes: '1048576',
    width: 1920,
    height: 1080,
    durationSec: null,
    takenAt,
    uploadedAt: takenAt,
    transcodeStatus: 'READY',
    hasThumb: true,
    hasPreview: true,
    isFavorite: false,
  };
}

describe('Phase 4 timeline grouping and formatters', () => {
  it('groups media items by local capture day while preserving incoming sort order', () => {
    const items = [
      makeItem('a', '2026-11-20T15:00:00.000Z'),
      makeItem('b', '2026-11-20T09:00:00.000Z'),
      makeItem('c', '2026-11-18T12:00:00.000Z'),
    ];

    const groups = groupMediaByDate(items);
    expect(groups).toHaveLength(2);
    expect(groups[0]!.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(groups[1]!.items.map((i) => i.id)).toEqual(['c']);
  });

  it('formats byte sizes, durations, and camera shutter speeds cleanly', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1024 * 1024 * 5)).toBe('5.0\u00A0MB');
    expect(formatDuration(65)).toBe('1:05');
    expect(formatDuration(3661)).toBe('1:01:01');
    expect(formatShutterSpeed(0.004)).toBe('1/250s');
    expect(formatShutterSpeed(2)).toBe('2.0s');
  });
});
