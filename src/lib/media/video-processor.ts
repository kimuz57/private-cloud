import { execFile } from 'child_process';
import fs from 'fs/promises';
import { promisify } from 'util';
import {
  ensureStorageDirectories,
  resolveStorageKeyPath,
  resolveTempBucketFilePath,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';

const execFileAsync = promisify(execFile);

const THUMB_TIMEOUT_MS = 60_000;
const TRANSCODE_TIMEOUT_MS = 30 * 60 * 1000; // Up to 30 min for long high-res videos

export interface ProcessedVideoResult {
  thumbKey: string;
  previewKey: string;
}

/**
 * Transcodes a video in the background worker using ffmpeg (strict execFile arg arrays, zero shell):
 * 1. Cover thumbnail (~400px WebP) -> thumbnails/<mediaId>.webp
 * 2. Low-res web preview (max 720p H.264/AAC +faststart) -> previews/<mediaId>.mp4
 */
export async function processVideoDerivatives(
  originalFilePath: string,
  mediaId: string,
  durationSec?: number | null
): Promise<ProcessedVideoResult> {
  await ensureStorageDirectories();

  const thumbKey = `${mediaId}.webp`;
  const previewKey = `${mediaId}.mp4`;
  const thumbPath = resolveStorageKeyPath('thumbnails', thumbKey);
  const previewPath = resolveStorageKeyPath('previews', previewKey);
  const thumbTmpPath = resolveTempBucketFilePath('thumbnails', mediaId, 'thumb.webp');
  const previewTmpPath = resolveTempBucketFilePath('previews', mediaId, 'preview.mp4');

  const seekSec = durationSec && durationSec > 2 ? '1' : '0';

  try {
    // 1. Extract WebP cover frame (~400px max dimension)
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-ss',
        seekSec,
        '-i',
        originalFilePath,
        '-frames:v',
        '1',
        '-vf',
        "scale='min(400,iw)':'min(400,ih)':force_original_aspect_ratio=decrease",
        '-c:v',
        'libwebp',
        '-quality',
        '80',
        thumbTmpPath,
      ],
      { timeout: THUMB_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
    );

    // 2. Transcode low-bandwidth 720p H.264/AAC preview with +faststart for instant web seeking
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-i',
        originalFilePath,
        '-map',
        '0:v:0',
        '-map',
        '0:a:0?',
        '-vf',
        "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '26',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-b:a',
        '128k',
        '-ac',
        '2',
        '-movflags',
        '+faststart',
        '-threads',
        '2',
        previewTmpPath,
      ],
      { timeout: TRANSCODE_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }
    );

    await Promise.all([
      fs.rename(thumbTmpPath, thumbPath),
      fs.rename(previewTmpPath, previewPath),
    ]);

    return { thumbKey, previewKey };
  } catch (err) {
    await Promise.all([
      safeUnlinkWithinStorage(thumbTmpPath).catch(() => undefined),
      safeUnlinkWithinStorage(previewTmpPath).catch(() => undefined),
      safeUnlinkWithinStorage(thumbPath).catch(() => undefined),
      safeUnlinkWithinStorage(previewPath).catch(() => undefined),
    ]);
    throw err;
  }
}
