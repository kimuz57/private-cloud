import fs from 'fs/promises';
import sharp from 'sharp';
import {
  ensureStorageDirectories,
  resolveStorageKeyPath,
  resolveTempBucketFilePath,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';

// Prevent libvips from holding file descriptors open after processing (avoids EBUSY on unlink/delete)
sharp.cache(false);

// Cap max decoded pixels (~150 MP) to guard against image decompression bomb DoS
const MAX_INPUT_PIXELS = 150_000_000;
const THUMB_MAX_EDGE = 400;
const PREVIEW_MAX_EDGE = 1280;

export interface ProcessedImageResult {
  width: number | null;
  height: number | null;
  thumbKey: string;
  previewKey: string;
}

/**
 * Generates two low-bandwidth WebP derivatives immediately after image upload:
 * 1. Grid Thumbnail (~400px) -> thumbnails/<mediaId>.webp
 * 2. Lightbox Preview (~1280px) -> previews/<mediaId>.webp
 *
 * Original image remains byte-for-byte untouched in originals/.
 */
export async function processImageDerivatives(
  originalFilePath: string,
  mediaId: string
): Promise<ProcessedImageResult> {
  await ensureStorageDirectories();

  const thumbKey = `${mediaId}.webp`;
  const previewKey = `${mediaId}.webp`;
  const thumbPath = resolveStorageKeyPath('thumbnails', thumbKey);
  const previewPath = resolveStorageKeyPath('previews', previewKey);
  const thumbTmpPath = resolveTempBucketFilePath('thumbnails', mediaId, 'thumb.tmp');
  const previewTmpPath = resolveTempBucketFilePath('previews', mediaId, 'preview.tmp');

  try {
    const baseImage = sharp(originalFilePath, {
      limitInputPixels: MAX_INPUT_PIXELS,
      failOn: 'error',
    });

    const meta = await baseImage.metadata();
    // Account for EXIF orientation (5, 6, 7, 8 swap width and height)
    const swapsAxes = meta.orientation !== undefined && meta.orientation >= 5 && meta.orientation <= 8;
    const width = swapsAxes ? (meta.height ?? null) : (meta.width ?? null);
    const height = swapsAxes ? (meta.width ?? null) : (meta.height ?? null);

    // Run both WebP derivatives in parallel using atomic temp -> rename writes
    await Promise.all([
      sharp(originalFilePath, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({
          width: THUMB_MAX_EDGE,
          height: THUMB_MAX_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 80, effort: 4 })
        .toFile(thumbTmpPath),
      sharp(originalFilePath, { limitInputPixels: MAX_INPUT_PIXELS })
        .rotate()
        .resize({
          width: PREVIEW_MAX_EDGE,
          height: PREVIEW_MAX_EDGE,
          fit: 'inside',
          withoutEnlargement: true,
        })
        .webp({ quality: 84, effort: 4 })
        .toFile(previewTmpPath),
    ]);

    await Promise.all([
      fs.rename(thumbTmpPath, thumbPath),
      fs.rename(previewTmpPath, previewPath),
    ]);

    return {
      width,
      height,
      thumbKey,
      previewKey,
    };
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
