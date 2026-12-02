import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp, getClientUserAgent } from '@/lib/security/ip';
import { writeAuditLog } from '@/lib/security/audit';
import { revokeCurrentSession } from '@/lib/auth/session';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

export async function POST(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const { sessionId, userId } = await revokeCurrentSession();

    if (userId) {
      await writeAuditLog({
        userId,
        action: 'LOGOUT',
        ipAddress: getClientIp(request.headers),
        userAgent: getClientUserAgent(request.headers),
        metadata: { sessionId: sessionId ?? null },
      });
    }

    return jsonOk({ status: 'LOGGED_OUT' });
  } catch (err) {
    return handleApiError(err);
  }
}
