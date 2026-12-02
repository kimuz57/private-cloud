'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Eye, EyeOff, KeyRound, Loader2, ShieldCheck } from 'lucide-react';

type LoginStep = 'credentials' | 'totp';

interface ApiErrorBody {
  error?: {
    code?: string;
    message?: string;
    details?: {
      retryAfterSec?: number;
    };
  };
}

export function LoginForm() {
  const router = useRouter();
  const [step, setStep] = useState<LoginStep>('credentials');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [totpCode, setTotpCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const usernameRef = useRef<HTMLInputElement>(null);
  const totpRef = useRef<HTMLInputElement>(null);

  const handleCredentialsSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    if (!username.trim() || !password) {
      setError('Enter both your username and password to continue.');
      usernameRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          username: username.trim(),
          password,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiErrorBody & {
        status?: 'AUTHENTICATED' | 'MFA_REQUIRED';
      };

      if (!response.ok) {
        setError(payload.error?.message ?? 'Sign in failed. Check your credentials and try again.');
        return;
      }

      if (payload.status === 'MFA_REQUIRED') {
        setPassword('');
        setStep('totp');
        setTotpCode('');
        requestAnimationFrame(() => totpRef.current?.focus());
        return;
      }

      router.replace('/');
      router.refresh();
    } catch {
      setError('Unable to reach the server. Check your network connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleTotpSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);

    const digits = totpCode.replace(/\s+/g, '');
    if (!/^\d{6}$/.test(digits)) {
      setError('Enter the 6-digit code from your authenticator app.');
      totpRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch('/api/auth/login/verify-2fa', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: digits }),
      });

      const payload = (await response.json().catch(() => ({}))) as ApiErrorBody;
      if (!response.ok) {
        if (payload.error?.code === 'MFA_SESSION_EXPIRED' || payload.error?.code === 'RATE_LIMITED') {
          setStep('credentials');
          setTotpCode('');
        }
        setError(payload.error?.message ?? 'Verification code was rejected. Try again.');
        return;
      }

      router.replace('/');
      router.refresh();
    } catch {
      setError('Unable to reach the server. Check your network connection and try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const resetToCredentials = () => {
    setStep('credentials');
    setTotpCode('');
    setError(null);
    requestAnimationFrame(() => usernameRef.current?.focus());
  };

  if (step === 'totp') {
    return (
      <form onSubmit={handleTotpSubmit} className="space-y-5" noValidate>
        <div className="flex items-start gap-3 rounded-xl border bg-[var(--bg-canvas)] p-3.5">
          <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <div className="space-y-0.5 text-sm">
            <p className="font-medium text-[var(--text-primary)]">Two-factor verification</p>
            <p className="text-xs text-[var(--text-muted)]">
              Open your authenticator app and enter the current 6-digit code for{' '}
              <span className="font-medium text-[var(--text-secondary)]">{username}</span>.
            </p>
          </div>
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor="totp-code"
            className="block text-xs font-medium text-[var(--text-secondary)]"
          >
            Authentication code
          </label>
          <input
            ref={totpRef}
            id="totp-code"
            name="totpCode"
            type="text"
            inputMode="numeric"
            autoComplete="one-time-code"
            spellCheck={false}
            maxLength={6}
            placeholder="000000…"
            value={totpCode}
            onChange={(e) => setTotpCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
            className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2.5 text-center font-mono text-xl tracking-[0.35em] text-[var(--text-primary)] tabular-nums placeholder:tracking-normal placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
        </div>

        {error && (
          <div
            role="alert"
            aria-live="polite"
            className="rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--danger)]"
          >
            {error}
          </div>
        )}

        <div className="space-y-2.5">
          <button
            type="submit"
            disabled={submitting}
            className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
          >
            {submitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                <span>Verifying…</span>
              </>
            ) : (
              <span>Verify &amp; Sign In</span>
            )}
          </button>

          <button
            type="button"
            onClick={resetToCredentials}
            disabled={submitting}
            className="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-xl border bg-[var(--bg-surface)] px-4 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Use a different account</span>
          </button>
        </div>
      </form>
    );
  }

  return (
    <form onSubmit={handleCredentialsSubmit} className="space-y-4" noValidate>
      <div className="space-y-1.5">
        <label
          htmlFor="login-username"
          className="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Username
        </label>
        <input
          ref={usernameRef}
          id="login-username"
          name="username"
          type="text"
          autoComplete="username"
          spellCheck={false}
          autoCapitalize="none"
          placeholder="Enter username…"
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
        />
      </div>

      <div className="space-y-1.5">
        <label
          htmlFor="login-password"
          className="block text-xs font-medium text-[var(--text-secondary)]"
        >
          Password
        </label>
        <div className="relative">
          <input
            id="login-password"
            name="password"
            type={showPassword ? 'text' : 'password'}
            autoComplete="current-password"
            placeholder="Enter password…"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="w-full rounded-xl border bg-[var(--bg-canvas)] py-2.5 pr-10 pl-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)]"
          />
          <button
            type="button"
            onClick={() => setShowPassword((prev) => !prev)}
            aria-label={showPassword ? 'Hide password' : 'Show password'}
            className="absolute inset-y-0 right-1.5 my-auto inline-flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-muted)] transition-colors hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
          >
            {showPassword ? (
              <EyeOff className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Eye className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          aria-live="polite"
          className="rounded-xl border border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--danger)]"
        >
          {error}
        </div>
      )}

      <button
        type="submit"
        disabled={submitting}
        className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] disabled:opacity-60"
      >
        {submitting ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            <span>Signing in…</span>
          </>
        ) : (
          <>
            <KeyRound className="h-4 w-4" aria-hidden="true" />
            <span>Sign In</span>
          </>
        )}
      </button>

      <p className="pt-1 text-center text-xs text-[var(--text-muted)]">
        Private server vault · Accounts are provisioned exclusively via server CLI.
      </p>
    </form>
  );
}
