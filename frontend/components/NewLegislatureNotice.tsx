import { getLocale, getTranslations } from 'next-intl/server';
import { Landmark } from '@/components/icons';
import { newLegislatureGap, type Legislature } from '@/lib/api';
import { formatDMY } from '@/lib/dates';

/**
 * "The XVI was constituted on 23/12/2026 and has not voted yet: this is
 * the XV meanwhile."
 *
 * A new Congress votes nothing for weeks after its constitution (the
 * investiture comes first). The record pages then show the previous term
 * by default (see `pickActiveLegislature`), and say so here: a page full of
 * last term's votes with no word about it reads as a stale site. Renders
 * nothing outside that gap, or when the reader picked another term.
 */
export async function NewLegislatureNotice({
  legislatures,
  shownId,
}: {
  legislatures: Legislature[];
  /** The term the page is showing; the notice only speaks for the default. */
  shownId?: number | null;
}) {
  const gap = newLegislatureGap(legislatures);
  if (!gap || (shownId != null && shownId !== gap.shown.id)) return null;
  const t = await getTranslations('new_legislature');
  const locale = await getLocale();
  const name = (l: Legislature) =>
    (locale === 'es' ? l.name_es : locale === 'en' ? l.name_en : l.name_ca) || l.number;
  const text = t
    .raw('notice')
    .replace('{new}', name(gap.inOffice))
    .replace('{date}', formatDMY(gap.inOffice.start_date))
    .replace('{old}', name(gap.shown));
  return (
    <p
      role="note"
      style={{
        display: 'flex',
        gap: 10,
        alignItems: 'flex-start',
        margin: '0 0 16px',
        padding: '10px 14px',
        border: '1px solid var(--rule)',
        borderLeft: '3px solid var(--rule-strong)',
        borderRadius: 2,
        background: 'var(--paper)',
        fontSize: 13.5,
        lineHeight: 1.45,
        color: 'var(--ink-2)',
      }}
    >
      <Landmark
        size={16}
        strokeWidth={1.8}
        aria-hidden="true"
        style={{ color: 'var(--ink-3)', flex: 'none', marginTop: 2 }}
      />
      <span>{text}</span>
    </p>
  );
}
