import { describe, expect, it } from 'vitest';
import {
  TRASH_RETENTION_DAYS,
  computeTrashRetention,
  permanentlyPurgeTrashedMedia,
} from '@/lib/media/trash';
import {
  AuthError,
  getVisibilityScopeWhere,
  requireAdmin,
  requireWriteAccess,
  type AuthContext,
} from '@/lib/auth/guards';

function makeAuthCtx(role: 'ADMIN' | 'MEMBER' | 'DEMO'): AuthContext {
  return {
    user: {
      id: `user-${role.toLowerCase()}`,
      username: role.toLowerCase(),
      role,
      totpEnabled: false,
      createdAt: new Date(),
    },
    session: {
      id: 'session-1',
      userId: `user-${role.toLowerCase()}`,
      expiresAt: new Date(Date.now() + 60_000),
      ipAddress: '127.0.0.1',
      userAgent: 'vitest',
      createdAt: new Date(),
      lastActiveAt: new Date(),
    },
    allowedScopes: role === 'DEMO' ? ['DEMO'] : ['PRIVATE', 'DEMO'],
    isReadOnly: role === 'DEMO',
  };
}

describe('30-day Trash retention countdown', () => {
  it('computes accurate days remaining and expiration boundary', () => {
    const deletedAt = new Date('2026-12-01T12:00:00Z');

    const immediate = computeTrashRetention(deletedAt, deletedAt);
    expect(immediate.daysRemaining).toBe(TRASH_RETENTION_DAYS);
    expect(immediate.isExpired).toBe(false);

    const after10Days = computeTrashRetention(
      deletedAt,
      new Date('2026-12-11T12:00:00Z')
    );
    expect(after10Days.daysRemaining).toBe(20);
    expect(after10Days.isExpired).toBe(false);

    const lastHalfDay = computeTrashRetention(
      deletedAt,
      new Date('2026-12-31T00:00:00Z')
    );
    expect(lastHalfDay.daysRemaining).toBe(1);
    expect(lastHalfDay.isExpired).toBe(false);

    const expired = computeTrashRetention(
      deletedAt,
      new Date('2026-12-31T12:01:00Z')
    );
    expect(expired.daysRemaining).toBe(0);
    expect(expired.isExpired).toBe(true);
  });
});

describe('Phase 5 RBAC & DEMO role defense-in-depth', () => {
  it('blocks DEMO role from writes, admin actions, and trash purge', async () => {
    const demoCtx = makeAuthCtx('DEMO');
    expect(getVisibilityScopeWhere('DEMO')).toEqual({ visibilityScope: 'DEMO' });
    expect(() => requireWriteAccess(demoCtx)).toThrow(AuthError);
    expect(() => requireAdmin(demoCtx)).toThrow(AuthError);
    await expect(
      permanentlyPurgeTrashedMedia({ role: 'DEMO', purgeAll: true })
    ).rejects.toThrow(/DEMO/);
  });

  it('allows MEMBER writes while restricting ADMIN-only DEMO curation to ADMIN', () => {
    const memberCtx = makeAuthCtx('MEMBER');
    const adminCtx = makeAuthCtx('ADMIN');

    expect(() => requireWriteAccess(memberCtx)).not.toThrow();
    expect(() => requireAdmin(memberCtx)).toThrow(AuthError);

    expect(() => requireWriteAccess(adminCtx)).not.toThrow();
    expect(() => requireAdmin(adminCtx)).not.toThrow();
  });
});
