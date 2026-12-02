import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { prisma } from '@/lib/db';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { AppShell } from '@/components/app-shell';
import {
  SecuritySettingsClient,
  type SerializedSessionItem,
} from '@/components/security-settings-client';

export const metadata: Metadata = {
  title: 'Security Settings',
};

export default async function SecuritySettingsPage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);

  if (!ctx) {
    redirect('/login');
  }

  const activeSessions = await prisma.session.findMany({
    where: {
      userId: ctx.user.id,
      mfaPending: false,
      expiresAt: { gt: new Date() },
    },
    orderBy: { lastActiveAt: 'desc' },
    select: {
      id: true,
      ipAddress: true,
      userAgent: true,
      createdAt: true,
      lastActiveAt: true,
      expiresAt: true,
    },
  });

  const serialized: SerializedSessionItem[] = activeSessions.map((s) => ({
    id: s.id,
    ipAddress: s.ipAddress,
    userAgent: s.userAgent,
    createdAt: s.createdAt.toISOString(),
    lastActiveAt: s.lastActiveAt.toISOString(),
    expiresAt: s.expiresAt.toISOString(),
    isCurrent: s.id === ctx.session.id,
  }));

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="space-y-1 border-b pb-5">
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)]">
            Security Settings
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Manage two-factor authentication (TOTP) and active sessions for your vault account.
          </p>
        </div>

        <SecuritySettingsClient
          username={ctx.user.username}
          role={ctx.user.role}
          initialTotpEnabled={ctx.user.totpEnabled}
          initialSessions={serialized}
        />
      </div>
    </AppShell>
  );
}
