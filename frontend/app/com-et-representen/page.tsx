import '@/app/styles/com-et-representen-and-1-e71ba2.css';
import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { Scale } from '@/components/icons';

import { AlignQuiz } from '@/components/AlignQuiz';
import { PageHeader } from '@/components/PageHeader';
import { GameTopicStart } from '@/components/GameTopicStart';
import { VoteGuideBar, guideNextProps } from '@/components/VoteGuide';
import { displayGroupShort } from '@/lib/groups';
import { parseQuizResult, quizResultParam } from '@/lib/quizResult';
import { pickTopicName } from '@/lib/topics';
import { inGuide } from '@/lib/voteGuide';
import { api, type AlignQuestion, type Topic } from '@/lib/api';

// Questions rotate with the data; a short ISR window keeps them fresh without
// hammering the backend (the payload is also cached server-side).
export const revalidate = 300;

export async function generateMetadata({
  searchParams,
}: {
  searchParams: Promise<{ r?: string }>;
}): Promise<Metadata> {
  const t = await getTranslations('align');
  // A shared result (?r=, components/AlignQuiz.tsx): the preview shows it.
  const result = parseQuizResult((await searchParams).r);
  const group = result
    ? (await api.groups.list().catch(() => [])).find((g) => g.slug === result.slug)
    : undefined;
  if (result && group) {
    const locale = await getLocale();
    const image = `/com-et-representen/og?r=${quizResultParam(result)}&l=${locale}`;
    return {
      title: t('meta_result_title', { pct: result.pct, name: displayGroupShort(group.name_short) }),
      description: t('meta_result_description', { n: result.compared }),
      openGraph: { images: [{ url: image, width: 1200, height: 630 }] },
      twitter: { card: 'summary_large_image', images: [image] },
    };
  }
  return { title: t('title'), description: t('meta_description') };
}

/**
 * "Com et representen?" — the participation centrepiece. The citizen answers
 * real past votes; the page mirrors back which groups voted the same way.
 * Neutral by construction: the criterion is the user's own, computed on-device.
 */
