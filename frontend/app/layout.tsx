import type { Metadata, Viewport } from 'next';
import { Anton, Archivo, IBM_Plex_Mono, Source_Serif_4 } from 'next/font/google';
import type { Route } from 'next';
import Link from 'next/link';
import { headers } from 'next/headers';
import { NextIntlClientProvider } from 'next-intl';
import { getLocale, getMessages, getTranslations } from 'next-intl/server';

import { BottomTabBar } from '@/components/BottomTabBar';
import { ReportErrorLink } from '@/components/ReportErrorLink';
import { InstallPrompt } from '@/components/InstallPrompt';
import { MobileAppBar } from '@/components/MobileAppBar';
import { NativePushBridge } from '@/components/NativePushBridge';
import { PushBootstrap } from '@/components/PushBootstrap';
import { TopNav } from '@/components/TopNav';
import { DISSOLVED_CLOSED_SCRIPT } from '@/components/DissolvedClose';
import { INTRO_SEEN_SCRIPT } from '@/components/IntroNote';
import { CLIENT_NAMESPACES, pickMessages } from '@/lib/clientMessages';

import { JsonLd, SITE_URL } from '@/components/JsonLd';

import './globals.css';

// The "diari de sessions" type: self-hosted by next/font at build time, so
// no request leaves for Google when a page loads. Each sets a CSS variable
// that the --font-* tokens in globals.css read.
const serif = Source_Serif_4({ subsets: ['latin'], variable: '--nf-serif', display: 'swap', weight: ['400', '600', '700'], style: ['normal', 'italic'] });
const sans = Archivo({ subsets: ['latin'], variable: '--nf-sans', display: 'swap' });
const mono = IBM_Plex_Mono({ subsets: ['latin'], variable: '--nf-mono', display: 'swap', weight: ['400', '500'] });
const poster = Anton({ subsets: ['latin'], variable: '--nf-poster', display: 'swap', weight: '400' });
const FONT_VARS = [serif.variable, sans.variable, mono.variable, poster.variable].join(' ');

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('site');
  // Each page in each language at an address of its own (middleware.ts):
  // /ca/…, /es/…, /en/…, and the unprefixed one, which follows the reader's
  // choice, as the default. A page reached through a prefix is canonical
  // there, so the search engine keeps each language.
  const hdrs = await headers();
  const path = hdrs.get('x-pathname') ?? '/';
  const search = hdrs.get('x-search') ?? '';
  const prefix = hdrs.get('x-locale-prefix');
  const at = (locale: string | null) =>
    `${locale ? `/${locale}` : ''}${path === '/' && locale ? '' : path}${search}`;
  return {
    alternates: {
      canonical: at(prefix),
      languages: { ca: at('ca'), es: at('es'), en: at('en'), 'x-default': at(null) },
    },
    // Anchors every relative URL Next emits for OG images, Twitter
    // cards and `<link rel="canonical">`. Without this, opengraph
    // image URLs become relative paths in `<head>` and many social
    // crawlers (Slack, Bluesky) fail to render the preview.
    metadataBase: new URL('https://www.holapolitica.org'),
    title: {
      default: t('name'),
      template: `%s · ${t('name')}`,
    },
    description: t('description'),
    applicationName: t('name'),
    appleWebApp: {
      capable: true,
      title: t('name'),
      statusBarStyle: 'default',
    },
    icons: {
      icon: [
        { url: '/icon.svg', type: 'image/svg+xml' },
      ],
    },
    openGraph: {
      type: 'website',
      siteName: t('name'),
      description: t('description'),
    },
  };
}

