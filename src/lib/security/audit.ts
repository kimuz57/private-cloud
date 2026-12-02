import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

export type AuditAction =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_MFA_REQUIRED'
  | 'LOGIN_FAILED'
  | 'LOGIN_RATE_LIMITED'
  | 'TOTP_VERIFIED'
  | 'TOTP_FAILED'
  | 'TOTP_RATE_LIMITED'
  | 'TOTP_SETUP_STARTED'
  | 'TOTP_ENABLED'
  | 'TOTP_DISABLED'
  | 'LOGOUT'
  | 'SESSION_REVOKED'
  | 'SESSIONS_REVOKED_OTHERS'
  | 'USER_CREATED'
  | 'MEDIA_UPLOADED'
  | 'MEDIA_DELETED'
  | 'MEDIA_RESTORED'
  | 'MEDIA_PURGED'
  | 'MEDIA_SCOPE_CHANGED'
  | 'ALBUM_CREATED'
  | 'ALBUM_UPDATED'
  | 'ALBUM_DELETED';

const REDACTED_KEYS = new Set([
  'password',
  'passwordHash',
  'token',
  'tokenHash',
  'secret',
  'totpSecret',
  'code',
  'cookie',
  'authorization',
]);

function sanitizeMetadata(
  metadata?: Record<string, unknown>
): Prisma.InputJsonValue | undefined {
  if (!metadata) return undefined;
  const clean: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (REDACTED_KEYS.has(key.toLowerCase()) || REDACTED_KEYS.has(key)) {
      continue;
    }
    if (
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean' ||
      value === null
    ) {
      clean[key] = value as Prisma.InputJsonValue;
    } else if (Array.isArray(value)) {
      clean[key] = value.map((item) => String(item));
    }
  }
  return clean;
}

export async function writeAuditLog(params: {
  userId?: string | null;
  action: AuditAction;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        userId: params.userId ?? null,
        action: params.action,
        ipAddress: params.ipAddress?.slice(0, 64) ?? null,
        userAgent: params.userAgent?.slice(0, 512) ?? null,
        metadata: sanitizeMetadata(params.metadata),
      },
    });
  } catch (err) {
    // Audit logging must not crash user-facing auth error paths, but always log server-side
    console.error('[audit] failed to write audit log:', params.action, err);
  }
}
