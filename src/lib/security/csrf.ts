import { getConfiguredOrigin, isProxyTrusted } from '@/lib/env';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface CsrfValidationResult {
  ok: boolean;
  reason?: string;
}

function normalizeOrigin(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.origin.toLowerCase();
  } catch {
    return null;
  }
}

function buildExpectedOrigins(headers: Headers): Set<string> {
  const allowed = new Set<string>();

  const configured = normalizeOrigin(getConfiguredOrigin());
  if (configured) {
    allowed.add(configured);
  }

  // In production, strictly pin CSRF validation to the configured APP_ORIGIN only.
  // Never trust client-modifiable Host or X-Forwarded-Host headers to widen allowed origins.
  if (process.env.NODE_ENV === 'production' && allowed.size > 0) {
    return allowed;
  }

  const forwardedHost = isProxyTrusted() ? headers.get('x-forwarded-host') : null;
  const host = (forwardedHost ?? headers.get('host'))?.split(',')[0]?.trim();
  if (host) {
    const forwardedProto = isProxyTrusted()
      ? headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
      : null;

    if (forwardedProto === 'http' || forwardedProto === 'https') {
      const origin = normalizeOrigin(`${forwardedProto}://${host}`);
      if (origin) allowed.add(origin);
    } else {
      const defaultScheme = configured?.startsWith('https://') ? 'https' : 'http';
      const origin = normalizeOrigin(`${defaultScheme}://${host}`);
      if (origin) allowed.add(origin);
    }
  }

  return allowed;
}

/**
 * Validates Origin/Referer and Fetch Metadata headers on mutating requests (POST/PUT/PATCH/DELETE).
 * Enforces strict same-origin policy to prevent CSRF attacks.
 */
export function validateCsrfRequest(request: Request): CsrfValidationResult {
  const method = request.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return { ok: true };
  }

  // 1. Reject explicit cross-site Fetch Metadata immediately
  const secFetchSite = request.headers.get('sec-fetch-site')?.toLowerCase();
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return { ok: false, reason: `Cross-site request blocked (Sec-Fetch-Site: ${secFetchSite})` };
  }

  const expectedOrigins = buildExpectedOrigins(request.headers);
  if (expectedOrigins.size === 0) {
    return { ok: false, reason: 'Unable to determine expected origin' };
  }

  // 2. Check Origin header first (standard for fetch/XHR/forms)
  const originHeader = request.headers.get('origin');
  if (originHeader) {
    const normalized = normalizeOrigin(originHeader);
    if (!normalized || !expectedOrigins.has(normalized)) {
      return { ok: false, reason: 'Origin header does not match allowed host' };
    }
    return { ok: true };
  }

  // 3. Fallback to Referer header when Origin is absent
  const refererHeader = request.headers.get('referer');
  if (refererHeader) {
    const normalized = normalizeOrigin(refererHeader);
    if (!normalized || !expectedOrigins.has(normalized)) {
      return { ok: false, reason: 'Referer origin does not match allowed host' };
    }
    return { ok: true };
  }

  // 4. Fail closed if neither Origin nor Referer is present on a mutating browser request
  return { ok: false, reason: 'Missing Origin and Referer headers on mutating request' };
}
