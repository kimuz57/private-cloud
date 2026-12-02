import { randomUUID } from 'crypto';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ensureStorageDirectories, resolveStorageKeyPath } from '@/lib/storage/paths';
import {
  buildSafeContentDisposition,
  createStreamingFileResponse,
  parseByteRange,
} from '@/lib/storage/stream';
import { assertValidUuid } from '@/lib/media/access';
import { AuthError } from '@/lib/auth/guards';

let testStorageRoot = '';
let originalStorageEnv: string | undefined;
let sampleKey = '';
const samplePayload = Buffer.from(
  Array.from({ length: 100 }, (_, i) => i) // deterministic 100-byte sequence [0..99]
);

beforeAll(async () => {
  originalStorageEnv = process.env.STORAGE_ROOT;
  testStorageRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'pmcloud-phase3-test-'));
  process.env.STORAGE_ROOT = testStorageRoot;
  await ensureStorageDirectories();

  sampleKey = `${randomUUID()}.mp4`;
  await fs.writeFile(resolveStorageKeyPath('previews', sampleKey), samplePayload);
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

describe('HTTP Byte Range parser (RFC 9110)', () => {
  it('parses explicit, open-ended, clamped, and suffix byte ranges', () => {
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ status: 'valid', start: 0, end: 9 });
    expect(parseByteRange('bytes=50-', 100)).toEqual({ status: 'valid', start: 50, end: 99 });
    expect(parseByteRange('bytes=80-999', 100)).toEqual({ status: 'valid', start: 80, end: 99 });
    expect(parseByteRange('bytes=-10', 100)).toEqual({ status: 'valid', start: 90, end: 99 });
    expect(parseByteRange('bytes=-500', 100)).toEqual({ status: 'valid', start: 0, end: 99 });
  });

  it('rejects unsatisfiable and multi-range / malformed headers', () => {
    expect(parseByteRange('bytes=100-120', 100)).toEqual({ status: 'unsatisfiable' });
    expect(parseByteRange('bytes=50-20', 100)).toEqual({ status: 'unsatisfiable' });
    expect(parseByteRange('bytes=-0', 100)).toEqual({ status: 'unsatisfiable' });
    expect(parseByteRange('bytes=0-10, 20-30', 100)).toEqual({ status: 'invalid' });
    expect(parseByteRange('items=0-10', 100)).toEqual({ status: 'invalid' });
  });
});

describe('CRLF-safe Content-Disposition builder', () => {
  it('sanitizes header injection characters and encodes Unicode filenames via RFC 5987', () => {
    const header = buildSafeContentDisposition(
      'attachment',
      '../../รูปภาพ\r\nSet-Cookie: evil=1"test.jpg'
    );
    expect(header).not.toContain('\r');
    expect(header).not.toContain('\n');
    expect(header).toContain('attachment; filename=');
    expect(header).toContain("filename*=UTF-8''");
  });
});

describe('Authenticated file streaming & Range responses', () => {
  it('serves 200 OK full payload with private Cache-Control and security headers', async () => {
    const req = new Request('http://localhost:3000/api/media/x/preview', { method: 'GET' });
    const res = await createStreamingFileResponse({
      request: req,
      bucket: 'previews',
      key: sampleKey,
      contentType: 'video/mp4',
      etag: 'test-etag-1',
      cacheControl: 'private, max-age=3600',
      disposition: 'inline',
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(res.headers.get('content-length')).toBe('100');
    expect(res.headers.get('cache-control')).toContain('private');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');

    const body = Buffer.from(await res.arrayBuffer());
    expect(body.equals(samplePayload)).toBe(true);
  });

  it('serves 206 Partial Content for HTTP Range video seeking', async () => {
    const req = new Request('http://localhost:3000/api/media/x/preview', {
      method: 'GET',
      headers: { range: 'bytes=10-29' },
    });

    const res = await createStreamingFileResponse({
      request: req,
      bucket: 'previews',
      key: sampleKey,
      contentType: 'video/mp4',
      etag: 'test-etag-1',
      cacheControl: 'private, max-age=3600',
      disposition: 'inline',
    });

    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 10-29/100');
    expect(res.headers.get('content-length')).toBe('20');

    const slice = Buffer.from(await res.arrayBuffer());
    expect(slice.equals(samplePayload.subarray(10, 30))).toBe(true);
  });

  it('returns 304 Not Modified on matching If-None-Match ETag', async () => {
    const req = new Request('http://localhost:3000/api/media/x/preview', {
      method: 'GET',
      headers: { 'if-none-match': '"test-etag-1"' },
    });

    const res = await createStreamingFileResponse({
      request: req,
      bucket: 'previews',
      key: sampleKey,
      contentType: 'video/mp4',
      etag: 'test-etag-1',
      cacheControl: 'private, max-age=3600',
      disposition: 'inline',
    });

    expect(res.status).toBe(304);
  });

  it('returns 416 Range Not Satisfiable on out-of-bounds range', async () => {
    const req = new Request('http://localhost:3000/api/media/x/preview', {
      method: 'GET',
      headers: { range: 'bytes=500-600' },
    });

    const res = await createStreamingFileResponse({
      request: req,
      bucket: 'previews',
      key: sampleKey,
      contentType: 'video/mp4',
      etag: 'test-etag-1',
      cacheControl: 'private, max-age=3600',
      disposition: 'inline',
    });

    expect(res.status).toBe(416);
    expect(res.headers.get('content-range')).toBe('bytes */100');
  });

  it('validates UUID format strictly before querying media', () => {
    expect(() => assertValidUuid(randomUUID())).not.toThrow();
    expect(() => assertValidUuid('../etc/passwd')).toThrow(AuthError);
    expect(() => assertValidUuid('not-a-uuid')).toThrow(AuthError);
  });
});
