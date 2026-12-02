import { isProxyTrusted } from '@/lib/env';

const MAX_UA_LENGTH = 512;
const MAX_IP_LENGTH = 64;

/**
 * Extracts the client IP address safely.
 * Only trusts X-Forwarded-For / X-Real-IP when TRUST_PROXY=true (e.g., behind hardened Nginx).
 * Prevents rate-limit bypass via spoofed headers when exposed directly.
 */
export function getClientIp(headers: Headers): string {
  if (isProxyTrusted()) {
    const realIp = headers.get('x-real-ip')?.trim();
    if (realIp) {
      return realIp.slice(0, MAX_IP_LENGTH);
    }

    const forwardedFor = headers.get('x-forwarded-for');
    if (forwardedFor) {
      const firstIp = forwardedFor.split(',')[0]?.trim();
      if (firstIp) {
        return firstIp.slice(0, MAX_IP_LENGTH);
      }
    }
  }

  return '127.0.0.1';
}

export function getClientUserAgent(headers: Headers): string {
  const ua = headers.get('user-agent')?.trim() || 'unknown';
  return ua.slice(0, MAX_UA_LENGTH);
}
