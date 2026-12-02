import { createHash } from 'crypto';
import fs from 'fs';
import fsPromises from 'fs/promises';
import { Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { resolveChunkFilePath, safeUnlinkWithinStorage } from '@/lib/storage/paths';

export interface AssembleResult {
  sha256Hash: string;
  totalBytesWritten: bigint;
}

/**
 * Streams uploaded chunks sequentially to `destinationPath` on disk while computing
 * SHA-256 hash on the fly. Never loads the whole file into Node.js RAM.
 */
export async function assembleChunksStreaming(params: {
  uploadId: string;
  totalChunks: number;
  expectedTotalSize: bigint;
  destinationPath: string;
}): Promise<AssembleResult> {
  const { uploadId, totalChunks, expectedTotalSize, destinationPath } = params;

  const hash = createHash('sha256');
  let totalBytesWritten = BigInt(0);

  const output = fs.createWriteStream(destinationPath, { flags: 'wx', mode: 0o640 });

  try {
    for (let index = 0; index < totalChunks; index += 1) {
      const chunkPath = resolveChunkFilePath(uploadId, index);
      // Verify chunk exists before streaming
      await fsPromises.access(chunkPath, fs.constants.R_OK);

      const hasherStream = new Transform({
        transform(chunk: Buffer, _encoding, callback) {
          hash.update(chunk);
          totalBytesWritten += BigInt(chunk.length);
          callback(null, chunk);
        },
      });

      const input = fs.createReadStream(chunkPath, { highWaterMark: 1024 * 1024 });
      await pipeline(input, hasherStream, output, { end: false });
    }

    await new Promise<void>((resolve, reject) => {
      output.once('error', reject);
      output.end(() => resolve());
    });

    if (totalBytesWritten !== expectedTotalSize) {
      throw new Error(
        `Assembled size mismatch: expected ${expectedTotalSize.toString()} bytes, got ${totalBytesWritten.toString()} bytes`
      );
    }

    return {
      sha256Hash: hash.digest('hex'),
      totalBytesWritten,
    };
  } catch (err) {
    output.destroy();
    await safeUnlinkWithinStorage(destinationPath).catch(() => undefined);
    throw err;
  }
}
