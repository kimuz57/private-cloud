'use client';

import { useState } from 'react';
import {
  Check,
  Copy,
  Laptop,
  Loader2,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Trash2,
} from 'lucide-react';
import type { UserRole } from '@prisma/client';

export interface SerializedSessionItem {
  id: string;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  isCurrent: boolean;
}

interface SecuritySettingsClientProps {
  username: string;
  role: UserRole;
  initialTotpEnabled: boolean;
  initialSessions: SerializedSessionItem[];
}

function formatDateTime(iso: string): string {
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: 'medium',
      timeStyle: 'short',
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export function SecuritySettingsClient({
  username,
  role,
  initialTotpEnabled,
  initialSessions,
}: SecuritySettingsClientProps) {
  const isDemo = role === 'DEMO';

  const [totpEnabled, setTotpEnabled] = useState(initialTotpEnabled);
  const [sessions, setSessions] = useState<SerializedSessionItem[]>(initialSessions);

  // 2FA Setup state
  const [setupPassword, setSetupPassword] = useState('');
  const [setupData, setSetupData] = useState<{
    qrCodeDataUrl: string;
    secretBase32: string;
  } | null>(null);
  const [verifyCode, setVerifyCode] = useState('');
  const [copiedSecret, setCopiedSecret] = useState(false);

  // 2FA Disable state
  const [showDisableForm, setShowDisableForm] = useState(false);
  const [disablePassword, setDisablePassword] = useState('');
  const [disableCode, setDisableCode] = useState('');

  // Status & loading
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(
    null
  );

  const handleStartSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusyAction('setup');
    try {
      const res = await fetch('/api/auth/2fa/setup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: setupPassword }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        qrCodeDataUrl?: string;
        secretBase32?: string;
        error?: { message?: string };
      };
      if (!res.ok || !data.qrCodeDataUrl || !data.secretBase32) {
        setFeedback({
          type: 'error',
          text: data.error?.message ?? 'Could not start two-factor setup.',
        });
        return;
      }
      setSetupPassword('');
      setSetupData({
        qrCodeDataUrl: data.qrCodeDataUrl,
        secretBase32: data.secretBase32,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleConfirmSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusyAction('verify');
    try {
      const res = await fetch('/api/auth/2fa/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: verifyCode.replace(/\s+/g, '') }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.error?.message ?? 'Verification code was rejected.',
        });
        return;
      }
      setTotpEnabled(true);
      setSetupData(null);
      setVerifyCode('');
      setFeedback({
        type: 'success',
        text: 'Two-factor authentication is now enabled on your account.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisable2fa = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    setBusyAction('disable');
    try {
      const res = await fetch('/api/auth/2fa/disable', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          currentPassword: disablePassword,
          code: disableCode.replace(/\s+/g, ''),
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.error?.message ?? 'Unable to disable two-factor authentication.',
        });
        return;
      }
      setTotpEnabled(false);
      setShowDisableForm(false);
      setDisablePassword('');
      setDisableCode('');
      setFeedback({
        type: 'success',
        text: 'Two-factor authentication has been disabled.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleCopySecret = async () => {
    if (!setupData) return;
    try {
      await navigator.clipboard.writeText(setupData.secretBase32);
      setCopiedSecret(true);
      setTimeout(() => setCopiedSecret(false), 2000);
    } catch {
      // Fallback: user can select text directly
    }
  };

  const handleRevokeSession = async (sessionId: string) => {
    setFeedback(null);
    setBusyAction(`revoke-${sessionId}`);
    try {
      const res = await fetch('/api/auth/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setFeedback({ type: 'error', text: data.error?.message ?? 'Failed to revoke session.' });
        return;
      }
      setSessions((prev) => prev.filter((item) => item.id !== sessionId));
      setFeedback({ type: 'success', text: 'Session revoked immediately.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRevokeAllOthers = async () => {
    setFeedback(null);
    setBusyAction('revoke-others');
    try {
      const res = await fetch('/api/auth/sessions', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ othersOnly: true }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        revokedCount?: number;
        error?: { message?: string };
      };
      if (!res.ok) {
        setFeedback({
          type: 'error',
          text: data.error?.message ?? 'Failed to revoke other sessions.',
        });
        return;
      }
      setSessions((prev) => prev.filter((item) => item.isCurrent));
      setFeedback({
        type: 'success',
        text: `Signed out ${data.revokedCount ?? 0} other session(s).`,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <div className="space-y-6">
      {feedback && (
        <div
          role="status"
          aria-live="polite"
          className={`rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'error'
              ? 'border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger)]'
              : 'border-[var(--success)]/30 bg-[var(--success-soft)] text-[var(--success)]'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {/* Two-Factor Authentication Card */}
      <section className="rounded-2xl border bg-[var(--bg-surface)] p-6">
        <div className="flex flex-col justify-between gap-4 border-b pb-4 sm:flex-row sm:items-center">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-[var(--text-primary)]">
                Two-Factor Authentication (TOTP)
              </h2>
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
                  totpEnabled
                    ? 'bg-[var(--success-soft)] text-[var(--success)]'
                    : 'bg-[var(--warning-soft)] text-[var(--warning)]'
                }`}
              >
                {totpEnabled ? (
                  <>
                    <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
                    Enabled
                  </>
                ) : (
                  <>
                    <ShieldAlert className="h-3.5 w-3.5" aria-hidden="true" />
                    Not enabled
                  </>
                )}
              </span>
            </div>
            <p className="text-sm text-[var(--text-muted)]">
              Require a 6-digit code from an authenticator app (Google Authenticator, 1Password,
              Aegis, or Bitwarden) whenever signing in as <span className="font-medium">{username}</span>.
            </p>
          </div>
        </div>

        <div className="pt-5">
          {isDemo ? (
            <p className="text-sm text-[var(--text-muted)]">
              Two-factor configuration is disabled for read-only DEMO accounts.
            </p>
          ) : totpEnabled ? (
            <div className="space-y-4">
              {!showDisableForm ? (
                <button
                  type="button"
                  onClick={() => setShowDisableForm(true)}
                  className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger-soft)] px-3.5 text-xs font-medium text-[var(--danger)] transition-opacity hover:opacity-90"
                >
                  <ShieldOff className="h-4 w-4" aria-hidden="true" />
                  <span>Disable Two-Factor Authentication</span>
                </button>
              ) : (
                <form onSubmit={handleDisable2fa} className="max-w-md space-y-3.5">
                  <p className="text-xs text-[var(--text-muted)]">
                    Confirm both your current password and an active 6-digit code to disable 2FA.
                  </p>
                  <div className="space-y-1">
                    <label
                      htmlFor="disable-password"
                      className="block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      Current password
                    </label>
                    <input
                      id="disable-password"
                      type="password"
                      autoComplete="current-password"
                      required
                      value={disablePassword}
                      onChange={(e) => setDisablePassword(e.target.value)}
                      placeholder="Enter current password…"
                      className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label
                      htmlFor="disable-code"
                      className="block text-xs font-medium text-[var(--text-secondary)]"
                    >
                      6-digit authenticator code
                    </label>
                    <input
                      id="disable-code"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      required
                      value={disableCode}
                      onChange={(e) => setDisableCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                      placeholder="000000…"
                      className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2 font-mono text-sm tabular-nums text-[var(--text-primary)]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="submit"
                      disabled={busyAction === 'disable'}
                      className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--danger)] px-4 text-xs font-medium text-white disabled:opacity-60"
                    >
                      {busyAction === 'disable' && (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                      )}
                      <span>Confirm Disable 2FA</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setShowDisableForm(false);
                        setDisablePassword('');
                        setDisableCode('');
                      }}
                      className="inline-flex h-9 items-center rounded-xl border px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          ) : setupData ? (
            <div className="grid gap-6 md:grid-cols-[240px_1fr]">
              <div className="flex flex-col items-center justify-center rounded-2xl border bg-white p-4">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={setupData.qrCodeDataUrl}
                  alt="Scan this QR code with your authenticator app"
                  width={208}
                  height={208}
                  className="h-52 w-52"
                />
              </div>

              <form onSubmit={handleConfirmSetup} className="max-w-md space-y-4">
                <div className="space-y-1">
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    1. Scan QR code or enter manual key
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    This QR code is generated locally on your server and never leaves your network.
                  </p>
                  <div className="mt-2 flex items-center gap-2 rounded-xl border bg-[var(--bg-canvas)] px-3 py-2">
                    <code className="flex-1 truncate text-xs text-[var(--text-primary)]">
                      {setupData.secretBase32}
                    </code>
                    <button
                      type="button"
                      onClick={handleCopySecret}
                      aria-label="Copy setup key"
                      className="inline-flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-elevated)] hover:text-[var(--text-primary)]"
                    >
                      {copiedSecret ? (
                        <Check className="h-3.5 w-3.5 text-[var(--success)]" aria-hidden="true" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="verify-totp-code"
                    className="block text-sm font-medium text-[var(--text-primary)]"
                  >
                    2. Enter 6-digit code to activate
                  </label>
                  <input
                    id="verify-totp-code"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    required
                    value={verifyCode}
                    onChange={(e) => setVerifyCode(e.target.value.replace(/[^\d]/g, '').slice(0, 6))}
                    placeholder="000000…"
                    className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2.5 font-mono text-base tracking-[0.25em] tabular-nums text-[var(--text-primary)]"
                  />
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={busyAction === 'verify'}
                    className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
                  >
                    {busyAction === 'verify' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                    )}
                    <span>Enable Two-Factor Auth</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setSetupData(null);
                      setVerifyCode('');
                    }}
                    className="inline-flex h-9 items-center rounded-xl border px-3.5 text-xs font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-elevated)]"
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          ) : (
            <form onSubmit={handleStartSetup} className="max-w-md space-y-3">
              <div className="space-y-1">
                <label
                  htmlFor="setup-password"
                  className="block text-xs font-medium text-[var(--text-secondary)]"
                >
                  Confirm current password to begin setup
                </label>
                <input
                  id="setup-password"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={setupPassword}
                  onChange={(e) => setSetupPassword(e.target.value)}
                  placeholder="Enter current password…"
                  className="w-full rounded-xl border bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)]"
                />
              </div>
              <button
                type="submit"
                disabled={busyAction === 'setup'}
                className="inline-flex h-9 items-center gap-2 rounded-xl bg-[var(--accent)] px-4 text-xs font-medium text-white hover:bg-[var(--accent-hover)] disabled:opacity-60"
              >
                {busyAction === 'setup' && (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                )}
                <span>Generate Authenticator QR Code</span>
              </button>
            </form>
          )}
        </div>
      </section>

      {/* Active Sessions Card */}
      <section className="rounded-2xl border bg-[var(--bg-surface)] p-6">
        <div className="flex flex-col justify-between gap-3 border-b pb-4 sm:flex-row sm:items-center">
          <div className="space-y-0.5">
            <h2 className="text-base font-semibold text-[var(--text-primary)]">
              Active Sessions ({sessions.length})
            </h2>
            <p className="text-sm text-[var(--text-muted)]">
              Every session is backed by a hashed opaque token in PostgreSQL and can be revoked
              instantly.
            </p>
          </div>

          {!isDemo && otherSessionsCount > 0 && (
            <button
              type="button"
              onClick={handleRevokeAllOthers}
              disabled={busyAction === 'revoke-others'}
              className="inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-xl border px-3 text-xs font-medium text-[var(--danger)] transition-colors hover:bg-[var(--danger-soft)] disabled:opacity-60 sm:self-auto"
            >
              {busyAction === 'revoke-others' ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              )}
              <span>Sign Out All Other Devices</span>
            </button>
          )}
        </div>

        <ul className="divide-y">
          {sessions.map((item) => (
            <li key={item.id} className="flex flex-col justify-between gap-3 py-4 sm:flex-row sm:items-center">
              <div className="flex min-w-0 items-start gap-3">
                <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--bg-elevated)] text-[var(--text-secondary)]">
                  <Laptop className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-medium text-[var(--text-primary)] tabular-nums">
                      {item.ipAddress || 'Unknown IP'}
                    </span>
                    {item.isCurrent && (
                      <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                        Current device
                      </span>
                    )}
                  </div>
                  <p className="truncate text-xs text-[var(--text-muted)]">
                    {item.userAgent || 'Unknown browser'}
                  </p>
                  <p className="text-[11px] text-[var(--text-muted)] tabular-nums">
                    Last active {formatDateTime(item.lastActiveAt)} · Expires{' '}
                    {formatDateTime(item.expiresAt)}
                  </p>
                </div>
              </div>

              {!item.isCurrent && !isDemo && (
                <button
                  type="button"
                  onClick={() => handleRevokeSession(item.id)}
                  disabled={busyAction === `revoke-${item.id}`}
                  className="inline-flex h-8 shrink-0 items-center gap-1.5 self-start rounded-lg border px-2.5 text-xs font-medium text-[var(--text-secondary)] transition-colors hover:border-[var(--danger)]/40 hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-60 sm:self-auto"
                >
                  {busyAction === `revoke-${item.id}` ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                  ) : (
                    <span>Revoke</span>
                  )}
                </button>
              )}
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
