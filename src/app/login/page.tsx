import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Lock } from 'lucide-react';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { LoginForm } from '@/components/login-form';
import { ThemeToggle } from '@/components/theme-toggle';

export const metadata: Metadata = {
  title: 'Sign In',
};

export default async function LoginPage() {
  const [session, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);

  if (session) {
    redirect('/');
  }

  return (
    <div className="relative flex min-h-dvh flex-col bg-[var(--bg-canvas)]">
      <header className="flex items-center justify-between px-5 py-4 sm:px-8">
        <div className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--text-primary)]">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[var(--text-primary)] text-[var(--bg-surface)]">
            <Lock className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <span>Private Media Cloud</span>
        </div>
        <ThemeToggle initialTheme={theme} />
      </header>

      <main
        id="main-content"
        className="flex flex-1 items-center justify-center px-4 py-10 sm:px-6"
      >
        <div className="w-full max-w-sm space-y-6">
          <div className="space-y-1.5">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)] text-balance">
              Sign in to your vault
            </h1>
            <p className="text-sm text-[var(--text-muted)]">
              Access your private photo and video archive over an authenticated session.
            </p>
          </div>

          <div className="rounded-2xl border bg-[var(--bg-surface)] p-6 shadow-xs">
            <LoginForm />
          </div>
        </div>
      </main>
    </div>
  );
}
