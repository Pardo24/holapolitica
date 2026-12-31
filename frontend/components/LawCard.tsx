import type { Route } from 'next';
import { getTranslations } from 'next-intl/server';

import Link from 'next/link';

import { AiMark } from '@/components/LawCardParts';
import { DecreeLinkNote } from '@/components/DecreeLinkNote';
import { SameProposalNote } from '@/components/SameProposalNote';
import { LawTypeChip } from '@/components/LawTypeChip';
import { ProfileEffects, effectsFor } from '@/components/ProfileEffects';
import { GroupRows, ProposerChips, ProposerText, ScoreCard, ScorePanel, scoreTone } from '@/components/ScoreCard';
import { TopicChip } from '@/components/TopicChip';
import { LAW_TYPE_BINDING } from '@/lib/lawTypes';
import type { InitiativeListItem } from '@/lib/api';
import { pickPlainSummary, pickPlainTitle } from '@/lib/glossary';
import { summaryHeadline } from '@/lib/plainSummary';
import { displayGroupShort, type ParsedProposer } from '@/lib/groups';
import { STATUS_KEY, prefersVoteResult } from '@/lib/lawStatus';
import { pickTopicName } from '@/lib/topics';
import { changeTagIcon, isChangeTag, pdfUrl } from '@/lib/changeTags';
import { FileText } from '@/components/icons';

/**
 * One LAW, as a full-width card — the /lleis surface.
 *
 * The compact {@link LawRow} answers "what happened"; this card answers the
 * question people actually arrive with: **what does this do, whom does it
 * touch, and who voted which way** — without opening anything. That is the
 * whole point of the project, so the laws list stops being an index and
 * becomes the content.
 *
 * What it shows, in reading order:
 *  1. type + topics + the outcome (vote result, or lifecycle status).
 *  2. the plain-language summary as the headline (official title behind a
 *     toggle, as everywhere else).
 *  3. who it affects — the audiences extracted from the text itself. These
 *     are named collectives ("inquilinos", "autónomos"), never a judgement
 *     about who wins or loses; see ``app/services/affected.py``.
 *  4. the decisive vote: the tally, the proportional bar, and every group
 *     on the side it took, with how many of its deputies backed it.
 *
 * Neutrality: both sides are rendered by the same code with the same
 * prominence, ordered by delegation size, never by side. About 3 in 5
 * law-creating initiatives have no linked vote yet; those say so rather
 * than implying silence means something.
 */
