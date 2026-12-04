import { NextResponse, type NextRequest } from 'next/server';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { getClientIp } from '@/lib/security/ip';
import {
  checkAndConsumeApiRateLimit,
  classifyApiBucket,
} from '@/lib/security/api-rate-limit';
import { isCookieSecure } from '@/lib/env';

const PROTECTED_PAGE_PREFIXES = ['/albums', '/trash', '/settings'];
const PUBLIC_API_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/login/verify-2fa',
  '/api/auth/logout',
  '/api/preferences/theme',
  '/api/health',
]);
// Must match 32+ random bytes base64url encoded (prevents malformed cookie DB floods)
const OPAQUE_TOKEN_FORMAT = /^[A-Za-z0-9_-]{43,128}$/;

function getSessionCookieNameForEdge(): string {
  return isCookieSecure() ? '__Host-pmcloud_session' : 'pmcloud_session';
}

function getMfaCookieNameForEdge(): string {
  return isCookieSecure() ? '__Host-pmcloud_mfa' : 'pmcloud_mfa';
}

function isInternalHealthProbe(request: NextRequest, pathname: string): boolean {
  if (pathname !== '/api/health') return false;
  const hasProxyIp =
    Boolean(request.headers.get('cf-connecting-ip')) ||
    Boolean(request.headers.get('x-forwarded-for')) ||
    Boolean(request.headers.get('x-real-ip'));
  return !hasProxyIp;
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Public registration is strictly disabled
  if (
    pathname === '/register' ||
    pathname.startsWith('/register/') ||
    pathname.startsWith('/api/auth/register')
  ) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Public registration is disabled' } },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // 2. API Edge Defense Layer: Rate Limit -> CSRF -> Token Format Gate
  if (pathname.startsWith('/api/')) {
    // 2a. Per-IP API flood limiter (exempting local Docker HEALTHCHECK probes)
    if (!isInternalHealthProbe(request, pathname)) {
      const clientIp = getClientIp(request.headers);
      const bucket = classifyApiBucket(pathname);
      const decision = checkAndConsumeApiRateLimit(clientIp, bucket);

      if (!decision.allowed) {
        return NextResponse.json(
          {
            error: {
              code: 'RATE_LIMITED',
              message: 'Too many requests. Please slow down and try again shortly.',
            },
          },
          {
            status: 429,
            headers: {
              'Cache-Control': 'no-store',
              'Retry-After': String(decision.retryAfterSec),
              'X-RateLimit-Limit': String(decision.limit),
              'X-RateLimit-Remaining': '0',
            },
          }
        );
      }
    }

    // 2b. Strict CSRF Origin / Fetch-Metadata validation on all mutating API requests
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return NextResponse.json(
        { error: { code: 'CSRF_REJECTED', message: 'Cross-origin request rejected' } },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    // 2c. Edge session cookie format gate: reject missing/malformed cookies before touching DB
    if (!PUBLIC_API_PATHS.has(pathname)) {
      const token = request.cookies.get(getSessionCookieNameForEdge())?.value;
      if (!token || !OPAQUE_TOKEN_FORMAT.test(token)) {
        return NextResponse.json(
          { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
      }
    } else if (pathname === '/api/auth/login/verify-2fa') {
      const mfaToken = request.cookies.get(getMfaCookieNameForEdge())?.value;
      if (!mfaToken || !OPAQUE_TOKEN_FORMAT.test(mfaToken)) {
        return NextResponse.json(
          {
            error: {
              code: 'MFA_SESSION_EXPIRED',
              message: 'Your verification session has expired. Please sign in again.',
            },
          },
          { status: 401, headers: { 'Cache-Control': 'no-store' } }
        );
      }
    }

    const response = NextResponse.next();
    if (pathname.startsWith('/api/auth/')) {
      response.headers.set('Cache-Control', 'no-store');
    }
    return response;
  }

  // 3. Fast UX redirect for unauthenticated page requests
  // (Cryptographic DB session validation is still enforced inside Server Components & API routes)
  const sessionToken = request.cookies.get(getSessionCookieNameForEdge())?.value;
  const hasValidFormatSession = Boolean(sessionToken && OPAQUE_TOKEN_FORMAT.test(sessionToken));
  const isProtectedPage =
    pathname === '/' ||
    PROTECTED_PAGE_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
    );

  if (isProtectedPage && !hasValidFormatSession) {
    const loginUrl = new URL('/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icon.png|apple-icon.png|manifest.webmanifest).*)',
  ],
};
