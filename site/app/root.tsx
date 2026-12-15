import './global.css';
import { Analytics } from '@vercel/analytics/react';
import { DocsErrorBoundary } from 'darjeeling/components';
import { DocsDocument } from 'darjeeling/document';
import type { Route } from 'darjeeling/route';
import type { ReactNode } from 'react';
import plexLatin from '../assets/fonts/ibm-plex-sans-latin.woff2?url';
import geistMonoLatin from '../assets/fonts/geist-mono-latin.woff2?url';
import newsreaderLatin from '../assets/fonts/newsreader-latin.woff2?url';
import newsreaderItalicLatin from '../assets/fonts/newsreader-italic-latin.woff2?url';
import fontsCss from './fonts.css?url';

// The faces (app/fonts.css), linked as a stylesheet of their own, with their Latin files preloaded so
// they make the first paint on any ordinary connection; the icons (app/routes/icon.tsx); the manifest.
export const links: Route.LinksFunction = () => [
  { rel: 'stylesheet', href: fontsCss },
  ...[plexLatin, geistMonoLatin, newsreaderLatin, newsreaderItalicLatin].map((href) => ({ rel: 'preload', href, as: 'font', type: 'font/woff2', crossOrigin: 'anonymous' as const })),
  { rel: 'icon', href: '/favicon.ico', sizes: '48x48', type: 'image/x-icon' },
  { rel: 'apple-touch-icon', href: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
  { rel: 'manifest', href: '/manifest.webmanifest' },
];

// Darjeeling's document around every page, with its theme: dark unless the reader picks light with
// the switch, since the browser's own preference isn't followed. Inside it, every page, and Vercel Web
// Analytics' page views: cookieless, and loaded from the site's own `/_vercel/insights`.
export default function Root({ children }: { children: ReactNode }) {
  return (
    <DocsDocument theme={{ defaultTheme: 'dark', enableSystem: false }}>
      {children}
      <Analytics />
    </DocsDocument>
  );
}

// What a failed navigation shows: the missing-address page for a 404, and the status for anything
// else, with the error itself under `vite dev`.
export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  return <DocsErrorBoundary error={error} />;
}
