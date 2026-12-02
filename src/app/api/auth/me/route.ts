import { requireAuth } from '@/lib/auth/guards';
import { handleApiError, jsonOk } from '@/lib/http/responses';

export async function GET() {
  try {
    const auth = await requireAuth();
    return jsonOk({
      user: {
        id: auth.user.id,
        username: auth.user.username,
        role: auth.user.role,
        totpEnabled: auth.user.totpEnabled,
        createdAt: auth.user.createdAt,
      },
      session: {
        id: auth.session.id,
        expiresAt: auth.session.expiresAt,
        lastActiveAt: auth.session.lastActiveAt,
      },
      allowedScopes: auth.allowedScopes,
      isReadOnly: auth.isReadOnly,
    });
  } catch (err) {
    return handleApiError(err);
  }
}