export default async function ComEtRepresentenPage({
  searchParams,
}: {
  searchParams: Promise<{ seed?: string; tema?: string; go?: string; guia?: string }>;
}) {
  const t = await getTranslations('align');
  const locale = await getLocale();
  // "Other questions" reshuffles the same eligible pool behind a seed, so a
  // reader who has answered these ten can keep going, and a shared link
  // always shows the same set. ``tema`` narrows the pool to one subject.
  const { seed, tema, go, guia } = await searchParams;
  // Opened from the vote guide: it is step 1, and the results lead on to
  // step 2 (lib/voteGuide.ts).
  const guide = inGuide(guia);
  const keep = guide ? '&guia=1' : '';
  const seedNumber = seed && /^\d+$/.test(seed) ? Number(seed) : undefined;
  const topicSlug = tema && /^[a-z0-9-]+$/.test(tema) ? tema : undefined;

  // No subject chosen yet (and not a shared set): the door, with the
  // subjects as big tiles. Any choice, "any subject" included, enters.
  const atStart = go !== '1' && !topicSlug && seedNumber === undefined;
  if (atStart) {
    const allTopics = await api.topics.list().catch(() => [] as Topic[]);
    return (
      <>
      {guide && (
        <div style={{ maxWidth: 680, marginInline: 'auto' }}>
          <VoteGuideBar step={1} />
        </div>
      )}
      <GameTopicStart
        hue="var(--hue-alinea)"
        icon={<Scale size={26} strokeWidth={2} />}
        title={t('title')}
        hook={t('start_hook')}
        meta={[t('start_meta_votes'), t('start_meta_time'), t('start_meta_private')]}
        pickLabel={t('start_pick')}
        anyTitle={t('start_any_title')}
        anySub={t('start_any_sub')}
        topics={allTopics}
        locale={locale}
        hrefFor={(slug) => (slug ? `/com-et-representen?tema=${slug}${keep}` : `/com-et-representen?go=1${keep}`)}
      />
      </>
    );
  }

  const [questions, allTopics] = await Promise.all([
    api.align.questions(10, undefined, seedNumber, topicSlug).catch(() => [] as AlignQuestion[]),
    api.topics.list().catch(() => [] as Topic[]),
  ]);
  const chosen = topicSlug ? allTopics.find((tp) => tp.slug === topicSlug) : undefined;

  return (
    <div style={{ maxWidth: 680, marginInline: 'auto' }}>
      {guide && <VoteGuideBar step={1} />}
      <PageHeader
        hue="var(--hue-alinea)"
        title={t('title')}
        subtitle={t('subtitle')}
        icon={<Scale size={20} strokeWidth={1.8} aria-hidden="true" />}
        bordered
      />
      {/* Pick the subject before answering. Ten votes drawn from the whole
          plenary can feel arbitrary; ten on housing are ten a reader has an
          opinion about. Server-rendered links, so a chosen topic is in the
          URL and can be shared. */}
      {/* Pick the subject before answering. Ten votes drawn from the whole
          plenary can feel arbitrary; ten on housing are ten a reader has an
          opinion about. Shared with the trivia round, so the two games offer
          the subject the same way. */}
      {/* The subject being played, and the way back to choose another. */}
      <div className="gstart-current">
        <span>
          {t('topic_label')}: <strong>{chosen ? pickTopicName(chosen, locale) : t('start_any_title')}</strong>
        </span>
        <Link href={(guide ? '/com-et-representen?guia=1' : '/com-et-representen') as Route}>{t('change_topic')}</Link>
      </div>

      <div style={{ paddingTop: 22 }}>
        {questions.length === 0 ? (
          <p style={{ color: 'var(--ink-3)', fontSize: 14 }}>{t('unavailable')}</p>
        ) : (
          <AlignQuiz
            questions={questions}
            locale={locale}
            guideNext={guide ? await guideNextProps(2) : undefined}
            labels={{
              // Templated strings go through t.raw: the component fills the
              // placeholders itself, and t() would parse them as ICU
              // arguments and fail. Same pattern as the Trivia page.
              progress: t.raw('progress'),
              aye: t('stance_aye'),
              no: t('stance_no'),
              abstention: t('stance_abstention'),
              skip: t('skip'),
              back: t('back'),
              results_title: t('results_title'),
              results_intro: t.raw('results_intro'),
              coincidence_unit: t('coincidence_unit'),
              votes_compared: t.raw('votes_compared'),
              neutrality_note: t('neutrality_note'),
              restart: t('restart'),
              none_answered: t('none_answered'),
              view_vote: t('view_vote'),
              question_label: t('question_label'),
              official_title: t('official_title'),
              read_more: t('read_more'),
              read_less: t('read_less'),
              results_podium: t('results_podium'),
              results_rest: t('results_rest'),
              results_of_votes: t.raw('results_of_votes'),
              results_top_caption: t.raw('results_top_caption'),
              results_topics: t('results_topics'),
              share: t('share'),
              share_copied: t('share_copied'),
              share_text: t.raw('share_text'),
              // A real ICU plural, so one answer doesn't read "1 respostes".
              // t() with values is fine; it was t() WITHOUT them that broke.
              see_results: { one: t.raw('see_results_one'), other: t.raw('see_results_other') },
              more_questions: t('more_questions'),
              results_votes: t.raw('results_votes'),
              results_same: t('results_same'),
              results_diff: t('results_diff'),
              // The 29-N names only inside the archived vote guide.
              ballot_tag: guide ? t('ballot_tag') : '',
              results_ballot_note: guide ? t('results_ballot_note') : '',
              results_next_title: t('results_next_title'),
              results_next_group: t('results_next_group'),
              results_next_compare: t('results_next_compare'),
              tie_title: t('tie_title'),
              tie_caption: t.raw('tie_caption'),
              tie_cta: t.raw('tie_cta'),
              tie_loading: t('tie_loading'),
              tie_none: t.raw('tie_none'),
              tie_error: t('tie_error'),
              tie_progress: t.raw('tie_progress'),
              results_votes_tie: t.raw('results_votes_tie'),
              resumed: t('resumed'),
            }}
          />
        )}
      </div>
    </div>
  );
}
