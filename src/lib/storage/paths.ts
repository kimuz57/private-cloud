import fs from 'fs/promises';
import path from 'path';

export type StorageBucket = 'originals' | 'thumbnails' | 'previews' | 'chunks';

const VALID_BUCKETS = new Set<StorageBucket>(['originals', 'thumbnails', 'previews', 'chunks']);
const SAFE_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/;
const SAFE_UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Resolve STORAGE_ROOT safely and refuse any path inside Next.js `public/` directory.
 */
export function getStorageRoot(): string {
  const configured = process.env.STORAGE_ROOT || './storage-dev';
  const resolvedRoot = path.resolve(configured);
  const publicDir = path.resolve(process.cwd(), 'public');

  if (
    resolvedRoot === publicDir ||
    resolvedRoot.startsWith(`${publicDir}${path.sep}`)
  ) {
    throw new Error('SECURITY VIOLATION: STORAGE_ROOT must NEVER be inside Next.js public/');
  }

  return resolvedRoot;
}

export function getBucketDir(bucket: StorageBucket): string {
  if (!VALID_BUCKETS.has(bucket)) {
    throw new Error(`Invalid storage bucket: ${bucket}`);
  }
  const root = getStorageRoot();
  const bucketDir = path.resolve(root, bucket);
  if (!bucketDir.startsWith(`${root}${path.sep}`)) {
    throw new Error('Bucket path escaped STORAGE_ROOT');
  }
  return bucketDir;
}

/**
 * Ensure all 4 storage buckets exist on disk (originals, thumbnails, previews, chunks).
 */
export async function ensureStorageDirectories(): Promise<void> {
  const buckets: StorageBucket[] = ['originals', 'thumbnails', 'previews', 'chunks'];
  await Promise.all(
    buckets.map((bucket) => fs.mkdir(getBucketDir(bucket), { recursive: true, mode: 0o750 }))
  );
}

/**
 * Strict path traversal guard for media asset keys (UUID.ext only).
 */
export function resolveStorageKeyPath(
  bucket: Exclude<StorageBucket, 'chunks'>,
  key: string
): string {
  if (!SAFE_KEY_PATTERN.test(key)) {
    throw new Error('Invalid storage key format (must be <uuid>.<ext>)');
  }

  const bucketDir = getBucketDir(bucket);
  const resolved = path.resolve(bucketDir, key);

  if (!resolved.startsWith(`${bucketDir}${path.sep}`)) {
    throw new Error('Path traversal attempt blocked');
  }

  return resolved;
}

/**
 * Resolve a temporary working file path inside a bucket (e.g., <uuid>.tmp or <uuid>.mp4.tmp).
 */
export function resolveTempBucketFilePath(
  bucket: Exclude<StorageBucket, 'chunks'>,
  uploadOrMediaId: string,
  suffix: string
): string {
  if (!SAFE_UUID_PATTERN.test(uploadOrMediaId)) {
    throw new Error('Invalid UUID for temp file');
  }
  if (!/^[a-z0-9._-]{1,24}$/.test(suffix) || suffix.includes('..')) {
    throw new Error('Invalid temp file suffix');
  }

  const bucketDir = getBucketDir(bucket);
  const resolved = path.resolve(bucketDir, `${uploadOrMediaId}.${suffix}`);
  if (!resolved.startsWith(`${bucketDir}${path.sep}`)) {
    throw new Error('Temp file path escaped bucket directory');
  }
  return resolved;
}

export function resolveChunkDir(uploadId: string): string {
  if (!SAFE_UUID_PATTERN.test(uploadId)) {
    throw new Error('Invalid upload session ID');
  }

  const chunksRoot = getBucketDir('chunks');
  const dir = path.resolve(chunksRoot, uploadId);
  if (!dir.startsWith(`${chunksRoot}${path.sep}`)) {
    throw new Error('Chunk directory escaped chunks root');
  }
  return dir;
}

export function resolveChunkFilePath(uploadId: string, chunkIndex: number): string {
  if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > 1_000_000) {
    throw new Error('Invalid chunk index');
  }

  const chunkDir = resolveChunkDir(uploadId);
  const filePath = path.resolve(chunkDir, `${chunkIndex}.part`);
  if (!filePath.startsWith(`${chunkDir}${path.sep}`)) {
    throw new Error('Chunk file path escaped upload chunk directory');
  }
  return filePath;
}

/**
 * Verify target path is strictly beneath STORAGE_ROOT before deleting.
 */
export async function safeUnlinkWithinStorage(targetPath: string): Promise<void> {
  const root = getStorageRoot();
  const resolved = path.resolve(targetPath);
  if (!resolved.startsWith(`${root}${path.sep}`)) {
    throw new Error('Refused to unlink path outside STORAGE_ROOT');
  }

  try {
    await fs.unlink(resolved);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
      throw err;
    }
  }
}

/**
 * Verify target directory is strictly beneath STORAGE_ROOT/chunks before recursive deletion.
 */
export async function safeRemoveChunkDir(uploadId: string): Promise<void> {
  const chunksRoot = getBucketDir('chunks');
  const dir = resolveChunkDir(uploadId);
  if (!dir.startsWith(`${chunksRoot}${path.sep}`) || dir === chunksRoot) {
    throw new Error('Refused to remove directory outside STORAGE_ROOT/chunks');
  }

  await fs.rm(dir, { recursive: true, force: true });
}
