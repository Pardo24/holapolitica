import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { ArrowUpRight, Newspaper } from '@/components/icons';
import { getLocale, getTranslations } from 'next-intl/server';

import { PageHeader } from '@/components/PageHeader';
import { ResizingIframe } from '@/components/ResizingIframe';
import { EmbedPicker, type EmbedPickerOption } from '@/components/EmbedPicker';
import { api, type ConstituencyRow } from '@/lib/api';
import { displayGroupShort } from '@/lib/groups';

export const revalidate = 600;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('journalists');
  return {
    title: t('meta_title'),
    description: t('meta_description'),
  };
}

/**
 * Friendly landing for newsrooms — counterpart to the technical
 * :file:`apidocs/page.tsx`. The audience here is an editor or reporter
 * who needs to drop civic context into a piece, not a developer wiring
 * an integration. The page surfaces the SAME data routes as /apidocs
 * but leads with live embed previews and concrete story angles, not
 * endpoint tables.
 *
 * Neutrality (CLAUDE.md): every example is descriptive ("approval rate
 * by topic", "average attendance"), no editorial framing. We don't
 * suggest "expose the worst performer" — only the data slices a
 * journalist can build a piece on themselves.
 */
export default async function JournalistsPage() {
  const t = await getTranslations('journalists');
  const locale = await getLocale();
  // Live preview ids — pick the most recent vote so the demo always
  // shows fresh content. Group + topic + initiative slugs/ids are
  // stable references we know exist in the XV legislature; hard-coded
  // so the demo doesn't shift between page loads.
  //
  // Initiative 6 = "Proyecto de Ley Orgánica del derecho de defensa"
  // — a real published law with BOE id + entry-into-force date + a
  // final vote. The canonical "complete dossier" example.
  const latest = await api.votes
    .list({ page: 1, page_size: 1 })
    .catch(() => null);
  const sampleVoteId = latest?.items[0]?.id ?? 1;
  // The law-card example is the most recently voted law, so the demo
  // shows something current (and a final vote, not an amendment round).
  // Not scoped to a legislature: a new term starts with no laws voted, and
  // the latest one from the previous term is still the freshest example.
  const latestLaw = await api.initiatives
    .list({ creates_law: true, result: 'approved,rejected', sort: 'voted', page_size: 1 })
    .catch(() => null);
  const sampleInitiativeId = latestLaw?.items[0]?.id ?? 6;

  // Options for the interactive pickers (group snapshot + topic→parties).
  // Both degrade gracefully: an empty list just renders the picker with a
  // single fallback option, so the preview never breaks the page.
  const groups = await api.groups.list().catch(() => []);
  const groupOptions: EmbedPickerOption[] = groups.map((g) => ({
    value: g.slug,
    label: displayGroupShort(g.name_short),
  }));
  const defaultGroup = groupOptions.some((o) => o.value === 'gp-socialista')
    ? 'gp-socialista'
    : (groupOptions[0]?.value ?? 'gp-socialista');

  const topics = await api.topics.list({ kind: 'theme' }).catch(() => []);
  const topicOptions: EmbedPickerOption[] = topics.map((tp) => ({
    value: tp.slug,
    label: locale === 'es' ? tp.name_es : locale === 'en' ? tp.name_en : tp.name_ca,
  }));
  const defaultTopic = topicOptions.some((o) => o.value === 'habitatge')
    ? 'habitatge'
    : (topicOptions[0]?.value ?? 'habitatge');

  // Provinces for the "who represents" widget. The value is URL-encoded
  // because names like "Balears (Illes)" and "Valencia/València" go into
  // the path as they are.
  const provinces = await api.persons.constituencies().catch(() => [] as ConstituencyRow[]);
  const provinceOptions: EmbedPickerOption[] = provinces.map((c) => ({
    value: encodeURIComponent(c.name),
    label: c.name,
  }));
  const defaultProvince = encodeURIComponent(
    provinces.some((c) => c.name === 'Barcelona') ? 'Barcelona' : (provinces[0]?.name ?? 'Madrid'),
  );

  // Canonical host: the apex redirects (307) to www, so a snippet built on
  // it would make every embedded iframe pay a redirect on the host's page.
  const embedOrigin = 'https://www.holapolitica.org';

  return (
    <article style={{ maxWidth: 880, paddingTop: 24, paddingBottom: 64 }}>
      <style>{`
        .journalists-more { margin: 8px 0 24px; border-top: 1px solid var(--rule); padding-top: 12px; }
        .journalists-more > summary {
          cursor: pointer;
          font-size: 15px;
          font-weight: 700;
          color: var(--ink);
          min-height: 40px;
          display: flex;
          align-items: center;
        }
      `}</style>
      <PageHeader
        title={t('h1')}
        subtitle={t('subtitle')}
        icon={<Newspaper size={20} strokeWidth={1.8} aria-hidden="true" />}
        style={{ paddingTop: 0 }}
      />

      <Section title={t('widgets_section_title')}>
        <p>
          {t.rich('widgets_intro', {
            // The message wraps just the word "iframe"; we add the angle
            // brackets here so next-intl doesn't try to parse <iframe> as a
            // rich-text tag. &lt;/&gt; are decoded by JSX at build time, so
            // the rendered text is the literal "<iframe>".
            code: (chunks) => <code style={inlineCode}>&lt;{chunks}&gt;</code>,
          })}
        </p>

        {/* The three widgets built from the site's current design: the law
            card readers know from /lleis, the plenary day as figures, and
            the deputies of a province (the campaign one). */}
        <EmbedExample
          title={t('widget_law_title')}
          description={t('widget_law_desc')}
          src={`/embed/llei/${sampleInitiativeId}`}
          height={620}
          snippet={`<iframe\n  src="${embedOrigin}/embed/llei/${sampleInitiativeId}"\n  width="100%" height="620" frameborder="0"\n  loading="lazy"\n  title="${t('iframe_title_law')}"\n></iframe>`}
        />

        <EmbedExample
          title={t('widget_session_title')}
          description={t('widget_session_desc')}
          src="/embed/ple/darrer"
          height={560}
          snippet={`<iframe\n  src="${embedOrigin}/embed/ple/darrer"\n  width="100%" height="560" frameborder="0"\n  loading="lazy"\n  title="${t('iframe_title_session')}"\n></iframe>\n<!-- ${t('session_params_comment')} -->`}
        />

        <EmbedPicker
          title={t('widget_deputies_title')}
          description={t('widget_deputies_desc')}
          pickerLabel={t('picker_province_label')}
          options={provinceOptions}
          defaultValue={defaultProvince}
          srcPrefix="/embed/diputats/"
          srcSuffix=""
          height={760}
          iframeTitle={t('iframe_title_deputies')}
          origin={embedOrigin}
          snippetSummary={t('snippet_summary')}
        />

        <details className="journalists-more">
          <summary>{t('more_widgets_title')}</summary>
          <p style={{ fontSize: 13, color: 'var(--ink-3)', margin: '8px 0 0' }}>{t('more_widgets_desc')}</p>

          <EmbedExample
            title={t('widget_explorer_title')}
            description={t('widget_explorer_desc')}
            src="/embed/explorer?topic=habitatge&result=approved&limit=6"
            height={640}
            snippet={`<iframe\n  src="${embedOrigin}/embed/explorer?topic=habitatge&result=approved&limit=6"\n  width="100%" height="640" frameborder="0"\n  loading="lazy"\n  title="${t('iframe_title_explorer')}"\n></iframe>\n<!-- ${t('explorer_params_comment')} -->`}
          />

          <EmbedExample
            title={t('widget_vote_title')}
            description={t('widget_vote_desc')}
            src={`/embed/votes/${sampleVoteId}`}
            height={520}
            snippet={`<iframe\n  src="${embedOrigin}/embed/votes/${sampleVoteId}"\n  width="100%" height="520" frameborder="0"\n  loading="lazy"\n  title="${t('iframe_title_vote')}"\n></iframe>`}
          />

          <EmbedPicker
            title={t('widget_group_title')}
            description={t('widget_group_desc')}
            pickerLabel={t('picker_group_label')}
            options={groupOptions}
            defaultValue={defaultGroup}
            srcPrefix="/embed/groups/"
            srcSuffix=""
            height={320}
            iframeTitle={t('iframe_title_group')}
            origin={embedOrigin}
            snippetSummary={t('snippet_summary')}
          />

          <EmbedPicker
            title={t('widget_topic_parties_title')}
            description={t('widget_topic_parties_desc')}
            pickerLabel={t('picker_topic_label')}
            options={topicOptions}
            defaultValue={defaultTopic}
            srcPrefix="/embed/topics/"
            srcSuffix="/parties"
            height={420}
            iframeTitle={t('iframe_title_topic_parties')}
            origin={embedOrigin}
            snippetSummary={t('snippet_summary')}
          />
        </details>

        <p style={{ fontSize: 13, color: 'var(--ink-3)' }}>
          {t.rich('ids_explainer', {
            votes: (chunks) => (
              <Link href={'/votes' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
            groups: (chunks) => (
              <Link href={'/el-teu-diputat?tab=grups' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
            topics: (chunks) => (
              <Link href={'/topics' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
            persons: (chunks) => (
              <Link href={'/el-teu-diputat?tab=tots' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
            apidocs: (chunks) => (
              <Link href={'/apidocs' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
          })}
        </p>
      </Section>

      <Section title={t('og_section_title')}>
        <p>{t('og_intro_1')}</p>
        <p>{t('og_intro_2')}</p>
        <pre style={preStyle}>
{`https://www.holapolitica.org/opengraph-image
https://www.holapolitica.org/votes/${sampleVoteId}/opengraph-image
https://www.holapolitica.org/groups/gp-socialista/opengraph-image
https://www.holapolitica.org/topics/habitatge/opengraph-image
https://www.holapolitica.org/persons/<id>/opengraph-image
https://www.holapolitica.org/initiatives/<id>/opengraph-image
https://www.holapolitica.org/stats/opengraph-image`}
        </pre>
      </Section>

      <Section title={t('data_ideas_section_title')}>
        <p>{t('data_ideas_intro')}</p>
        <ul style={listStyle}>
          <li>
            {t.rich('data_idea_cohesion', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
          <li>
            {t.rich('data_idea_topic_approval', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
          <li>
            {t.rich('data_idea_coincidence', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
          <li>
            {t.rich('data_idea_demographics', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
          <li>
            {t.rich('data_idea_attendance', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
        </ul>
      </Section>

      <Section title={t('api_section_title')}>
        <p>
          {t.rich('api_intro', {
            apidocs: (chunks) => (
              <Link href={'/apidocs' as Route} style={{ color: 'var(--accent)' }}>
                {chunks}
              </Link>
            ),
          })}
        </p>
        <p>
          {t.rich('api_high_volume', {
            strong: (chunks) => <strong>{chunks}</strong>,
          })}
        </p>
      </Section>

      <Section title={t('license_section_title')}>
        <ul style={listStyle}>
          <li>
            {t.rich('license_data', {
              strong: (chunks) => <strong>{chunks}</strong>,
              em: (chunks) => <em>{chunks}</em>,
            })}
          </li>
          <li>
            {t.rich('license_code', {
              strong: (chunks) => <strong>{chunks}</strong>,
              link: (chunks) => (
                <ExternalLink href="https://github.com/Pardo24/holapolitica">
                  {chunks}
                </ExternalLink>
              ),
            })}
          </li>
          <li>
            {t.rich('license_widgets', {
              strong: (chunks) => <strong>{chunks}</strong>,
            })}
          </li>
        </ul>
      </Section>

      <div
        style={{
          marginTop: 40,
          padding: 18,
          background: 'var(--paper-2)',
          border: '1px solid var(--rule-strong)',
          borderRadius: 2,
        }}
      >
        <div className="eyebrow" style={{ marginBottom: 6 }}>
          {t('contact_eyebrow')}
        </div>
        <p style={{ margin: '0 0 12px', color: 'var(--ink-2)', fontSize: 14 }}>
          {t('contact_body')}
        </p>
        <a
          href="mailto:daniel@holapolitica.org"
          className="btn-ink"
          style={{ display: 'inline-block' }}
        >
          daniel@holapolitica.org
        </a>
      </div>
    </article>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section style={{ paddingTop: 28, paddingBottom: 8 }}>
      <h2
        style={{
          fontSize: 19,
          fontWeight: 700,
          margin: '0 0 12px',
          color: 'var(--ink)',
        }}
      >
        {title}
      </h2>
      <div style={{ fontSize: 14, color: 'var(--ink-2)', lineHeight: 1.65 }}>
        {children}
      </div>
    </section>
  );
}

async function EmbedExample({
  title,
  description,
  src,
  height,
  snippet,
}: {
  title: string;
  description: string;
  src: string;
  height: number;
  snippet: string;
}) {
  const t = await getTranslations('journalists');
  const snippetSummary = t('snippet_summary');
  return (
    // No wrapping card: the widget supplies its own .embed-card chrome,
    // so an outer bordered box would double-frame it ("pocket"). Title +
    // description sit as plain page text; the preview iframe is
    // borderless and auto-sizes to content so nothing is clipped or left
    // hanging below.
    <div style={{ margin: '20px 0 30px' }}>
      <div
        style={{
          fontWeight: 600,
          fontSize: 14,
          color: 'var(--ink)',
          marginBottom: 2,
        }}
      >
        {title}
      </div>
      <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--ink-3)' }}>
        {description}
      </p>
      <ResizingIframe src={src} title={title} fallbackHeight={height} />
      <details style={{ marginTop: 12 }}>
        <summary
          style={{
            cursor: 'pointer',
            fontSize: 12,
            color: 'var(--ink-3)',
            padding: '4px 0',
          }}
        >
          {snippetSummary}
        </summary>
        <pre style={preStyle}>{snippet}</pre>
      </details>
    </div>
  );
}

function ExternalLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        color: 'var(--accent)',
        textDecoration: 'underline',
        textDecorationColor: 'var(--accent-soft)',
        textUnderlineOffset: 3,
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
      }}
    >
      {children}
      <ArrowUpRight size={12} aria-hidden />
    </a>
  );
}

const listStyle: React.CSSProperties = {
  margin: '8px 0 16px',
  paddingLeft: 22,
  lineHeight: 1.7,
};

const inlineCode: React.CSSProperties = {
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  // Disable ligatures: code must show literal characters. Cascadia Code
  // (the Windows ui-monospace) and JetBrains Mono fuse </ and /> into
  // glyphs that read as "weird symbols" in an <iframe> snippet.
  fontVariantLigatures: 'none',
  fontFeatureSettings: '"liga" 0, "calt" 0',
  fontSize: '0.92em',
  background: 'var(--paper-2)',
  padding: '1px 5px',
  borderRadius: 4,
  border: '1px solid var(--rule)',
};

const preStyle: React.CSSProperties = {
  background: 'var(--paper-3)',
  border: '1px solid var(--rule-strong)',
  borderRadius: 2,
  padding: 12,
  fontSize: 12,
  overflowX: 'auto',
  lineHeight: 1.5,
  fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  // See inlineCode — never ligate code snippets.
  fontVariantLigatures: 'none',
  fontFeatureSettings: '"liga" 0, "calt" 0',
  margin: '8px 0 0',
};
