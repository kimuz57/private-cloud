import { requireAuth } from '@/lib/auth/guards';
import { getAuthorizedMediaAsset } from '@/lib/media/access';
import { createStreamingFileResponse } from '@/lib/storage/stream';
import { handleApiError } from '@/lib/http/responses';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type RouteContext = {
  params: Promise<{ id: string }>;
};

async function handleOriginal(request: Request, context: RouteContext) {
  try {
    const auth = await requireAuth();
    const { id } = await context.params;
    const url = new URL(request.url);
    const isDownload = url.searchParams.get('download') === '1';

    const media = await getAuthorizedMediaAsset(auth, id);

    return await createStreamingFileResponse({
      request,
      bucket: 'originals',
      key: media.originalKey,
      contentType: media.mimeType,
      etag: `orig-${media.sha256Hash}`,
      cacheControl: 'private, max-age=3600',
      disposition: isDownload ? 'attachment' : 'inline',
      downloadFilename: isDownload ? media.originalName : undefined,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function GET(request: Request, context: RouteContext) {
  return handleOriginal(request, context);
}

export async function HEAD(request: Request, context: RouteContext) {
  return handleOriginal(request, context);
}
