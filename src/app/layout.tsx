import type { Metadata, Viewport } from 'next';
import { getThemeFromCookies } from '@/lib/auth/cookies';
import './globals.css';

export const metadata: Metadata = {
  title: {
    default: 'Private Media Cloud',
    template: '%s · Private Media Cloud',
  },
  description: 'Self-hosted private photo and video vault.',
  applicationName: 'Private Media Cloud',
  appleWebApp: {
    capable: true,
    title: 'Private Cloud',
    statusBarStyle: 'default',
  },
  robots: {
    index: false,
    follow: false,
    nocache: true,
  },
};

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafafb' },
    { media: '(prefers-color-scheme: dark)', color: '#09090b' },
  ],
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const theme = await getThemeFromCookies();

  return (
    <html lang="en" data-theme={theme} suppressHydrationWarning>
      <body className="min-h-dvh antialiased selection:bg-[var(--accent-soft)] selection:text-[var(--accent)]">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-[var(--bg-surface)] focus:px-3 focus:py-2 focus:text-sm focus:font-medium focus:shadow-md"
        >
          Skip to main content
        </a>
        {children}
      </body>
    </html>
  );
}
