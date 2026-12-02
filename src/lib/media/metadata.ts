import { execFile } from 'child_process';
import { promisify } from 'util';
import exifr from 'exifr';

const execFileAsync = promisify(execFile);

const MIN_VALID_TIMESTAMP_MS = new Date('1970-01-02T00:00:00Z').getTime();
const MAX_FUTURE_DRIFT_MS = 24 * 60 * 60 * 1000; // Allow +24h timezone clock skew

export interface ExtractedExifSummary {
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

export interface ImageMetadataResult {
  takenAt: Date;
  exifMetadata: ExtractedExifSummary | null;
}

export interface VideoMetadataResult {
  takenAt: Date;
  width: number | null;
  height: number | null;
  durationSec: number | null;
  exifMetadata: ExtractedExifSummary | null;
}

function sanitizeDateCandidate(candidate: unknown, fallback: Date): Date {
  let date: Date | null = null;
  if (candidate instanceof Date) {
    date = candidate;
  } else if (typeof candidate === 'string' && candidate.trim()) {
    const parsed = new Date(candidate);
    if (!Number.isNaN(parsed.getTime())) {
      date = parsed;
    }
  }

  if (!date || Number.isNaN(date.getTime())) {
    return fallback;
  }

  const ts = date.getTime();
  const maxAllowed = Date.now() + MAX_FUTURE_DRIFT_MS;
  if (ts < MIN_VALID_TIMESTAMP_MS || ts > maxAllowed) {
    return fallback;
  }

  return date;
}

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim().replace(/\0/g, '');
  return trimmed.length > 0 ? trimmed.slice(0, 120) : undefined;
}

function cleanNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
    return value;
  }
  return undefined;
}

/**
 * Extracts DateTimeOriginal and camera metadata from an image using exifr.
 * Falls back cleanly to `uploadedAt` if EXIF is absent or unreadable.
 */
export async function extractImageMetadata(
  filePath: string,
  fallbackDate: Date
): Promise<ImageMetadataResult> {
  try {
    const raw = (await exifr.parse(filePath, {
      tiff: true,
      exif: true,
      gps: false, // Never leak raw GPS coordinates in summary JSON unless explicitly requested
      xmp: false,
      icc: false,
      iptc: false,
    })) as Record<string, unknown> | undefined;

    if (!raw) {
      return { takenAt: fallbackDate, exifMetadata: null };
    }

    const takenAt = sanitizeDateCandidate(
      raw.DateTimeOriginal ?? raw.CreateDate ?? raw.ModifyDate,
      fallbackDate
    );

    const summary: ExtractedExifSummary = {
      ...(cleanString(raw.Make) ? { make: cleanString(raw.Make) } : {}),
      ...(cleanString(raw.Model) ? { model: cleanString(raw.Model) } : {}),
      ...(cleanString(raw.LensModel) ? { lens: cleanString(raw.LensModel) } : {}),
      ...(cleanNumber(raw.ISO) ? { iso: cleanNumber(raw.ISO) } : {}),
      ...(cleanNumber(raw.FNumber) ? { fNumber: cleanNumber(raw.FNumber) } : {}),
      ...(cleanNumber(raw.ExposureTime) ? { exposureTime: cleanNumber(raw.ExposureTime) } : {}),
      ...(cleanNumber(raw.FocalLength) ? { focalLength: cleanNumber(raw.FocalLength) } : {}),
    };

    return {
      takenAt,
      exifMetadata: Object.keys(summary).length > 0 ? summary : null,
    };
  } catch {
    return { takenAt: fallbackDate, exifMetadata: null };
  }
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  duration?: string;
  avg_frame_rate?: string;
  tags?: Record<string, string>;
  side_data_list?: Array<{ rotation?: number }>;
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: {
    duration?: string;
    bit_rate?: string;
    tags?: Record<string, string>;
  };
}

function parseFrameRate(raw?: string): number | undefined {
  if (!raw) return undefined;
  const parts = raw.split('/');
  if (parts.length === 2) {
    const num = Number(parts[0]);
    const den = Number(parts[1]);
    if (Number.isFinite(num) && Number.isFinite(den) && den > 0 && num > 0) {
      return Math.round((num / den) * 100) / 100;
    }
  }
  const single = Number(raw);
  return Number.isFinite(single) && single > 0 ? Math.round(single * 100) / 100 : undefined;
}

/**
 * Extracts video creation_time, display dimensions (rotation-aware), duration, and codecs via ffprobe.
 * Uses execFile with fixed argument arrays (no shell interpolation).
 */
export async function extractVideoMetadata(
  filePath: string,
  fallbackDate: Date
): Promise<VideoMetadataResult> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'quiet', '-print_format', 'json', '-show_format', '-show_streams', filePath],
      {
        timeout: 30_000,
        maxBuffer: 2 * 1024 * 1024,
      }
    );

    const parsed = JSON.parse(stdout) as FfprobeOutput;
    const videoStream = parsed.streams?.find((s) => s.codec_type === 'video');
    const audioStream = parsed.streams?.find((s) => s.codec_type === 'audio');

    const creationRaw =
      parsed.format?.tags?.creation_time ??
      parsed.format?.tags?.CREATION_TIME ??
      videoStream?.tags?.creation_time ??
      videoStream?.tags?.CREATION_TIME;

    const takenAt = sanitizeDateCandidate(creationRaw, fallbackDate);

    let width = typeof videoStream?.width === 'number' ? videoStream.width : null;
    let height = typeof videoStream?.height === 'number' ? videoStream.height : null;

    // Account for 90/-90/270 degree rotation metadata from smartphone portrait videos
    const tagRotation = videoStream?.tags?.rotate ? Number(videoStream.tags.rotate) : 0;
    const sideRotation =
      videoStream?.side_data_list?.find((d) => typeof d.rotation === 'number')?.rotation ?? 0;
    const effectiveRotation = Math.abs(tagRotation || sideRotation) % 360;
    if ((effectiveRotation === 90 || effectiveRotation === 270) && width && height) {
      [width, height] = [height, width];
    }

    const durationRaw = parsed.format?.duration ?? videoStream?.duration;
    const durationNum = durationRaw ? Number(durationRaw) : NaN;
    const durationSec =
      Number.isFinite(durationNum) && durationNum > 0
        ? Math.round(durationNum * 100) / 100
        : null;

    const bitrateNum = parsed.format?.bit_rate ? Number(parsed.format.bit_rate) : NaN;
    const fps = parseFrameRate(videoStream?.avg_frame_rate);

    const summary: ExtractedExifSummary = {
      ...(cleanString(videoStream?.codec_name)
        ? { videoCodec: cleanString(videoStream?.codec_name) }
        : {}),
      ...(cleanString(audioStream?.codec_name)
        ? { audioCodec: cleanString(audioStream?.codec_name) }
        : {}),
      ...(Number.isFinite(bitrateNum) && bitrateNum > 0 ? { bitrate: Math.round(bitrateNum) } : {}),
      ...(fps ? { fps } : {}),
    };

    return {
      takenAt,
      width,
      height,
      durationSec,
      exifMetadata: Object.keys(summary).length > 0 ? summary : null,
    };
  } catch {
    return {
      takenAt: fallbackDate,
      width: null,
      height: null,
      durationSec: null,
      exifMetadata: null,
    };
  }
}
