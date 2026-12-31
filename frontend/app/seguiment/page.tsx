import '@/app/styles/seguiment.css';
// The law cards' own styles, as on /lleis.
import '@/app/styles/lleis-and-1-1f5337.css';
import '@/app/styles/avui-and-6-0ba769.css';
import '@/app/styles/home-and-10-543c29.css';
import '@/app/styles/home-and-11-6a6aa9.css';
import '@/app/styles/home-and-9-0ab327.css';
import '@/app/styles/embed-llei-id-and-5-a88482.css';
import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { LawCard } from '@/components/LawCard';
import { NewLegislatureNotice } from '@/components/NewLegislatureNotice';
import { PageHeader } from '@/components/PageHeader';
import { ArrowUpRight, Check, ClipboardCheck, Clock, X } from '@/components/icons';
import {
  api,
  pickActiveLegislature,
  type InitiativeListItem,
  type Legislature,
  type ParliamentaryGroupSummary,
  type TrackerCard,
  type TrackerResponse,
} from '@/lib/api';
import { formatDMY } from '@/lib/dates';
import { parseProposer } from '@/lib/groups';

/**
 * `/seguiment`: what Congress approved, and what happened to it next.
 *
 * Laws: approved when Congress passed the text itself, then published in the BOE
 * (under which official title, on which day) and in force from when.
 * Decree-laws run the other way round: the Government publishes them and
 * they are in force at once; Congress then convalidates them or repeals
 * them. Facts only, from the votes and the BOE (backend
 * GET /initiatives/tracker); the page never rates any of them.
 */
export const revalidate = 1800;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('seguiment');
  return { title: t('meta_title'), description: t('meta_description') };
}

type Tab = 'lleis' | 'decrets';

