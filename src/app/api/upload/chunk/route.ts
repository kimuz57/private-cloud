import { randomUUID } from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import type { ReadableStream as WebReadableStream } from 'stream/web';
import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import {
  resolveChunkDir,
  resolveChunkFilePath,
  safeUnlinkWithinStorage,
} from '@/lib/storage/paths';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const chunkParamsSchema = z.object({
  uploadId: z.string().uuid('Invalid uploadId'),
  chunkIndex: z.coerce.number().int().min(0, 'Invalid chunkIndex'),
});

class ChunkSizeLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChunkSizeLimitError';
  }
}

export async function POST(request: Request) {
  let tempChunkPath: string | null = null;

  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const url = new URL(request.url);
    const rawUploadId = request.headers.get('x-upload-id') ?? url.searchParams.get('uploadId');
    const rawChunkIndex =
      request.headers.get('x-chunk-index') ?? url.searchParams.get('chunkIndex');

    const parsed = chunkParamsSchema.parse({
      uploadId: rawUploadId,
      chunkIndex: rawChunkIndex,
    });

    if (!request.body) {
      return jsonError(400, 'EMPTY_BODY', 'Chunk request body is empty');
    }

    const session = await prisma.uploadSession.findFirst({
      where: {
        id: parsed.uploadId,
        userId: auth.user.id,
      },
      select: {
        id: true,
        status: true,
        totalSize: true,
        chunkSize: true,
        totalChunks: true,
        expiresAt: true,
      },
    });

    if (!session) {
      return jsonError(404, 'UPLOAD_NOT_FOUND', 'Upload session not found');
    }

    if (session.status !== 'ACTIVE' || session.expiresAt.getTime() <= Date.now()) {
      return jsonError(410, 'UPLOAD_EXPIRED', 'Upload session is no longer active');
    }

    if (parsed.chunkIndex >= session.totalChunks) {
      return jsonError(400, 'INVALID_CHUNK_INDEX', 'Chunk index exceeds totalChunks');
    }

    // Calculate exact expected byte size for this chunk
    const isLastChunk = parsed.chunkIndex === session.totalChunks - 1;
    const expectedBytes = isLastChunk
      ? Number(session.totalSize - BigInt(parsed.chunkIndex) * BigInt(session.chunkSize))
      : session.chunkSize;

    if (expectedBytes <= 0) {
      return jsonError(400, 'INVALID_CHUNK_SIZE', 'Computed chunk size is invalid');
    }

    const chunkDir = resolveChunkDir(session.id);
    await fsPromises.mkdir(chunkDir, { recursive: true, mode: 0o750 });

    const finalChunkPath = resolveChunkFilePath(session.id, parsed.chunkIndex);
    tempChunkPath = `${finalChunkPath}.${randomUUID()}.tmp`;

    let bytesReceived = 0;
    const sizeGuard = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytesReceived += chunk.length;
        if (bytesReceived > expectedBytes) {
          callback(
            new ChunkSizeLimitError(
              `Chunk payload exceeded expected size of ${expectedBytes} bytes`
            )
          );
          return;
        }
        callback(null, chunk);
      },
    });

    const nodeReadable = Readable.fromWeb(request.body as unknown as WebReadableStream<Uint8Array>);
    const fileWritable = fs.createWriteStream(tempChunkPath, { flags: 'wx', mode: 0o640 });

    await pipeline(nodeReadable, sizeGuard, fileWritable);

    if (bytesReceived !== expectedBytes) {
      await safeUnlinkWithinStorage(tempChunkPath);
      tempChunkPath = null;
      return jsonError(
        400,
        'CHUNK_SIZE_MISMATCH',
        `Expected ${expectedBytes} bytes for chunk ${parsed.chunkIndex}, received ${bytesReceived} bytes`
      );
    }

    await fsPromises.rename(tempChunkPath, finalChunkPath);
    tempChunkPath = null;

    // Atomically append chunk index to received_chunks array (idempotent on retry)
    await prisma.$executeRaw`
      UPDATE upload_sessions
      SET received_chunks = array_append(received_chunks, ${parsed.chunkIndex}::integer),
          updated_at = NOW()
      WHERE id = ${session.id}::uuid
        AND NOT (${parsed.chunkIndex}::integer = ANY(received_chunks))
    `;

    return jsonOk({
      uploadId: session.id,
      chunkIndex: parsed.chunkIndex,
      bytesReceived,
      received: true,
    });
  } catch (err) {
    if (tempChunkPath) {
      await safeUnlinkWithinStorage(tempChunkPath).catch(() => undefined);
    }
    if (err instanceof ChunkSizeLimitError) {
      return jsonError(413, 'CHUNK_TOO_LARGE', err.message);
    }
    return handleApiError(err);
  }
}
