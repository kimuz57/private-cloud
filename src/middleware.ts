import { NextResponse, type NextRequest } from 'next/server';
import { validateCsrfRequest } from '@/lib/security/csrf';
import { isCookieSecure } from '@/lib/env';

const PROTECTED_PAGE_PREFIXES = ['/albums', '/trash', '/settings'];

function getSessionCookieNameForEdge(): string {
  return isCookieSecure() ? '__Host-pmcloud_session' : 'pmcloud_session';
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // 1. Public registration is strictly disabled
  if (pathname === '/register' || pathname.startsWith('/register/') || pathname.startsWith('/api/auth/register')) {
    return NextResponse.json(
      { error: { code: 'NOT_FOUND', message: 'Public registration is disabled' } },
      { status: 404, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  // 2. Enforce CSRF Origin/Host check on every mutating API request
  if (pathname.startsWith('/api/')) {
    const csrf = validateCsrfRequest(request);
    if (!csrf.ok) {
      return NextResponse.json(
        { error: { code: 'CSRF_REJECTED', message: 'Cross-origin request rejected' } },
        { status: 403, headers: { 'Cache-Control': 'no-store' } }
      );
    }

    const response = NextResponse.next();
    if (pathname.startsWith('/api/auth/')) {
      response.headers.set('Cache-Control', 'no-store');
    }
    return response;
  }

  // 3. Fast UX redirect for unauthenticated page requests
  // (Cryptographic DB session validation is still enforced inside Server Components & API routes)
  const hasSessionCookie = request.cookies.has(getSessionCookieNameForEdge());
  const isProtectedPage =
    pathname === '/' ||
    PROTECTED_PAGE_PREFIXES.some(
      (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
    );

  if (isProtectedPage && !hasSessionCookie) {
    const loginUrl = new URL('/login', request.url);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico).*)',
  ],
};