export default async function SeguimentPage({
  searchParams,
}: {
  searchParams: Promise<{ leg?: string; tab?: string; f?: string }>;
}) {
  const sp = await searchParams;
  const t = await getTranslations('seguiment');
  const locale = await getLocale();

  const legislatures = await api.legislatures.list().catch(() => [] as Legislature[]);
  // The term in office once it has voted; until then the one before it.
  const active = pickActiveLegislature(legislatures) ?? legislatures[0];
  const requested = Number(sp.leg);
  const leg =
    legislatures.find((l) => l.id === requested) ?? active ?? ({ id: 1, number: 'XV' } as Legislature);
  // The current legislature and the one before it: the tracker is about
  // what is still unfolding, and the XV's laws are still being published.
  const sorted = [...legislatures].sort((a, b) => b.start_date.localeCompare(a.start_date));
  const switchable = sorted.slice(0, 2);

  const tab: Tab = sp.tab === 'decrets' ? 'decrets' : 'lleis';
  const pendingOnly = sp.f === 'pendents';
  const data: TrackerResponse | null = await api.initiatives.tracker(leg.id).catch(() => null);

  const href = (q: { leg?: number; tab?: Tab; f?: string | null }) => {
    const params = new URLSearchParams();
    const legId = q.leg ?? leg.id;
    if (legId !== active?.id) params.set('leg', String(legId));
    const nextTab = q.tab ?? tab;
    if (nextTab !== 'lleis') params.set('tab', nextTab);
    const f = q.f === undefined ? (pendingOnly ? 'pendents' : null) : q.f;
    if (f) params.set('f', f);
    const qs = params.toString();
    return (qs ? `/seguiment?${qs}` : '/seguiment') as Route;
  };

  const legName = (l: Legislature) =>
    (locale === 'es' ? l.name_es : locale === 'en' ? l.name_en : l.name_ca) || l.number;

  // A finished term: what never reached the BOE is not "pending" any more.
  const concluded = !!leg.end_date;
  const counts = data?.counts;
  const laws = (data?.laws ?? []).filter((c) => !pendingOnly || !c.boe_id);
  const decrees = (data?.decrees ?? []).filter((c) => !pendingOnly || c.verdict === null);

  // Each one as the same card as on /lleis (summary, topics, who tabled
  // it, the vote by group), with the steps after the vote across its foot.
  const shown = tab === 'lleis' ? laws : decrees;
  const [items, groups] = await Promise.all([
    initiativesById(shown.map((c) => c.id)),
    api.groups.list(leg.id).catch(() => [] as ParliamentaryGroupSummary[]),
  ]);

  return (
    <div className="track">
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
        icon={<ClipboardCheck size={20} strokeWidth={1.8} aria-hidden="true" />}
      />

      <NewLegislatureNotice legislatures={legislatures} shownId={leg.id} />

      {switchable.length > 1 && (
        <nav className="track-legs" aria-label={t('legislature_label')}>
          <span className="eyebrow">{t('legislature_label')}</span>
          {switchable.map((l) => (
            <Link
              key={l.id}
              href={href({ leg: l.id })}
              className="track-chip"
              aria-current={l.id === leg.id ? 'page' : undefined}
            >
              {legName(l)}
            </Link>
          ))}
        </nav>
      )}

      {!data ? (
        <p className="track-empty">{t('unavailable')}</p>
      ) : (
        <>
          <section className="track-counts" aria-label={t('counts_label')}>
            <Link href={href({ tab: 'lleis', f: null })} className="track-count" data-on={tab === 'lleis'}>
              <span className="track-count__n">{counts?.laws_approved ?? 0}</span>
              <span className="track-count__label">{t('count_laws')}</span>
              <span className="track-count__detail">
                {t.raw(concluded ? 'count_laws_detail_concluded' : 'count_laws_detail')
                  .replace('{published}', String(counts?.laws_published ?? 0))
                  .replace('{pending}', String(counts?.laws_awaiting_publication ?? 0))}
              </span>
            </Link>
            <Link href={href({ tab: 'decrets', f: null })} className="track-count" data-on={tab === 'decrets'}>
              <span className="track-count__n">{counts?.decrees ?? 0}</span>
              <span className="track-count__label">{t('count_decrees')}</span>
              <span className="track-count__detail">
                {t.raw('count_decrees_detail')
                  .replace('{convalidated}', String(counts?.decrees_convalidated ?? 0))
                  .replace('{repealed}', String(counts?.decrees_repealed ?? 0))
                  .replace('{pending}', String(counts?.decrees_pending ?? 0))}
              </span>
            </Link>
          </section>

          <div className="track-toolbar">
            <p className="track-how">{tab === 'lleis' ? t('how_laws') : t('how_decrees')}</p>
            <Link href={href({ f: pendingOnly ? null : 'pendents' })} className="track-chip" aria-pressed={pendingOnly}>
              {tab === 'lleis' ? t('filter_unpublished') : t('filter_unvoted')}
            </Link>
          </div>

          {tab === 'lleis' ? (
            laws.length === 0 ? (
              <EmptyState
                text={pendingOnly ? t('empty_pending') : t.raw('empty_laws').replace('{legislature}', legName(leg))}
                other={switchable.find((l) => l.id !== leg.id)}
                otherHref={(id) => href({ leg: id, f: null })}
                otherLabel={(l) => t.raw('see_other').replace('{legislature}', legName(l))}
              />
            ) : (
              <ul className="track-cards">
                {laws.map((c) => {
                  const journey = <LawSteps card={c} t={t} concluded={concluded} />;
                  const item = items.get(c.id);
                  return item ? (
                    <LawCard key={c.id} initiative={item} parsed={parseProposer(item.submitted_by, groups)} locale={locale} journey={journey} />
                  ) : (
                    <TitleRow key={c.id} card={c} locale={locale}>{journey}</TitleRow>
                  );
                })}
              </ul>
            )
          ) : decrees.length === 0 ? (
            <EmptyState
              text={pendingOnly ? t('empty_pending') : t.raw('empty_decrees').replace('{legislature}', legName(leg))}
              other={switchable.find((l) => l.id !== leg.id)}
              otherHref={(id) => href({ leg: id, f: null })}
              otherLabel={(l) => t.raw('see_other').replace('{legislature}', legName(l))}
            />
          ) : (
            <ul className="track-cards">
              {decrees.map((c) => {
                const journey = <DecreeSteps card={c} t={t} />;
                const item = items.get(c.id);
                return item ? (
                  <LawCard key={c.id} initiative={item} parsed={parseProposer(item.submitted_by, groups)} locale={locale} journey={journey} />
                ) : (
                  <TitleRow key={c.id} card={c} locale={locale}>{journey}</TitleRow>
                );
              })}
            </ul>
          )}

          {concluded && tab === 'lleis' && (
            <p className="track-note">{t.raw('concluded_note').replace('{legislature}', legName(leg))}</p>
          )}
          <p className="track-note">{t('source_note')}</p>
        </>
      )}
    </div>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<'seguiment'>>>;

/** The tracker's rows in the /initiatives list shape, 100 ids a request. */
async function initiativesById(ids: number[]): Promise<Map<number, InitiativeListItem>> {
  const chunks: number[][] = [];
  for (let i = 0; i < ids.length; i += 100) chunks.push(ids.slice(i, i + 100));
  const pages = await Promise.all(
    chunks.map((chunk) =>
      api.initiatives
        .list({ ids: chunk.join(','), page_size: 100 })
        .then((p) => p.items)
        .catch(() => [] as InitiativeListItem[]),
    ),
  );
  return new Map(pages.flat().map((i) => [i.id, i] as const));
}

/** When the full card could not be loaded: the title and the steps. */
function TitleRow({ card, locale, children }: { card: TrackerCard; locale: string; children: React.ReactNode }) {
  return (
    <li className="track-row">
      <Link href={`/initiatives/${card.id}` as Route} className="track-row__title">
        {title(card, locale)}
      </Link>
      {children}
    </li>
  );
}

function title(card: TrackerCard, locale: string): string {
  const plain = locale === 'es' || locale === 'en' ? card.plain_title_es : card.plain_title_ca;
  return plain || card.plain_title_es || card.title_original;
}

/** "Ley 8/2026" / "Ley Orgánica 1/2026" / "Real Decreto-ley 3/2026", from the BOE title. */
function officialName(boeTitle: string | null): string | null {
  const m = boeTitle?.match(/^((?:Ley Orgánica|Ley|Real Decreto-ley)\s+\d+\/\d{4})/);
  return m?.[1] ?? null;
}

const today = () => new Date().toISOString().slice(0, 10);

function Step({
  state,
  label,
  date,
  children,
}: {
  state: 'done' | 'waiting' | 'no';
  label: string;
  date?: string | null;
  children?: React.ReactNode;
}) {
  const Icon = state === 'done' ? Check : state === 'no' ? X : Clock;
  return (
    <li className="track-step" data-state={state}>
      <Icon size={14} strokeWidth={2.2} aria-hidden="true" />
      <span className="track-step__label">{label}</span>
      {date && <span className="track-step__date">{formatDMY(date)}</span>}
      {children}
    </li>
  );
}

/** A law after the vote: approved, published in the BOE, in force. */
function LawSteps({ card, t, concluded }: { card: TrackerCard; t: T; concluded: boolean }) {
  const name = officialName(card.boe_title);
  const inForce = card.boe_entry_in_force;
  return (
    <ol className="track-steps">
      <Step state="done" label={t('step_approved')} date={card.voted_at?.slice(0, 10)} />
      {card.boe_id ? (
        <Step state="done" label={name ?? t('step_published')} date={card.boe_published_on}>
          {card.boe_url && (
            <a
              href={card.boe_url}
              className="track-step__link"
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('open_boe')}
              title={t('open_boe')}
            >
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          )}
        </Step>
      ) : concluded ? (
        <Step state="no" label={t('step_not_published')} />
      ) : (
        <Step state="waiting" label={t('step_awaiting_publication')} />
      )}
      {card.boe_id &&
        (inForce ? (
          <Step
            state={inForce <= today() ? 'done' : 'waiting'}
            label={inForce <= today() ? t('step_in_force') : t('step_in_force_from')}
            date={inForce}
          />
        ) : null)}
    </ol>
  );
}

/** A decree-law: published in the BOE (in force at once), then
 *  convalidated or repealed by Congress. */
function DecreeSteps({ card, t }: { card: TrackerCard; t: T }) {
  const name = officialName(card.boe_title);
  // Decided while the chamber was dissolved (the Diputación Permanente):
  // no vote file, the BOE resolution is the record.
  const hint = card.verdict_source === 'boe' ? t('via_boe') : null;
  return (
    <ol className="track-steps">
      {card.boe_id ? (
        <Step state="done" label={name ?? t('step_published_decree')} date={card.boe_published_on}>
          {card.boe_url && (
            <a
              href={card.boe_url}
              className="track-step__link"
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('open_boe')}
              title={t('open_boe')}
            >
              <ArrowUpRight size={13} aria-hidden="true" />
            </a>
          )}
        </Step>
      ) : (
        <Step state="waiting" label={t('step_published_decree')} />
      )}
      {card.verdict === 'approved' ? (
        <Step state="done" label={t('step_convalidated')} date={card.voted_at?.slice(0, 10)}>
          {hint && <span className="track-step__hint">{hint}</span>}
        </Step>
      ) : card.verdict === 'rejected' ? (
        <Step state="no" label={t('step_repealed')} date={card.voted_at?.slice(0, 10)}>
          {hint && <span className="track-step__hint">{hint}</span>}
        </Step>
      ) : (
        <Step state="waiting" label={t('step_awaiting_vote')} />
      )}
    </ol>
  );
}

function EmptyState({
  text,
  other,
  otherHref,
  otherLabel,
}: {
  text: string;
  other?: Legislature;
  otherHref: (id: number) => Route;
  otherLabel: (l: Legislature) => string;
}) {
  return (
    <div className="track-empty">
      <p>{text}</p>
      {other && (
        <Link href={otherHref(other.id)} className="track-chip">
          {otherLabel(other)}
        </Link>
      )}
    </div>
  );
}
