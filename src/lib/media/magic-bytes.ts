import fs from 'fs/promises';
import type { MediaType } from '@prisma/client';

export interface DetectedMediaFormat {
  mediaType: MediaType;
  mimeType: string;
  extension: string;
}

const ALLOWED_CLAIMED_MIMES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
  'image/heic',
  'image/heif',
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-matroska',
  'video/x-m4v',
]);

const HEIC_BRANDS = new Set(['heic', 'heix', 'hevc', 'hevx', 'mif1', 'msf1', 'heim', 'heis']);
const AVIF_BRANDS = new Set(['avif', 'avis']);
const QUICKTIME_BRANDS = new Set(['qt  ']);
const MP4_BRANDS = new Set([
  'isom',
  'iso2',
  'iso3',
  'iso4',
  'iso5',
  'iso6',
  'mp41',
  'mp42',
  'avc1',
  'M4V ',
  'M4VP',
  'MSNV',
  'mp71',
  'dash',
  '3gp4',
  '3gp5',
  '3gp6',
  '3g2a',
  'f4v ',
]);

/**
 * Fast allowlist check during /api/upload/init (never trusted as sole verification).
 */
export function isAllowedClaimedMime(mime: string): boolean {
  const normalized = mime.trim().toLowerCase();
  if (!normalized) return false;
  return ALLOWED_CLAIMED_MIMES.has(normalized);
}

/**
 * Inspects actual binary magic bytes (file signature) to identify supported image/video containers.
 * Explicitly rejects HTML, SVG, scripts, executables, PDFs, ZIPs, and unknown formats.
 */
export function detectMediaFormatFromBuffer(buf: Buffer): DetectedMediaFormat | null {
  if (buf.length < 12) {
    return null;
  }

  // 1. JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mediaType: 'IMAGE', mimeType: 'image/jpeg', extension: 'jpg' };
  }

  // 2. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return { mediaType: 'IMAGE', mimeType: 'image/png', extension: 'png' };
  }

  // 3. GIF: GIF87a or GIF89a
  const ascii6 = buf.subarray(0, 6).toString('ascii');
  if (ascii6 === 'GIF87a' || ascii6 === 'GIF89a') {
    return { mediaType: 'IMAGE', mimeType: 'image/gif', extension: 'gif' };
  }

  // 4. WebP: RIFF <4 bytes> WEBP
  if (
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { mediaType: 'IMAGE', mimeType: 'image/webp', extension: 'webp' };
  }

  // 5. EBML container (WebM / Matroska MKV): 1A 45 DF A3
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    const headerSlice = buf.subarray(0, Math.min(buf.length, 4096));
    if (headerSlice.includes(Buffer.from('webm', 'ascii'))) {
      return { mediaType: 'VIDEO', mimeType: 'video/webm', extension: 'webm' };
    }
    if (headerSlice.includes(Buffer.from('matroska', 'ascii'))) {
      return { mediaType: 'VIDEO', mimeType: 'video/x-matroska', extension: 'mkv' };
    }
    return null;
  }

  // 6. ISO Base Media File Format (ftyp box at offset 4): AVIF, HEIC, MOV, MP4
  if (buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = Math.min(buf.readUInt32BE(0), buf.length);
    const majorBrand = buf.subarray(8, 12).toString('ascii');
    const brands: string[] = [majorBrand];

    // Compatible brands start at offset 16, 4 bytes each
    for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
      brands.push(buf.subarray(offset, offset + 4).toString('ascii'));
    }

    if (brands.some((b) => AVIF_BRANDS.has(b))) {
      return { mediaType: 'IMAGE', mimeType: 'image/avif', extension: 'avif' };
    }

    if (brands.some((b) => HEIC_BRANDS.has(b))) {
      return { mediaType: 'IMAGE', mimeType: 'image/heic', extension: 'heic' };
    }

    if (majorBrand === 'qt  ' || brands.some((b) => QUICKTIME_BRANDS.has(b))) {
      return { mediaType: 'VIDEO', mimeType: 'video/quicktime', extension: 'mov' };
    }

    if (brands.some((b) => MP4_BRANDS.has(b))) {
      return { mediaType: 'VIDEO', mimeType: 'video/mp4', extension: 'mp4' };
    }
  }

  // 7. Legacy QuickTime MOV without leading ftyp atom (starts with moov/wide/free/mdat)
  const atomType = buf.subarray(4, 8).toString('ascii');
  if (atomType === 'moov' || atomType === 'wide' || atomType === 'free') {
    const atomSize = buf.readUInt32BE(0);
    if (atomSize >= 8) {
      return { mediaType: 'VIDEO', mimeType: 'video/quicktime', extension: 'mov' };
    }
  }

  return null;
}

/**
 * Reads the first 4096 bytes of a file on disk and validates its magic-byte signature.
 */
export async function detectMediaFormatFromFile(
  filePath: string
): Promise<DetectedMediaFormat | null> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buffer = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead < 12) {
      return null;
    }
    return detectMediaFormatFromBuffer(buffer.subarray(0, bytesRead));
  } finally {
    await handle.close();
  }
}
