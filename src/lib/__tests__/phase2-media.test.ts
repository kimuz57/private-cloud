import { execFile } from 'child_process';
import { createHash, randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { promisify } from 'util';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ensureStorageDirectories,
  getStorageRoot,
  resolveChunkFilePath,
  resolveStorageKeyPath,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';
import {
  detectMediaFormatFromBuffer,
  detectMediaFormatFromFile,
  isAllowedClaimedMime,
} from '@/lib/media/magic-bytes';
import { assembleChunksStreaming } from '@/lib/upload/assemble';
import { processImageDerivatives } from '@/lib/media/image-processor';
import { extractVideoMetadata } from '@/lib/media/metadata';
import { processVideoDerivatives } from '@/lib/media/video-processor';

const execFileAsync = promisify(execFile);

let testStorageRoot = '';
let originalStorageEnv: string | undefined;

beforeAll(async () => {
  sharp.cache(false);
  originalStorageEnv = process.env.STORAGE_ROOT;
  testStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pmcloud-phase2-test-'));
  process.env.STORAGE_ROOT = testStorageRoot;
  await ensureStorageDirectories();
});

afterAll(async () => {
  if (originalStorageEnv === undefined) {
    delete process.env.STORAGE_ROOT;
  } else {
    process.env.STORAGE_ROOT = originalStorageEnv;
  }
  if (testStorageRoot) {
    await fs.rm(testStorageRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

describe('Storage path traversal guards', () => {
  it('refuses STORAGE_ROOT pointing inside Next.js public/', () => {
    const prev = process.env.STORAGE_ROOT;
    try {
      process.env.STORAGE_ROOT = path.join(process.cwd(), 'public', 'uploads');
      expect(() => getStorageRoot()).toThrow(/public/);
    } finally {
      process.env.STORAGE_ROOT = prev;
    }
  });

  it('allows valid UUID keys and blocks path traversal or raw filenames', () => {
    const validKey = `${randomUUID()}.jpg`;
    const resolved = resolveStorageKeyPath('originals', validKey);
    expect(resolved.endsWith(validKey)).toBe(true);

    expect(() => resolveStorageKeyPath('originals', '../secrets.env')).toThrow();
    expect(() => resolveStorageKeyPath('originals', 'vacation.jpg')).toThrow();
    expect(() => resolveStorageKeyPath('originals', `../../${validKey}`)).toThrow();
    expect(() => resolveStorageKeyPath('thumbnails', 'C:\\Windows\\win.ini')).toThrow();
  });

  it('refuses safeUnlinkWithinStorage for files outside STORAGE_ROOT', async () => {
    await expect(safeUnlinkWithinStorage(path.join(os.tmpdir(), 'outside.txt'))).rejects.toThrow(
      /outside STORAGE_ROOT/
    );
  });
});

describe('Magic-byte binary signature validation', () => {
  it('detects supported image and video magic bytes accurately', () => {
    // JPEG
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    expect(detectMediaFormatFromBuffer(jpeg)).toEqual({
      mediaType: 'IMAGE',
      mimeType: 'image/jpeg',
      extension: 'jpg',
    });

    // PNG
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    expect(detectMediaFormatFromBuffer(png)).toEqual({
      mediaType: 'IMAGE',
      mimeType: 'image/png',
      extension: 'png',
    });

    // WebP
    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.from([0x24, 0, 0, 0]),
      Buffer.from('WEBP'),
      Buffer.from('VP8 '),
    ]);
    expect(detectMediaFormatFromBuffer(webp)).toEqual({
      mediaType: 'IMAGE',
      mimeType: 'image/webp',
      extension: 'webp',
    });

    // MP4 ftyp isom
    const mp4 = Buffer.alloc(24);
    mp4.writeUInt32BE(24, 0);
    mp4.write('ftyp', 4, 'ascii');
    mp4.write('isom', 8, 'ascii');
    mp4.write('mp42', 16, 'ascii');
    expect(detectMediaFormatFromBuffer(mp4)).toEqual({
      mediaType: 'VIDEO',
      mimeType: 'video/mp4',
      extension: 'mp4',
    });

    // HEIC ftyp heic
    const heic = Buffer.alloc(24);
    heic.writeUInt32BE(24, 0);
    heic.write('ftyp', 4, 'ascii');
    heic.write('heic', 8, 'ascii');
    heic.write('mif1', 16, 'ascii');
    expect(detectMediaFormatFromBuffer(heic)).toEqual({
      mediaType: 'IMAGE',
      mimeType: 'image/heic',
      extension: 'heic',
    });

    // WebM EBML
    const webm = Buffer.concat([
      Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0x82, 0x84]),
      Buffer.from('webm'),
    ]);
    expect(detectMediaFormatFromBuffer(webm)).toEqual({
      mediaType: 'VIDEO',
      mimeType: 'video/webm',
      extension: 'webm',
    });
  });

  it('rejects HTML, SVG (XSS), scripts, and spoofed binaries', () => {
    expect(detectMediaFormatFromBuffer(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(detectMediaFormatFromBuffer(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectMediaFormatFromBuffer(Buffer.from('%PDF-1.7\n1 0 obj'))).toBeNull();
    expect(detectMediaFormatFromBuffer(Buffer.from('PK\x03\x04fake-zip-archive'))).toBeNull();
    expect(isAllowedClaimedMime('image/svg+xml')).toBe(false);
    expect(isAllowedClaimedMime('text/html')).toBe(false);
    expect(isAllowedClaimedMime('image/jpeg')).toBe(true);
    expect(isAllowedClaimedMime('video/mp4')).toBe(true);
  });
});

describe('Streaming chunk assembly & SHA-256 deduplication', () => {
  it('streams chunks into a single file and calculates exact SHA-256', async () => {
    const uploadId = randomUUID();
    const chunk0 = Buffer.alloc(4096, 0x41);
    const chunk1 = Buffer.alloc(4096, 0x42);
    const chunk2 = Buffer.alloc(1234, 0x43);
    const full = Buffer.concat([chunk0, chunk1, chunk2]);
    const expectedHash = createHash('sha256').update(full).digest('hex');

    const chunkDir = path.dirname(resolveChunkFilePath(uploadId, 0));
    await fs.mkdir(chunkDir, { recursive: true });
    await fs.writeFile(resolveChunkFilePath(uploadId, 0), chunk0);
    await fs.writeFile(resolveChunkFilePath(uploadId, 1), chunk1);
    await fs.writeFile(resolveChunkFilePath(uploadId, 2), chunk2);

    const destPath = resolveStorageKeyPath('originals', `${randomUUID()}.bin`);
    const result = await assembleChunksStreaming({
      uploadId,
      totalChunks: 3,
      expectedTotalSize: BigInt(full.length),
      destinationPath: destPath,
    });

    expect(result.sha256Hash).toBe(expectedHash);
    expect(result.totalBytesWritten).toBe(BigInt(full.length));

    const assembled = await fs.readFile(destPath);
    expect(assembled.equals(full)).toBe(true);
  });
});

describe('sharp image thumbnail & lightbox preview pipeline', () => {
  it('generates ~400px WebP thumbnail and ~1280px WebP preview from a high-res image', async () => {
    const mediaId = randomUUID();
    const originalPath = resolveStorageKeyPath('originals', `${mediaId}.png`);

    await sharp({
      create: {
        width: 2000,
        height: 1200,
        channels: 3,
        background: { r: 37, g: 99, b: 235 },
      },
    })
      .png()
      .toFile(originalPath);

    const detected = await detectMediaFormatFromFile(originalPath);
    expect(detected?.mimeType).toBe('image/png');

    const processed = await processImageDerivatives(originalPath, mediaId);
    expect(processed.width).toBe(2000);
    expect(processed.height).toBe(1200);
    expect(processed.thumbKey).toBe(`${mediaId}.webp`);
    expect(processed.previewKey).toBe(`${mediaId}.webp`);

    const thumbMeta = await sharp(resolveStorageKeyPath('thumbnails', processed.thumbKey)).metadata();
    expect(thumbMeta.format).toBe('webp');
    expect(thumbMeta.width).toBe(400);
    expect(thumbMeta.height).toBe(240);

    const previewMeta = await sharp(resolveStorageKeyPath('previews', processed.previewKey)).metadata();
    expect(previewMeta.format).toBe('webp');
    expect(previewMeta.width).toBe(1280);
    expect(previewMeta.height).toBe(768);
  });
});

describe('ffprobe & ffmpeg video transcoding pipeline', () => {
  it('extracts video metadata and generates WebP cover + 720p faststart MP4 preview', async () => {
    const mediaId = randomUUID();
    const originalPath = resolveStorageKeyPath('originals', `${mediaId}.mp4`);

    // Create a tiny 1-second 1280x720 test MP4 using ffmpeg
    await execFileAsync(
      'ffmpeg',
      [
        '-y',
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc=duration=1:size=1280x720:rate=15',
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        originalPath,
      ],
      { timeout: 30_000 }
    );

    const detected = await detectMediaFormatFromFile(originalPath);
    expect(detected?.mediaType).toBe('VIDEO');
    expect(detected?.mimeType).toBe('video/mp4');

    const fallbackDate = new Date('2026-12-01T00:00:00Z');
    const meta = await extractVideoMetadata(originalPath, fallbackDate);
    expect(meta.width).toBe(1280);
    expect(meta.height).toBe(720);
    expect(meta.durationSec).toBeGreaterThan(0.5);
    expect(meta.exifMetadata?.videoCodec).toBe('h264');

    const transcoded = await processVideoDerivatives(originalPath, mediaId, meta.durationSec);
    expect(transcoded.thumbKey).toBe(`${mediaId}.webp`);
    expect(transcoded.previewKey).toBe(`${mediaId}.mp4`);

    const thumbMeta = await sharp(resolveStorageKeyPath('thumbnails', transcoded.thumbKey)).metadata();
    expect(thumbMeta.format).toBe('webp');
    expect(thumbMeta.width).toBeLessThanOrEqual(400);

    const previewDetected = await detectMediaFormatFromFile(
      resolveStorageKeyPath('previews', transcoded.previewKey)
    );
    expect(previewDetected?.mimeType).toBe('video/mp4');
  }, 30_000);
});
