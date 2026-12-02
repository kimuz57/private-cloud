import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ArrowRight, CheckCircle2, Image as ImageIcon, ShieldAlert, ShieldCheck } from 'lucide-react';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import { getCurrentSession } from '@/lib/auth/session';
import { getVisibleScopesForRole } from '@/lib/auth/guards';
import { AppShell } from '@/components/app-shell';

export default async function HomePage() {
  const [ctx, theme] = await Promise.all([getCurrentSession(), getThemeFromCookies()]);

  if (!ctx) {
    redirect('/login');
  }

  const visibleScopes = getVisibleScopesForRole(ctx.user.role);
  const needsTotpPrompt = ctx.user.role !== 'DEMO' && !ctx.user.totpEnabled;

  return (
    <AppShell user={ctx.user} initialTheme={theme}>
      <div className="space-y-6">
        <section className="flex flex-col justify-between gap-4 border-b pb-5 sm:flex-row sm:items-end">
          <div className="space-y-1">
            <h1 className="text-2xl font-semibold tracking-tight text-[var(--text-primary)] text-balance">
              Timeline
            </h1>
            <p className="text-sm text-[var(--text-muted)]">
              Signed in as <span className="font-medium text-[var(--text-primary)]">{ctx.user.username}</span>{' '}
              · Visibility scope:{' '}
              <span className="font-mono text-xs text-[var(--text-secondary)]">
                {visibleScopes.join(', ')}
              </span>
            </p>
          </div>

          <Link
            href="/settings/security"
            className="inline-flex h-9 items-center gap-2 self-start rounded-xl border bg-[var(--bg-surface)] px-3.5 text-xs font-medium text-[var(--text-primary)] transition-colors hover:bg-[var(--bg-elevated)] sm:self-auto"
          >
            {ctx.user.totpEnabled ? (
              <ShieldCheck className="h-4 w-4 text-[var(--success)]" aria-hidden="true" />
            ) : (
              <ShieldAlert className="h-4 w-4 text-[var(--warning)]" aria-hidden="true" />
            )}
            <span>{ctx.user.totpEnabled ? '2FA Protected' : 'Security Settings'}</span>
          </Link>
        </section>

        {needsTotpPrompt && (
          <div className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-4 sm:flex-row sm:items-center">
            <div className="space-y-0.5">
              <p className="text-sm font-medium text-[var(--warning)]">
                Enable two-factor authentication (TOTP)
              </p>
              <p className="text-xs text-[var(--text-secondary)]">
                Protect your private photo archive with a 6-digit authenticator app code.
              </p>
            </div>
            <Link
              href="/settings/security"
              className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-[var(--text-primary)] px-3 text-xs font-medium text-[var(--bg-surface)] transition-opacity hover:opacity-90"
            >
              <span>Configure 2FA</span>
              <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
            </Link>
          </div>
        )}

        <section className="rounded-2xl border bg-[var(--bg-surface)] p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-elevated)] text-[var(--text-muted)]">
            <ImageIcon className="h-6 w-6" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-[var(--text-primary)]">
            Your vault foundation is active
          </h2>
          <p className="mx-auto mt-1.5 max-w-md text-sm text-[var(--text-muted)]">
            Phase 1 authentication, Argon2id credentials, TOTP 2FA, CSRF guards, rate limiting, and
            PostgreSQL session management are live. Chunked uploads and media timeline arrive in the
            next phases.
          </p>

          <dl className="mx-auto mt-6 grid max-w-2xl grid-cols-1 gap-3 text-left sm:grid-cols-3">
            <div className="rounded-xl border bg-[var(--bg-canvas)] p-3.5">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                Session Storage
              </dt>
              <dd className="mt-1 text-xs font-medium text-[var(--text-primary)]">
                HttpOnly Cookie + SHA-256 DB Hash
              </dd>
            </div>
            <div className="rounded-xl border bg-[var(--bg-canvas)] p-3.5">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                Access Policy
              </dt>
              <dd className="mt-1 text-xs font-medium text-[var(--text-primary)]">
                {ctx.user.role === 'DEMO' ? 'Read-Only (DEMO scope)' : `${ctx.user.role} (Read/Write)`}
              </dd>
            </div>
            <div className="rounded-xl border bg-[var(--bg-canvas)] p-3.5">
              <dt className="flex items-center gap-1.5 text-xs font-medium text-[var(--text-muted)]">
                <CheckCircle2 className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                Client Storage
              </dt>
              <dd className="mt-1 text-xs font-medium text-[var(--text-primary)]">
                Cookie-Only State (Zero Web Storage)
              </dd>
            </div>
          </dl>
        </section>
      </div>
    </AppShell>
  );
}