export async function LawCard({
  initiative,
  parsed,
  locale,
  profileKey,
  journey,
}: {
  initiative: InitiativeListItem;
  parsed: ParsedProposer;
  locale: string;
  /** On a "what affects you" page: show what the text establishes for
   *  that situation, right under the headline. */
  profileKey?: string;
  /** What happened after the vote (/seguiment): the steps to the BOE,
   *  across the top of the card's foot. */
  journey?: React.ReactNode;
}) {
  const t = await getTranslations('lleis');
  const tStats = await getTranslations('stats');
  const tTopic = await getTranslations('topic');
  const tVotes = await getTranslations('votes');
  const tTags = await getTranslations('change_tags');
  const tLawText = await getTranslations('law_text');
  const changeTags = (initiative.change_tags ?? []).filter(isChangeTag);
  const changeEvidence =
    initiative.change_evidence?.[locale === 'ca' ? 'ca' : 'es'] ?? initiative.change_evidence?.es ?? {};
  const pdf = pdfUrl(initiative.source_url);
  // "Com t'afecta": the plainest explanation we have, so when the law has
  // it, it IS the card's explanation (the summary line and the audience
  // list step aside); when it has none, the summary stays.
  const hasEffects = effectsFor(initiative.profile_effects, locale).length > 0;

  const href = `/initiatives/${initiative.id}` as Route;
  const plainSummary = pickPlainSummary(initiative, locale);
  // A motion's summary is a list of asks. As a card headline the list reads
  // as "… que: 1. Obligui… 2. Simplifiqui…"; here it becomes the lead plus
  // the first point, and the rest is counted beside it.
  // The generated headline when the row has one; otherwise the line derived
  // from the summary, and the official title when there is no summary at all.
  const plainTitle = pickPlainTitle(initiative, locale);
  const headline =
    plainTitle ?? (plainSummary ? summaryHeadline(plainSummary) : initiative.title_original);
  const statusKey = STATUS_KEY[initiative.status];
  const statusLabel = statusKey ? tStats(statusKey) : initiative.status;
  const showVoteResult = prefersVoteResult(initiative.status, initiative.latest_vote_result);

  const vote = initiative.latest_vote ?? null;

  // The band: the first subject (a theme before an SDG) and the outcome.
  const outcomeKey = showVoteResult ? initiative.latest_vote_result : null;
  // The colour follows the verdict wherever it comes from: the latest vote,
  // or the initiative's own status when that is the verdict (a rejected
  // proposición de ley carries it in its status).
  // A decree-law the Diputación Permanente decided while the Cortes were
  // dissolved: no vote file, but the BOE records the outcome.
  const boeOutcome =
    initiative.type === 'real_decreto_ley' && vote === null ? (initiative.validation_outcome ?? null) : null;
  const toneKey =
    outcomeKey ??
    (boeOutcome === 'convalidated' ? 'approved' : boeOutcome === 'repealed' ? 'rejected' : null) ??
    (initiative.status === 'approved' || initiative.status === 'rejected' ? initiative.status : null);
  // A decree-law is law from the day it is published; the Congress only
  // validates it afterwards. "Presentada · not voted yet" read as if it
  // were not in force.
  const decreeInForce =
    initiative.type === 'real_decreto_ley' &&
    vote === null &&
    boeOutcome === null &&
    !['expired', 'withdrawn', 'rejected'].includes(initiative.status);
  const outcomeLabel = outcomeKey
    ? tVotes(`result.${outcomeKey}` as 'result.approved')
    : boeOutcome
      ? t(boeOutcome === 'convalidated' ? 'card_decree_convalidated' : 'card_decree_repealed')
      : decreeInForce
      ? t('card_decree_in_force')
      : statusLabel;
  const dateIso = vote?.voted_at ?? (boeOutcome ? initiative.validation_on : null) ?? initiative.submitted_at;
  const dateLabel = dateIso
    ? new Date(dateIso).toLocaleDateString(locale, { day: 'numeric', month: 'long', year: 'numeric' })
    : null;
  // The summary's lead, when the headline is a title of its own.
  const cardSummary = plainTitle && plainSummary ? summaryHeadline(plainSummary) : null;
  // "en" has no audience list of its own; Spanish is the source language.
  const audiences = (
    locale === 'ca'
      ? initiative.affected_audiences?.ca
      : (initiative.affected_audiences?.es ?? initiative.affected_audiences?.ca)
  )?.filter(Boolean);

  // "What it means for you" is folded under the summary in the list card;
  // on a situation's page it is what the reader came for, so it stays
  // open, in the summary's place.
  const effectsOpen = hasEffects && !!profileKey;
  const hasProposer = parsed.isGovernment || parsed.groups.length > 0 || parsed.raw !== '';
  const stageEyebrow =
    vote?.stage === 'totality'
      ? t('card_votes_eyebrow_totality')
      : vote?.stage === 'taking'
        ? t('card_votes_eyebrow_taking')
        : vote?.stage === 'convalidation'
          ? t('card_votes_eyebrow_convalidation')
          : null;

  return (
    <ScoreCard
      tone={scoreTone(toneKey)}
      data={{ 'data-result': toneKey ?? 'pending' }}
      head={
        <>
          <div className="vcard__chips">
            <LawTypeChip type={initiative.type} />
            {LAW_TYPE_BINDING[initiative.type] === false && (
              <span className="law-card-nonbinding">{t('card_non_binding')}</span>
            )}
            {(initiative.topics ?? [])
              .filter((tp) => tp.kind !== 'sdg')
              .slice(0, 2)
              .map((tp) => (
                <TopicChip key={tp.slug} name={pickTopicName(tp, locale)} color={tp.color_hex} />
              ))}
          </div>
          {/* What it does, in plain language. A machine-written line carries a
              small sparkle (with its label for screen readers and on hover). */}
          <h3 className="vcard__title">
            <Link href={href} className="serif">
              {/* A machine-written line is marked: from our summary, or, for a
                  text never published, from the official title. */}
              {plainSummary ? (
                <AiMark label={t('card_ai_summary')} />
              ) : (
                plainTitle && <AiMark label={t('card_ai_title_from_title')} />
              )}
              {headline}
            </Link>
          </h3>
          {initiative.decree_link && <DecreeLinkNote link={initiative.decree_link} />}
          {(initiative.same_title?.length ?? 0) > 0 && (
            <SameProposalNote others={initiative.same_title!} locale={locale} />
          )}
          {effectsOpen ? (
            <ProfileEffects
              effects={initiative.profile_effects}
              locale={locale}
              max={3}
              first={profileKey}
              moreHref={`/initiatives/${initiative.id}#com-t-afecta`}
            />
          ) : (
            <>
              {cardSummary && <p className="law-card-summary">{cardSummary}</p>}
              {/* "What it means for you", folded, right under what the law
                  does: the two are read together. */}
              {hasEffects && (
                <ProfileEffects
                  effects={initiative.profile_effects}
                  locale={locale}
                  max={3}
                  moreHref={`/initiatives/${initiative.id}#com-t-afecta`}
                  folded
                />
              )}
            </>
          )}
          {/* Who it touches: the collectives named in the text itself. */}
          {!hasEffects && audiences && audiences.length > 0 && (
            <div className="law-card-affects">
              <span>{t('card_affects')}</span>
              {(() => {
                const list = audiences.slice(0, 5).join(', ');
                return list.charAt(0).toLocaleUpperCase(locale) + list.slice(1);
              })()}
            </div>
          )}
          {/* What the text changes: symmetric facts read from the bill
              itself, as icon chips. The passage behind each is on the law's
              page; the tooltip gives it here. */}
          {changeTags.length > 0 && (
            <div className="vcard__tags">
              {changeTags.map((tag) => {
                const Icon = changeTagIcon(tag);
                return (
                  <span key={tag} className="change-chip" title={changeEvidence[tag] ?? undefined}>
                    <Icon size={12} strokeWidth={2} aria-hidden="true" />
                    {tTags(tag)}
                  </span>
                );
              })}
            </div>
          )}
        </>
      }
      score={
        <ScorePanel
          // The verdict, wherever it comes from: the latest vote, or the
          // initiative's own status when that is the verdict.
          label={outcomeLabel}
          // Say what was voted when it was a step, not the law: the verdict
          // can differ from this vote's result (amendments to the whole
          // text rejected = the law goes on).
          eyebrow={stageEyebrow}
          tally={vote && !vote.approved_by_assent ? vote : null}
          note={
            vote === null
              ? boeOutcome
                ? t('card_decree_via_boe')
                : initiative.status === 'expired'
                ? t('card_expired_unvoted')
                : initiative.status === 'withdrawn'
                  ? t('card_withdrawn_unvoted')
                  : decreeInForce
                    ? t('card_decree_pending')
                    : t('card_not_voted_yet')
              : vote.approved_by_assent
                ? t('card_by_assent')
                : null
          }
          date={dateLabel}
          href={href}
          openLabel={t('card_open')}
        />
      }
      groups={vote && !vote.approved_by_assent ? <GroupRows groups={vote.groups} /> : null}
      foot={
        hasProposer || pdf || journey ? (
          <>
            {journey}
            {/* Who tabled it, across the foot where it is seen at once: a
                law is read through who asks for it. */}
            {parsed.isGovernment || parsed.groups.length > 0 ? (
              <ProposerChips
                proposers={
                  parsed.isGovernment
                    ? [{ slug: null, short: tTopic('proposer_government_label'), color: '#9ca3af' }]
                    : parsed.groups.slice(0, 3).map((g) => ({
                        slug: g.slug,
                        short: displayGroupShort(g.name_short),
                        color: g.color_hex,
                      }))
                }
                more={
                  parsed.groups.length > 3
                    ? tTopic('proposer_more_groups', { count: parsed.groups.length - 3 })
                    : null
                }
              />
            ) : (
              // Free text we could not match to a group (the Senate, a
              // regional parliament, deputies): shown as written.
              hasProposer && <ProposerText text={initiative.submitted_by ?? ''} />
            )}
            {pdf && (
              <a href={pdf} target="_blank" rel="noopener noreferrer" className="card-pdf-link">
                <FileText size={12} strokeWidth={2} aria-hidden="true" />
                {tLawText('pdf_short')}
              </a>
            )}
          </>
        ) : null
      }
    />
  );
}
