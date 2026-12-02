import { z } from 'zod';
import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const querySchema = z.object({
  uploadId: z.string().uuid('Invalid uploadId'),
});

export async function GET(request: Request) {
  try {
    const auth = await requireAuth();
    requireWriteAccess(auth);

    const url = new URL(request.url);
    const parsed = querySchema.parse({
      uploadId: url.searchParams.get('uploadId'),
    });

    const session = await prisma.uploadSession.findFirst({
      where: {
        id: parsed.uploadId,
        userId: auth.user.id,
      },
      select: {
        id: true,
        status: true,
        originalName: true,
        totalSize: true,
        chunkSize: true,
        totalChunks: true,
        receivedChunks: true,
        expiresAt: true,
      },
    });

    if (!session) {
      return jsonError(404, 'UPLOAD_NOT_FOUND', 'Upload session not found');
    }

    const sortedReceived = [...session.receivedChunks].sort((a, b) => a - b);

    return jsonOk({
      uploadId: session.id,
      status: session.status,
      originalName: session.originalName,
      totalSize: session.totalSize.toString(),
      chunkSize: session.chunkSize,
      totalChunks: session.totalChunks,
      receivedChunks: sortedReceived,
      expiresAt: session.expiresAt.toISOString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
