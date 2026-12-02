import { cookies } from 'next/headers';
import { isCookieSecure } from '@/lib/env';

export type ThemePreference = 'light' | 'dark' | 'system';

const DEV_SESSION_COOKIE = 'pmcloud_session';
const PROD_SESSION_COOKIE = '__Host-pmcloud_session';
const DEV_MFA_COOKIE = 'pmcloud_mfa';
const PROD_MFA_COOKIE = '__Host-pmcloud_mfa';
export const THEME_COOKIE_NAME = 'pmcloud_theme';

export function getSessionCookieName(): string {
  return isCookieSecure() ? PROD_SESSION_COOKIE : DEV_SESSION_COOKIE;
}

export function getMfaCookieName(): string {
  return isCookieSecure() ? PROD_MFA_COOKIE : DEV_MFA_COOKIE;
}

export async function getSessionTokenFromCookies(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get(getSessionCookieName())?.value ?? null;
}

export async function getMfaTokenFromCookies(): Promise<string | null> {
  const cookieStore = await cookies();
  return cookieStore.get(getMfaCookieName())?.value ?? null;
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies();
  const secure = isCookieSecure();
  cookieStore.set(getSessionCookieName(), token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  const secure = isCookieSecure();
  cookieStore.set(getSessionCookieName(), '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

export async function setMfaCookie(token: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies();
  const secure = isCookieSecure();
  cookieStore.set(getMfaCookieName(), token, {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export async function clearMfaCookie(): Promise<void> {
  const cookieStore = await cookies();
  const secure = isCookieSecure();
  cookieStore.set(getMfaCookieName(), '', {
    httpOnly: true,
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 0,
  });
}

export async function getThemeFromCookies(): Promise<ThemePreference> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(THEME_COOKIE_NAME)?.value;
  if (raw === 'light' || raw === 'dark' || raw === 'system') {
    return raw;
  }
  return 'system';
}

export async function setThemeCookie(theme: ThemePreference): Promise<void> {
  const cookieStore = await cookies();
  const secure = isCookieSecure();
  cookieStore.set(THEME_COOKIE_NAME, theme, {
    httpOnly: false, // Read only for non-sensitive UI theme state; still strictly Cookie-only
    secure,
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 365, // 1 year
  });
}
