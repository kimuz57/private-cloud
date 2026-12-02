import { prisma } from '@/lib/db';
import {
  AuthError,
  getVisibilityScopeWhere,
  requireAuth,
  requireWriteAccess,
} from '@/lib/auth/guards';
import { assertValidUuid } from '@/lib/media/access';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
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
    assertValidUuid(id);

    const updated = await prisma.media.updateMany({
      where: {
        id,
        ...getVisibilityScopeWhere(auth.user.role),
        deletedAt: { not: null },
      },
      data: { deletedAt: null },
    });

    if (updated.count === 0) {
      throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Trashed item not found');
    }

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_RESTORED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: { mediaId: id },
    });

    return jsonOk({ status: 'RESTORED', mediaId: id });
  } catch (err) {
    return handleApiError(err);
  }
}
