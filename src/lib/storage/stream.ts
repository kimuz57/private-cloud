import fs from 'fs';
import fsPromises from 'fs/promises';
import path from 'path';
import { Readable } from 'stream';
import { getBucketDir, resolveStorageKeyPath, type StorageBucket } from '@/lib/storage/paths';

export type ByteRangeParseResult =
  | { status: 'valid'; start: number; end: number }
  | { status: 'unsatisfiable' }
  | { status: 'invalid' };

/**
 * Strictly parses a single HTTP Byte Range header (RFC 9110):
 * - bytes=start-end
 * - bytes=start-
 * - bytes=-suffixLength
 * Rejects multi-range headers to prevent range-amplification DoS.
 */
export function parseByteRange(rangeHeader: string, fileSize: number): ByteRangeParseResult {
  if (!Number.isInteger(fileSize) || fileSize < 0) {
    return { status: 'invalid' };
  }
  if (fileSize === 0) {
    return { status: 'unsatisfiable' };
  }

  const trimmed = rangeHeader.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) {
    return { status: 'invalid' };
  }

  const spec = trimmed.slice(6).trim();
  // Reject multi-range requests (comma separated)
  if (!spec || spec.includes(',')) {
    return { status: 'invalid' };
  }

  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) {
    return { status: 'invalid' };
  }

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  // Suffix range: bytes=-500 (last 500 bytes)
  if (startStr === '') {
    if (!/^\d+$/.test(endStr)) return { status: 'invalid' };
    const suffixLength = Number(endStr);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { status: 'unsatisfiable' };
    }
    const start = Math.max(0, fileSize - suffixLength);
    return { status: 'valid', start, end: fileSize - 1 };
  }

  if (!/^\d+$/.test(startStr)) {
    return { status: 'invalid' };
  }

  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) {
    return { status: 'invalid' };
  }
  if (start >= fileSize) {
    return { status: 'unsatisfiable' };
  }

  // Open-ended range: bytes=start-
  if (endStr === '') {
    return { status: 'valid', start, end: fileSize - 1 };
  }

  if (!/^\d+$/.test(endStr)) {
    return { status: 'invalid' };
  }

  const requestedEnd = Number(endStr);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { status: 'unsatisfiable' };
  }

  const end = Math.min(requestedEnd, fileSize - 1);
  return { status: 'valid', start, end };
}

/**
 * Builds a CRLF-injection-safe RFC 5987 Content-Disposition header.
 */
export function buildSafeContentDisposition(
  mode: 'inline' | 'attachment',
  originalName?: string
): string {
  if (mode === 'inline' || !originalName) {
    return mode;
  }

  // Strip control characters (including CR/LF), quotes, and path separators
  const cleaned = originalName
    .split(/[\\/]/)
    .pop()!
    .replace(/[\x00-\x1f\x7f"\\]/g, '')
    .trim()
    .slice(0, 200);

  const safeUnicode = cleaned || 'download';
  const asciiFallback = safeUnicode.replace(/[^\x20-\x7e]/g, '_').replace(/;/g, '_') || 'download';
  const encodedUtf8 = encodeURIComponent(safeUnicode).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  );

  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodedUtf8}`;
}

export interface StreamFileOptions {
  request: Request;
  bucket: Exclude<StorageBucket, 'chunks'>;
  key: string;
  contentType: string;
  etag: string;
  cacheControl: string;
  disposition: 'inline' | 'attachment';
  downloadFilename?: string;
}

/**
 * Verifies realpath containment (defends against symlink escape as well as ../ traversal),
 * supports ETag 304, HTTP Range Requests (206 Partial Content), and zero-buffering Node streams.
 */
export async function createStreamingFileResponse(
  options: StreamFileOptions
): Promise<Response> {
  const {
    request,
    bucket,
    key,
    contentType,
    etag,
    cacheControl,
    disposition,
    downloadFilename,
  } = options;

  const candidatePath = resolveStorageKeyPath(bucket, key);
  const bucketDir = getBucketDir(bucket);

  let realFilePath: string;
  let stat: fs.Stats;
  try {
    const [resolvedBucket, resolvedTarget] = await Promise.all([
      fsPromises.realpath(bucketDir),
      fsPromises.realpath(candidatePath),
    ]);

    if (!resolvedTarget.startsWith(`${resolvedBucket}${path.sep}`)) {
      return new Response(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Access denied' } }), {
        status: 403,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }

    realFilePath = resolvedTarget;
    stat = await fsPromises.stat(realFilePath);
    if (!stat.isFile()) {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'File not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'File not found' } }), {
        status: 404,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
      });
    }
    throw err;
  }

  const fileSize = stat.size;
  const quotedEtag = `"${etag}"`;

  const baseHeaders = new Headers({
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    ETag: quotedEtag,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Disposition': buildSafeContentDisposition(disposition, downloadFilename),
  });

  // Conditional GET (304 Not Modified) when client already caches matching ETag and didn't request a byte range
  const rangeHeader = request.headers.get('range');
  const ifNoneMatch = request.headers.get('if-none-match');
  if (!rangeHeader && ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === quotedEtag)) {
    return new Response(null, { status: 304, headers: baseHeaders });
  }

  const isHead = request.method.toUpperCase() === 'HEAD';

  if (rangeHeader) {
    const parsed = parseByteRange(rangeHeader, fileSize);
    if (parsed.status === 'unsatisfiable') {
      baseHeaders.set('Content-Range', `bytes */${fileSize}`);
      return new Response(null, { status: 416, headers: baseHeaders });
    }

    if (parsed.status === 'valid') {
      const chunkLength = parsed.end - parsed.start + 1;
      baseHeaders.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${fileSize}`);
      baseHeaders.set('Content-Length', String(chunkLength));

      if (isHead) {
        return new Response(null, { status: 206, headers: baseHeaders });
      }

      const nodeStream = fs.createReadStream(realFilePath, {
        start: parsed.start,
        end: parsed.end,
        highWaterMark: 256 * 1024,
      });

      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
      return new Response(webStream, { status: 206, headers: baseHeaders });
    }
    // RFC 9110: syntactically invalid Range header is ignored and full representation is served
  }

  baseHeaders.set('Content-Length', String(fileSize));

  if (isHead) {
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  const nodeStream = fs.createReadStream(realFilePath, { highWaterMark: 256 * 1024 });
  const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
  return new Response(webStream, { status: 200, headers: baseHeaders });
}
