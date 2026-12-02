import type { UserRole } from '@prisma/client';
import { prisma } from '@/lib/db';
import { getEnv } from '@/lib/env';
import { generateOpaqueToken, hashToken, isValidOpaqueTokenFormat } from '@/lib/security/crypto';
import {
  clearMfaCookie,
  clearSessionCookie,
  getMfaTokenFromCookies,
  getSessionTokenFromCookies,
  setMfaCookie,
  setSessionCookie,
} from '@/lib/auth/cookies';

const MFA_CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ACTIVITY_REFRESH_INTERVAL_MS = 5 * 60 * 1000; // Throttle lastActiveAt DB writes

export interface AuthenticatedUser {
  id: string;
  username: string;
  role: UserRole;
  totpEnabled: boolean;
  createdAt: Date;
}

export interface ActiveSession {
  id: string;
  userId: string;
  expiresAt: Date;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: Date;
  lastActiveAt: Date;
}

export interface SessionContext {
  user: AuthenticatedUser;
  session: ActiveSession;
}

export interface PendingMfaContext {
  sessionId: string;
  user: {
    id: string;
    username: string;
    role: UserRole;
    totpSecret: string | null;
    totpEnabled: boolean;
    totpLastUsedStep: number | null;
  };
  expiresAt: Date;
}

function computeSessionExpiry(): Date {
  const days = getEnv().SESSION_TTL_DAYS;
  return new Date(Date.now() + days * 24 * 60 * 60 * 1000);
}

/**
 * Create a fully authenticated session with a 256-bit opaque token.
 * Only the SHA-256 hash is stored in PostgreSQL.
 */
export async function createAuthenticatedSession(params: {
  userId: string;
  ipAddress: string;
  userAgent: string;
}): Promise<ActiveSession> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = computeSessionExpiry();

  const session = await prisma.session.create({
    data: {
      userId: params.userId,
      tokenHash,
      mfaPending: false,
      expiresAt,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    },
    select: {
      id: true,
      userId: true,
      expiresAt: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      lastActiveAt: true,
    },
  });

  await clearMfaCookie();
  await setSessionCookie(rawToken, expiresAt);
  return session;
}

/**
 * Create a short-lived (5 min) MFA-pending challenge session after password verification.
 * This token CANNOT authenticate normal API routes or pages.
 */
export async function createPendingMfaSession(params: {
  userId: string;
  ipAddress: string;
  userAgent: string;
}): Promise<void> {
  const rawToken = generateOpaqueToken(32);
  const tokenHash = hashToken(rawToken);
  const expiresAt = new Date(Date.now() + MFA_CHALLENGE_TTL_MS);

  await prisma.session.create({
    data: {
      userId: params.userId,
      tokenHash,
      mfaPending: true,
      expiresAt,
      ipAddress: params.ipAddress,
      userAgent: params.userAgent,
    },
  });

  // Ensure any stale authenticated cookie is cleared while MFA challenge is pending
  await clearSessionCookie();
  await setMfaCookie(rawToken, expiresAt);
}

/**
 * Resolve the current fully authenticated session from the HttpOnly session cookie.
 * Strictly rejects expired sessions and mfaPending sessions.
 */
export async function getCurrentSession(): Promise<SessionContext | null> {
  const rawToken = await getSessionTokenFromCookies();
  if (!isValidOpaqueTokenFormat(rawToken)) return null;

  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const record = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          username: true,
          role: true,
          totpEnabled: true,
          createdAt: true,
        },
      },
    },
  });

  if (!record || record.mfaPending) {
    return null;
  }

  if (record.expiresAt.getTime() <= now.getTime()) {
    // Opportunistically clean up expired session
    await prisma.session.deleteMany({ where: { id: record.id } });
    return null;
  }

  // Throttled lastActiveAt update
  if (now.getTime() - record.lastActiveAt.getTime() > ACTIVITY_REFRESH_INTERVAL_MS) {
    await prisma.session
      .update({
        where: { id: record.id },
        data: { lastActiveAt: now },
      })
      .catch(() => {
        // Non-fatal if session was concurrently revoked
      });
  }

  return {
    user: record.user,
    session: {
      id: record.id,
      userId: record.userId,
      expiresAt: record.expiresAt,
      ipAddress: record.ipAddress,
      userAgent: record.userAgent,
      createdAt: record.createdAt,
      lastActiveAt: record.lastActiveAt,
    },
  };
}

/**
 * Resolve a pending MFA challenge from the HttpOnly MFA challenge cookie.
 */
export async function getPendingMfaSession(): Promise<PendingMfaContext | null> {
  const rawToken = await getMfaTokenFromCookies();
  if (!isValidOpaqueTokenFormat(rawToken)) return null;

  const tokenHash = hashToken(rawToken);
  const now = new Date();

  const record = await prisma.session.findUnique({
    where: { tokenHash },
    include: {
      user: {
        select: {
          id: true,
          username: true,
          role: true,
          totpSecret: true,
          totpEnabled: true,
          totpLastUsedStep: true,
        },
      },
    },
  });

  if (!record || !record.mfaPending) {
    return null;
  }

  if (record.expiresAt.getTime() <= now.getTime()) {
    await prisma.session.deleteMany({ where: { id: record.id } });
    return null;
  }

  return {
    sessionId: record.id,
    user: record.user,
    expiresAt: record.expiresAt,
  };
}

/**
 * Rotate session token upon 2FA verification (deletes pending challenge, issues brand-new session)
 * to eliminate session fixation risks (OWASP A07).
 */
export async function promotePendingMfaSession(params: {
  pendingSessionId: string;
  userId: string;
  ipAddress: string;
  userAgent: string;
}): Promise<ActiveSession> {
  await prisma.session.deleteMany({ where: { id: params.pendingSessionId } });
  return createAuthenticatedSession({
    userId: params.userId,
    ipAddress: params.ipAddress,
    userAgent: params.userAgent,
  });
}

export async function revokeCurrentSession(): Promise<{ sessionId?: string; userId?: string }> {
  const rawToken = await getSessionTokenFromCookies();
  let sessionId: string | undefined;
  let userId: string | undefined;

  if (rawToken) {
    const tokenHash = hashToken(rawToken);
    const existing = await prisma.session.findUnique({
      where: { tokenHash },
      select: { id: true, userId: true },
    });
    if (existing) {
      sessionId = existing.id;
      userId = existing.userId;
      await prisma.session.deleteMany({ where: { id: existing.id } });
    }
  }

  const rawMfaToken = await getMfaTokenFromCookies();
  if (rawMfaToken) {
    await prisma.session.deleteMany({ where: { tokenHash: hashToken(rawMfaToken) } });
  }

  await clearSessionCookie();
  await clearMfaCookie();
  return { sessionId, userId };
}

export async function revokeSessionById(sessionId: string, ownerUserId: string): Promise<boolean> {
  const result = await prisma.session.deleteMany({
    where: {
      id: sessionId,
      userId: ownerUserId,
    },
  });
  return result.count > 0;
}

export async function revokeAllOtherSessions(
  currentSessionId: string,
  ownerUserId: string
): Promise<number> {
  const result = await prisma.session.deleteMany({
    where: {
      userId: ownerUserId,
      id: { not: currentSessionId },
    },
  });
  return result.count;
}
