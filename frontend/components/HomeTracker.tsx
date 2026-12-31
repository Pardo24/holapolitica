import Link from 'next/link';
import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import { ArrowRight } from '@/components/icons';
import type { TrackerResponse } from '@/lib/api';

/**
 * The home's one piece of the checking tool: how many laws Congress
 * approved and how many reached the BOE, and what became of the
 * decree-laws. The same counts as the top of /seguiment, which it opens.
 */
export async function HomeTracker({
  counts,
  concluded,
}: {
  counts: TrackerResponse['counts'];
  /** A finished term: a law that never reached the BOE is not "pending". */
  concluded: boolean;
}) {
  const t = await getTranslations('seguiment');
  const tHome = await getTranslations('home');
  const lawsDetail = (t.raw(concluded ? 'count_laws_detail_concluded' : 'count_laws_detail') as string)
    .replace('{published}', String(counts.laws_published))
    .replace('{pending}', String(counts.laws_awaiting_publication));
  const decreesDetail = (t.raw('count_decrees_detail') as string)
    .replace('{convalidated}', String(counts.decrees_convalidated))
    .replace('{repealed}', String(counts.decrees_repealed))
    .replace('{pending}', String(counts.decrees_pending));

  return (
    <Link href={'/seguiment' as Route} className="home-tracker">
      <span className="eyebrow" style={{ color: 'var(--accent)' }}>
        {tHome('cta_tracker')}
      </span>
      <span className="home-tracker__row">
        <span className="home-tracker__n tabular">{counts.laws_approved}</span>
        <span className="home-tracker__text">
          <b>{t('count_laws')}</b>
          <span>{lawsDetail}</span>
        </span>
      </span>
      <span className="home-tracker__row">
        <span className="home-tracker__n tabular">{counts.decrees}</span>
        <span className="home-tracker__text">
          <b>{t('count_decrees')}</b>
          <span>{decreesDetail}</span>
        </span>
      </span>
      <span className="home-tracker__cta">
        {tHome('tracker_see')}
        <ArrowRight size={14} aria-hidden="true" />
      </span>
      <style>{`
        .home-tracker {
          display: flex;
          flex-direction: column;
          gap: 10px;
          padding: 14px 16px;
          border: 1px solid var(--rule);
          border-radius: 2px;
          background: var(--paper-2);
          color: inherit;
          text-decoration: none;
          transition: border-color 0.12s ease;
        }
        .home-tracker:hover, .home-tracker:focus-visible { border-color: var(--ink); outline: none; }
        .home-tracker__row { display: flex; align-items: baseline; gap: 12px; }
        .home-tracker__n {
          flex: none;
          min-width: 2.2ch;
          font-family: var(--font-poster);
          font-size: 36px;
          line-height: 1;
          color: var(--ink);
        }
        .home-tracker__text { display: flex; flex-direction: column; gap: 2px; font-size: 12.5px; color: var(--ink-2); line-height: 1.4; }
        .home-tracker__text b { font-size: 14px; color: var(--ink); }
        .home-tracker__cta { display: inline-flex; align-items: center; gap: 4px; font-size: 13px; font-weight: 700; color: var(--ink); }
        .home-tracker:hover .home-tracker__cta { text-decoration: underline; }
      `}</style>
    </Link>
  );
}
