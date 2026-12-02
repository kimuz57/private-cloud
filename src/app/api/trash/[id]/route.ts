import {
  AuthError,
  requireAuth,
  requireWriteAccess,
} from '@/lib/auth/guards';
import { assertValidUuid } from '@/lib/media/access';
import { permanentlyPurgeTrashedMedia } from '@/lib/media/trash';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

type RouteContext = {
  params: Promise<{ id: string }>;
};

export async function DELETE(request: Request, context: RouteContext) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const auth = await requireAuth();
    requireWriteAccess(auth);

    const { id } = await context.params;
    assertValidUuid(id);

    const { purgedIds, freedBytes } = await permanentlyPurgeTrashedMedia({
      role: auth.user.role,
      mediaIds: [id],
    });

    if (purgedIds.length === 0) {
      throw new AuthError(404, 'MEDIA_NOT_FOUND', 'Trashed item not found');
    }

    await writeAuditLog({
      userId: auth.user.id,
      action: 'MEDIA_PURGED',
      ipAddress: getClientIp(request.headers),
      userAgent: getClientUserAgent(request.headers),
      metadata: {
        mediaId: id,
        freedBytes: freedBytes.toString(),
        reason: 'manual-permanent-delete',
      },
    });

    return jsonOk({
      status: 'PURGED',
      mediaId: id,
      freedBytes: freedBytes.toString(),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
