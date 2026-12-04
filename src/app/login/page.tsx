import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { LoginForm } from '@/components/login-form';
import { ThemeToggle } from '@/components/theme-toggle';
import appIcon from '@/app/icon.png';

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
        <div className="no-native-drag flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--text-primary)]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={appIcon.src}
            alt=""
            width={28}
            height={28}
            draggable={false}
            className="no-native-drag pointer-events-none h-7 w-7 shrink-0 rounded-lg shadow-xs"
          />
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
