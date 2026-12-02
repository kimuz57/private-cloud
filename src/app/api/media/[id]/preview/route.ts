import { requireAuth } from '@/lib/auth/guards';
import { getAuthorizedMediaAsset } from '@/lib/media/access';
import { createStreamingFileResponse } from '@/lib/storage/stream';
import { handleApiError, jsonError } from '@/lib/http/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

async function handlePreview(request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    const { id } = await context.params;

    const media = await getAuthorizedMediaAsset(auth, id);

    if (!media.previewKey) {
      return jsonError(
        409,
        'PREVIEW_PROCESSING',
        media.transcodeStatus === 'FAILED'
          ? 'Preview generation failed. You can still download the original file.'
          : 'Preview is still processing. You can download the original file now.',
        undefined,
        { transcodeStatus: media.transcodeStatus }
      );
    }

    const contentType = media.type === 'VIDEO' ? 'video/mp4' : 'image/webp';

    return await createStreamingFileResponse({
      request,
      bucket: 'previews',
      key: media.previewKey,
      contentType,
      etag: `preview-${media.sha256Hash.slice(0, 24)}`,
      cacheControl: 'private, max-age=31536000, immutable',
      disposition: 'inline',
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function GET(request: Request, context: RouteContext) {
  return handlePreview(request, context);
}

export async function HEAD(request: Request, context: RouteContext) {
  return handlePreview(request, context);
}
