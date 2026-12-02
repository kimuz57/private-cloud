import { requireAuth } from '@/lib/auth/guards';
import { getAuthorizedMediaAsset } from '@/lib/media/access';
import { createStreamingFileResponse } from '@/lib/storage/stream';
import { handleApiError, jsonError } from '@/lib/http/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

async function handleThumb(request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    const { id } = await context.params;
    const url = new URL(request.url);
    const allowDeletedForWriters = url.searchParams.get('includeDeleted') === '1';

    const media = await getAuthorizedMediaAsset(auth, id, { allowDeletedForWriters });

    if (!media.thumbKey) {
      return jsonError(404, 'THUMB_NOT_READY', 'Thumbnail is still being generated', undefined, {
        transcodeStatus: media.transcodeStatus,
      });
    }

    return await createStreamingFileResponse({
      request,
      bucket: 'thumbnails',
      key: media.thumbKey,
      contentType: 'image/webp',
      etag: `thumb-${media.sha256Hash.slice(0, 24)}`,
      cacheControl: 'private, max-age=31536000, immutable',
      disposition: 'inline',
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function GET(request: Request, context: RouteContext) {
  return handleThumb(request, context);
}

export async function HEAD(request: Request, context: RouteContext) {
  return handleThumb(request, context);
}
