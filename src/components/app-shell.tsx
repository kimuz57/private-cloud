'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useState } from 'react';
import {
  FolderHeart,
  Image as ImageIcon,
  LogOut,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import type { UserRole } from '@prisma/client';
import type { ThemePreference } from '@/lib/auth/cookies';
import { ThemeToggle } from '@/components/theme-toggle';
import appIcon from '@/app/icon.png';

interface AppShellProps {
  user: {
    username: string;
    role: UserRole;
    totpEnabled: boolean;
  };
  initialTheme: ThemePreference;
  children: React.ReactNode;
}

const NAV_ITEMS = [
  { href: '/', label: 'Timeline', Icon: ImageIcon },
  { href: '/albums', label: 'Albums', Icon: FolderHeart },
  { href: '/trash', label: 'Trash', Icon: Trash2 },
  { href: '/settings/security', label: 'Security', Icon: ShieldCheck },
];

export function AppShell({ user, initialTheme, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const [loggingOut, setLoggingOut] = useState(false);

  const isDemo = user.role === 'DEMO';
  const navItems = isDemo
    ? NAV_ITEMS.filter((item) => item.href !== '/trash')
    : NAV_ITEMS;

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await fetch('/api/auth/logout', { method: 'POST' });
    } finally {
      router.replace('/login');
      router.refresh();
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {isDemo && (
        <div
          role="status"
          className="border-b bg-[var(--warning-soft)] px-4 py-2 text-center text-xs font-medium text-[var(--warning)]"
        >
          Portfolio Demo Mode · Read-only access to curated DEMO media only. Uploads, edits, and
          private items are restricted.
        </div>
      )}

      <header className="sticky top-0 z-30 border-b bg-[var(--bg-surface)]/90 backdrop-blur-md">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-6">
            <Link
              href="/"
              className="no-native-drag flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--text-primary)]"
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={appIcon.src}
                alt=""
                width={28}
                height={28}
                draggable={false}
                className="no-native-drag pointer-events-none h-7 w-7 shrink-0 rounded-lg shadow-xs"
              />
              <span className="truncate">Private Cloud</span>
            </Link>

            <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
              {navItems.map(({ href, label, Icon }) => {
                const active =
                  href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
                return (
                  <Link
                    key={href}
                    href={href}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors ${
                      active
                        ? 'bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                        : 'text-[var(--text-muted)] hover:bg-[var(--bg-elevated)]/60 hover:text-[var(--text-primary)]'
                    }`}
                  >
                    <Icon className="h-4 w-4" aria-hidden="true" />
                    <span>{label}</span>
                  </Link>
                );
              })}
            </nav>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="hidden items-center gap-2 rounded-lg border bg-[var(--bg-canvas)] px-2.5 py-1 text-xs sm:flex">
              <span className="max-w-28 truncate font-medium text-[var(--text-primary)]">
                {user.username}
              </span>
              <span
                className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tracking-wide ${
                  isDemo
                    ? 'bg-[var(--warning-soft)] text-[var(--warning)]'
                    : 'bg-[var(--accent-soft)] text-[var(--accent)]'
                }`}
              >
                {user.role}
              </span>
            </div>

            <ThemeToggle initialTheme={initialTheme} />

            <button
              type="button"
              onClick={handleLogout}
              disabled={loggingOut}
              aria-label="Sign out"
              className="inline-flex h-8 items-center gap-1.5 rounded-lg border bg-[var(--bg-surface)] px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)] disabled:opacity-60"
            >
              <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">{loggingOut ? 'Signing out…' : 'Sign out'}</span>
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 pb-20 sm:px-6 md:pb-8">
        {children}
      </main>

      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-30 border-t bg-[var(--bg-surface)]/95 backdrop-blur-md md:hidden"
        style={{ paddingBottom: 'env(safe-area-inset-bottom)' }}
      >
        <div className={`grid ${navItems.length === 3 ? 'grid-cols-3' : 'grid-cols-4'}`}>
          {navItems.map(({ href, label, Icon }) => {
            const active =
              href === '/' ? pathname === '/' : pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={href}
                href={href}
                className={`flex flex-col items-center justify-center gap-1 py-2.5 text-[11px] font-medium transition-colors ${
                  active ? 'text-[var(--accent)]' : 'text-[var(--text-muted)]'
                }`}
              >
                <Icon className="h-4 w-4" aria-hidden="true" />
                <span>{label}</span>
              </Link>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