export const viewport: Viewport = {
  themeColor: '#ecebe6',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const locale = await getLocale();
  const messages = await getMessages();
  const tFooter = await getTranslations('footer');
  // Embed routes (/embed/*) ship as iframable widgets and must NOT
  // carry the site chrome — newsrooms pasting our iframe into their
  // CMS were seeing the Hola Política navbar inside the widget,
  // making the whole thing look broken. We suppress nav + footer
  // when the current path is under /embed; the `x-pathname` header
  // is set by middleware.ts on every request.
  const hdrs = await headers();
  const pathname = hdrs.get('x-pathname') ?? '/';
  const isEmbed = pathname === '/embed' || pathname.startsWith('/embed/');

  return (
    // suppressHydrationWarning silences benign attribute injection by
    // browser extensions (Scribe, Grammarly, Dark Reader). Shallow — only
    // the html/body nodes; everything inside hydrates normally.
    <html lang={locale} className={FONT_VARS} suppressHydrationWarning>
      <head>
        {/* Before the first paint: hides the first-visit note for readers
            who dismissed it, so it never shifts the page (IntroNote). */}
        <script dangerouslySetInnerHTML={{ __html: INTRO_SEEN_SCRIPT }} />
        {/* The same for the home's "Cortes dissolved" note (DissolvedClose). */}
        <script dangerouslySetInnerHTML={{ __html: DISSOLVED_CLOSED_SCRIPT }} />
      </head>
      <body suppressHydrationWarning>
        {/* Who publishes the site, and its search, for search engines. */}
        <JsonLd
          data={{
            '@context': 'https://schema.org',
            '@graph': [
              {
                '@type': 'Organization',
                '@id': `${SITE_URL}/#org`,
                name: 'Hola Política',
                url: SITE_URL,
                logo: `${SITE_URL}/apple-icon`,
                sameAs: ['https://github.com/Pardo24/holapolitica'],
              },
              {
                '@type': 'WebSite',
                '@id': `${SITE_URL}/#web`,
                name: 'Hola Política',
                url: SITE_URL,
                inLanguage: ['ca', 'es', 'en'],
                publisher: { '@id': `${SITE_URL}/#org` },
                potentialAction: {
                  '@type': 'SearchAction',
                  target: `${SITE_URL}/lleis?q={search_term_string}`,
                  'query-input': 'required name=search_term_string',
                },
              },
            ],
          }}
        />
        {/* Only the namespaces client components read: the whole locale
            file would ride along in every page's payload. */}
        <NextIntlClientProvider locale={locale} messages={pickMessages(messages, CLIENT_NAMESPACES)}>
          {isEmbed ? (
            // Bare embed shell: only the page content, no nav, no
            // footer, no mobile back bar. The iframe host owns the
            // surrounding chrome.
            <main className="embed-shell">{children}</main>
          ) : (
            <div className="page">
              {/* Web push (service worker) on the web; native push
                  (APNs/FCM) inside the Capacitor app. Both are inert
                  outside their platform: PushBootstrap self-skips when
                  there's no serviceWorker, NativePushBridge self-skips
                  when not running in the app. */}
              {/* Keyboard users skip the navigation in one key press. */}
              <a href="#main" className="skip-link">
                {tFooter('skip_to_content')}
              </a>
              <PushBootstrap />
              <NativePushBridge />
              <InstallPrompt />
              <TopNav />
              <MobileAppBar />
              <main id="main" tabIndex={-1}>{children}</main>
              {/* Persistent mobile navigation. Fixed to the bottom on
                  ≤640px; renders nothing on desktop. Placed after <main>
                  so it sits last in the source order for assistive tech,
                  but its fixed positioning lifts it out of flow. The
                  body reserves space for it via .page padding (globals). */}
              <BottomTabBar />

              <footer className="site-footer" style={{ marginTop: 48, paddingTop: 18, borderTop: '1px solid var(--ink)', fontSize: 12, color: 'var(--ink-3)', lineHeight: 1.6 }}>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, justifyContent: 'space-between', alignItems: 'baseline' }}>
                  <Link href={'/about#principi' as Route} style={{ color: 'inherit' }}>{tFooter('principle')}</Link>
                  <span>
                    <ReportErrorLink
                      label={tFooter('report_error')}
                      subject={tFooter('report_error_subject')}
                      body={tFooter.raw('report_error_body') as string}
                    />
                    <Link href={'/avui' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('avui_link')}
                    </Link>
                    {/* The 29-N election pages, kept as an archive. */}
                    <Link href={'/eleccions' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('elections_link')}
                    </Link>
                    <Link href={'/recorregut' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('lifecycle_link')}
                    </Link>
                    <Link href={'/about/data' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('legal_link')}
                    </Link>
                    <Link href={'/about/privacy' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('privacy_link')}
                    </Link>
                    <Link href={'/journalists' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('journalists_link')}
                    </Link>
                    <Link href={'/apidocs' as Route} style={{ color: 'var(--ink-2)', marginRight: 12 }}>
                      {tFooter('apidocs_link')}
                    </Link>
                    {tFooter('license_code')} · {tFooter('license_data')} · {tFooter('complementary')}
                  </span>
                </div>
              </footer>
            </div>
          )}
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
