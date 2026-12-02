import { isProxyTrusted } from '@/lib/env';

const MAX_UA_LENGTH = 512;
const MAX_IP_LENGTH = 64;

/**
 * Extracts the client IP address safely.
 * Only trusts CF-Connecting-IP / X-Real-IP / X-Forwarded-For when TRUST_PROXY=true
 * (e.g., behind Cloudflare Tunnel or hardened Nginx).
 * Prevents rate-limit bypass via spoofed headers when exposed directly.
 */
export function getClientIp(headers: Headers): string {
  if (isProxyTrusted()) {
    // Cloudflare Tunnel / Cloudflare Proxy canonical client IP header
    const cfIp = headers.get('cf-connecting-ip')?.trim();
    if (cfIp) {
      return cfIp.slice(0, MAX_IP_LENGTH);
    }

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
