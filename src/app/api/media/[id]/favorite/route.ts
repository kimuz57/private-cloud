import { prisma } from '@/lib/db';
import { requireAuth, requireWriteAccess } from '@/lib/auth/guards';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getAuthorizedMediaAsset } from '@/lib/media/access';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function POST(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    const media = await getAuthorizedMediaAsset(auth, id);

    await prisma.mediaFavorite.upsert({
      where: {
        userId_mediaId: {
          userId: auth.user.id,
          mediaId: media.id,
        },
      },
      create: {
        userId: auth.user.id,
        mediaId: media.id,
      },
      update: {},
    });

    return jsonOk({ mediaId: media.id, isFavorite: true });
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    const media = await getAuthorizedMediaAsset(auth, id);

    await prisma.mediaFavorite.deleteMany({
      where: {
        userId: auth.user.id,
        mediaId: media.id,
      },
    });

    return jsonOk({ mediaId: media.id, isFavorite: false });
  } catch (err) {
    return handleApiError(err);
  }
}
