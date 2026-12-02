import { z } from 'zod';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { setThemeCookie, type ThemePreference } from '@/lib/auth/cookies';
import { handleApiError, jsonError, jsonOk } from '@/lib/http/responses';

const themeSchema = z.object({
  theme: z.enum(['light', 'dark', 'system']),
});

export async function POST(request: Request) {
  try {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return jsonError(403, 'CSRF_REJECTED', 'Cross-origin request rejected');
    }

    const body = await request.json().catch(() => null);
    const parsed = themeSchema.parse(body);

    await setThemeCookie(parsed.theme as ThemePreference);
    return jsonOk({ theme: parsed.theme });
  } catch (err) {
    return handleApiError(err);
  }
}
