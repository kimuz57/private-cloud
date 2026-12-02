'use client';

import { useState, useTransition } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';
import type { ThemePreference } from '@/lib/auth/cookies';

interface ThemeToggleProps {
  initialTheme: ThemePreference;
}

const OPTIONS: Array<{ value: ThemePreference; label: string; Icon: typeof Sun }> = [
  { value: 'light', label: 'Light theme', Icon: Sun },
  { value: 'dark', label: 'Dark theme', Icon: Moon },
  { value: 'system', label: 'System theme', Icon: Monitor },
];

export function ThemeToggle({ initialTheme }: ThemeToggleProps) {
  const [theme, setTheme] = useState<ThemePreference>(initialTheme);
  const [isPending, startTransition] = useTransition();

  const applyTheme = (next: ThemePreference) => {
    setTheme(next);
    document.documentElement.dataset.theme = next;

    startTransition(async () => {
      try {
        await fetch('/api/preferences/theme', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: next }),
        });
      } catch {
        // Theme cookie persistence will retry on next selection
      }
    });
  };

  return (
    <div
      role="radiogroup"
      aria-label="Appearance theme"
      className="inline-flex items-center rounded-lg border bg-[var(--bg-elevated)] p-0.5"
    >
      {OPTIONS.map(({ value, label, Icon }) => {
        const active = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={label}
            title={label}
            disabled={isPending}
            onClick={() => applyTheme(value)}
            className={`inline-flex h-7 w-7 items-center justify-center rounded-md transition-colors ${
              active
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs'
                : 'text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            }`}
          >
            <Icon className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        );
      })}
    </div>
  );
}
