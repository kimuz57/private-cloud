import type { UserRole, VisibilityScope } from '@prisma/client';
import { getCurrentSession, type SessionContext } from '@/lib/auth/session';

export class AuthError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'AuthError';
    this.status = status;
    this.code = code;
  }
}

export interface AuthContext extends SessionContext {
  allowedScopes: VisibilityScope[];
  isReadOnly: boolean;
}

/**
 * Pure RBAC policy: determines which visibility scopes a role is allowed to read.
 * - DEMO is strictly restricted to ['DEMO'] at the DB query level.
 * - ADMIN and MEMBER share access to ['PRIVATE', 'DEMO'].
 */
export function getVisibleScopesForRole(role: UserRole): VisibilityScope[] {
  if (role === 'DEMO') {
    return ['DEMO'];
  }
  return ['PRIVATE', 'DEMO'];
}

export function isReadOnlyRole(role: UserRole): boolean {
  return role === 'DEMO';
}

export function canWriteForRole(role: UserRole): boolean {
  return role === 'ADMIN' || role === 'MEMBER';
}

export function canAccessVisibilityScope(role: UserRole, scope: VisibilityScope): boolean {
  if (role === 'DEMO') {
    return scope === 'DEMO';
  }
  return scope === 'PRIVATE' || scope === 'DEMO';
}

/**
 * Reusable Prisma `where` fragment for Media and Album queries.
 * Enforces DEMO isolation directly in every database query.
 */
export function getVisibilityScopeWhere(role: UserRole): {
  visibilityScope: VisibilityScope | { in: VisibilityScope[] };
} {
  if (role === 'DEMO') {
    return { visibilityScope: 'DEMO' };
  }
  return { visibilityScope: { in: ['PRIVATE', 'DEMO'] } };
}

/**
 * Require a valid, fully authenticated (2FA-completed) session.
 */
export async function requireAuth(): Promise<AuthContext> {
  const ctx = await getCurrentSession();
  if (!ctx) {
    throw new AuthError(401, 'UNAUTHORIZED', 'Authentication required');
  }

  return {
    ...ctx,
    allowedScopes: getVisibleScopesForRole(ctx.user.role),
    isReadOnly: isReadOnlyRole(ctx.user.role),
  };
}

/**
 * Enforce write permission (blocks DEMO accounts unconditionally with 403).
 */
export function requireWriteAccess(auth: AuthContext): void {
  if (!canWriteForRole(auth.user.role)) {
    throw new AuthError(
      403,
      'DEMO_READ_ONLY',
      'Demo accounts are strictly read-only and cannot modify data or settings'
    );
  }
}

/**
 * Enforce ADMIN-only privilege.
 */
export function requireAdmin(auth: AuthContext): void {
  if (auth.user.role !== 'ADMIN') {
    throw new AuthError(403, 'FORBIDDEN', 'Administrator privilege required');
  }
}
