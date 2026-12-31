/**
 * Typed wrapper around the Hola Política backend API.
 *
 * The single source of truth for backend types lives in the Python codebase.
 * Here we re-declare the response shapes we consume, kept in sync manually.
 * (When the project grows we can switch to OpenAPI codegen.)
 */

// Server-side renders on the same box as the backend skip the public
// round trip (DNS, TLS, Caddy) and talk to it directly.
const BASE_URL =
  (typeof window === 'undefined' ? process.env.BACKEND_INTERNAL_URL : undefined) ??
  process.env.NEXT_PUBLIC_API_URL ??
  'http://localhost:8000';

/**
 * Revalidation window (seconds) applied to read-heavy aggregate endpoints —
 * stats, metrics, group summaries, topic taxonomy. Five minutes is the
 * sweet spot: the backend's own Redis caches refresh on the same cadence,
 * and votes ingest only every 4 hours, so anything tighter would be wasted
 * cache churn. Pages can still override at the call site if they want
 * fresh data (e.g. an admin tool or a write-after-read flow).
 */
const AGG_REVALIDATE = 300;

/**
 * Revalidation window (seconds) for the record itself: vote and law lists
 * and their detail pages. They used to be fetched with no cache at all, so
 * every tap on a tab waited on the backend from scratch (300-400 ms per
 * list call, before any rendering). Votes ingest every 4 hours and readers
 * never write to these, so two minutes of staleness costs nothing and
 * turns most renders into cache hits.
 */
const LIST_REVALIDATE = 120;

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly body?: unknown
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

type RequestOptions = RequestInit & {
  /**
   * Number of seconds Next.js will serve a cached response before
   * refetching. Skipped (no caching, equivalent to `cache: 'no-store'`)
   * when undefined or 0. Use for read-heavy aggregates served by the
   * backend's Redis layer — those endpoints already include their own
   * staleness window, so re-asking the backend on every render is pure
   * waste.
   */
  revalidate?: number;
};

async function request<T>(path: string, init?: RequestOptions): Promise<T> {
  const url = `${BASE_URL}${path}`;
  const { revalidate, ...rest } = init ?? {};
  // Build the fetch init, branching on whether we have an Next.js
  // revalidate hint. When present we let Next.js own the freshness
  // policy (and the `cache` flag must NOT be set — they're mutually
  // exclusive in Next 15). When absent we default to `no-store` so
  // post-mutation reads see the latest write.
  // `next` is a Next.js-specific extension to RequestInit; declared here
  // as a structural option so callers don't have to import the runtime
  // type. Forwarded verbatim to fetch when present.
  const fetchInit: RequestInit & { next?: { revalidate?: number | false } } = {
    ...rest,
    headers: {
      'Content-Type': 'application/json',
      // The site's own server-side rendering identifies itself, so the API
      // never rate-limits the site (backend app/core/api_access.py). Server
      // only: HP_API_KEY has no NEXT_PUBLIC_ prefix, so it never reaches a
      // browser bundle.
      ...(typeof window === 'undefined' && process.env.HP_API_KEY
        ? { 'X-HP-Key': process.env.HP_API_KEY }
        : {}),
      ...rest.headers,
    },
  };
  if (revalidate && revalidate > 0) {
    fetchInit.next = { revalidate };
  } else if (!fetchInit.cache) {
    fetchInit.cache = 'no-store';
  }
  const response = await fetch(url, fetchInit);

  if (!response.ok) {
    let body: unknown = undefined;
    try {
      body = await response.json();
    } catch {
      /* ignore */
    }
    throw new ApiError(
      `Request to ${path} failed with ${response.status}`,
      response.status,
      body
    );
  }

  return (await response.json()) as T;
}

// ---------------------------------------------------------------------------
// Response types — mirror app/schemas in the backend
// ---------------------------------------------------------------------------

export type ChamberLevel = 'national' | 'regional' | 'municipal';

export interface Chamber {
  id: number;
  slug: string;
  name_ca: string;
  name_es: string;
  name_en: string;
  country: string;
  region: string | null;
  level: ChamberLevel;
  website: string | null;
}

/** One law or decree-law on the /seguiment tracker (GET /initiatives/tracker). */
export interface TrackerCard {
  id: number;
  type: string;
  official_id: string;
  title_original: string;
  plain_title_ca: string | null;
  plain_title_es: string | null;
  /** The decisive vote: when, and what it meant (approved / rejected / null = not voted). */
  voted_at: string | null;
  verdict: 'approved' | 'rejected' | 'tie' | null;
  /** Where the verdict comes from: a plenary vote we hold, or the BOE
   *  resolution (decisions of the Diputación Permanente). */
  verdict_source?: 'vote' | 'boe' | null;
  ayes: number | null;
  noes: number | null;
  abstentions: number | null;
  approved_by_assent: boolean | null;
  boe_id: string | null;
  boe_url: string | null;
  boe_title: string | null;
  boe_published_on: string | null;
  boe_entry_in_force: string | null;
}

export interface TrackerResponse {
  legislature_id: number;
  counts: {
    laws_approved: number;
    laws_published: number;
    laws_awaiting_publication: number;
    decrees: number;
    decrees_convalidated: number;
    decrees_repealed: number;
    decrees_pending: number;
  };
  laws: TrackerCard[];
  decrees: TrackerCard[];
}

export interface Legislature {
  id: number;
  chamber_id: number;
  number: string;
  name_ca: string;
  name_es: string;
  name_en: string;
  start_date: string;
  end_date: string | null;
  status: 'active' | 'dissolved' | 'concluded';
  /** Plenary votes recorded so far (0 for a term just constituted). */
  vote_count?: number;
}

export type TopicKind = 'theme' | 'sdg';

export interface Topic {
  id: number;
  slug: string;
  name_ca: string;
  name_es: string;
  name_en: string;
  color_hex: string | null;
  icon: string | null;
  /** Which classification knowledge base this topic belongs to. */
  kind: TopicKind;
  description_ca: string | null;
  description_es: string | null;
  description_en: string | null;
}

/**
 * One press mention of a topic, surfaced by the Topic Hub. Sourced from
 * Google News' public RSS aggregator via the backend's
 * /topics/{slug}/news endpoint. Strictly pass-through — Hola Política
 * never curates which outlets appear.
 */
export interface TopicNewsItem {
  title: string;
  url: string;
  source: string;
  /** ISO-8601 string, or null when the source omitted the field. */
  published_at: string | null;
}

export interface ConstituencySummary {
  constituency: string;
  seats: number;
  lists: number;
}

export interface CandidaciesStatus {
  election_day: string;
  /** 'proclaimed' once the boards have proclaimed them, 'presented' before; null before either. */
  stage: 'proclaimed' | 'presented' | null;
  boe_id: string | null;
  published_on: string | null;
  constituencies: ConstituencySummary[];
}

export interface Candidate {
  name: string;
  /** Their page, if they sat in the outgoing Congress. */
  person_id: number | null;
}

export interface CandidacyList {
  ballot_order: number;
  name: string;
  acronym: string | null;
  /** A slug of lib/electionParties.ts when the list's name says it. */
  party: string | null;
  candidates: Candidate[];
  substitutes: Candidate[];
}

export interface ConstituencyCandidacies {
  constituency: string;
  seats: number;
  stage: 'proclaimed' | 'presented' | null;
  boe_id: string | null;
  published_on: string | null;
  lists: CandidacyList[];
}

/** One list in a results snapshot (backend app/services/election_results.py). */
export interface ResultList {
  /** The list as it adds up nationally (PSC → PSOE). */
  key: string;
  acronym: string;
  name: string;
  /** Slug from lib/electionParties.ts, or null for other lists. */
  party: string | null;
  votes: number;
  /** Of valid votes (lists plus blank). */
  pct: number;
  seats: number;
  /** National rows only: the previous election's official result. */
  prev_seats?: number | null;
  prev_pct?: number | null;
  /** Constituency rows with seats: the first N on the BOE list. */
  elected?: { name: string; person_id: number | null }[];
}

export interface ResultConstituency {
  name: string;
  ine: string;
  seats: number;
  counted_pct: number;
  turnout_pct: number;
  blank: number;
  null: number;
  lists: ResultList[];
}

export interface ResultSnapshot {
  election: string;
  official: boolean;
  taken_at: string;
  counted_pct: number;
  turnout_pct: number;
  voters: number;
  blank: number;
  blank_pct: number;
  null: number;
  seats_total: number;
  parties: ResultList[];
  constituencies: ResultConstituency[];
}

export interface ElectionResults {
  election: string;
  steps: { step: number; counted_pct: number; official: boolean; taken_at: string }[];
  step: number | null;
  /** Null until the first count arrives. */
  snapshot: ResultSnapshot | null;
}

/** An outgoing deputy's place on a 29-N list (backend: /candidacies/person). */
export interface PersonCandidacy {
  constituency: string;
  list_name: string;
  acronym: string | null;
  /** Slug from lib/electionParties.ts, when the list is one of those. */
  party: string | null;
  /** 1-based, among the candidates or among the substitutes. */
  position: number;
  substitute: boolean;
}

export interface PersonCandidacies {
  stage: 'proclaimed' | 'presented' | null;
  boe_id: string | null;
  published_on: string | null;
  /** Empty when no list names them, or names them in a way we can't match. */
  candidacies: PersonCandidacy[];
}

/** An article on the 29-N election, with the parties its headline names. */
export interface ElectionNewsItem extends TopicNewsItem {
  /** Slugs from lib/electionParties.ts, in that order. */
  parties: string[];
}

export interface Person {
  id: number;
  full_name: string;
  given_names: string | null;
  family_names: string | null;
  gender: string | null;
  birth_year: number | null;
  photo_url: string | null;
  biography_url: string | null;
  current_group_slug: string | null;
  current_group_short: string | null;
  current_group_color: string | null;
  current_constituency: string | null;
  role_title: string | null;
  role_kind: 'govern' | 'mesa' | null;
  /**
   * Free-text biographical paragraph scraped from the Congreso ficha page.
   * Multi-line; paragraph breaks are encoded as `\n\n`. NULL when the
   * scrape has never run for this deputy.
   */
  bio_text: string | null;
  /**
   * Committee assignments and parliamentary roles as published on the
   * ficha page, verbatim. NULL before the scrape has run; empty array
   * when the deputy has no committee membership listed.
   */
  commissions: string[] | null;
  // Wikidata enrichment — populated by the nightly worker. NULL when
  // the matcher couldn't pair the person with a single confident
  // Wikidata candidate. The three Wikipedia URLs are pre-resolved
  // for each UI locale.
  wikidata_qid?: string | null;
  wikipedia_url_ca?: string | null;
  wikipedia_url_es?: string | null;
  wikipedia_url_en?: string | null;
  wikipedia_summary_ca?: string | null;
  wikipedia_summary_es?: string | null;
  wikipedia_summary_en?: string | null;
  education?: string | null;
  profession?: string | null;
}

export type VoteResult = 'approved' | 'rejected' | 'tie';

/** Parliamentary procedural types we track. Mirrors the backend
 *  ``InitiativeType`` enum. */
export type InitiativeType =
  | 'proyecto_ley'
  | 'proposicion_ley'
  | 'proposicion_no_ley'
  | 'real_decreto_ley'
  | 'mocion'
  | 'interpelacion'
  | 'other';

/** Lifecycle states an Initiative goes through. Mirrors the backend
 *  ``InitiativeStatus`` enum. */
export type InitiativeStatus =
  | 'submitted'
  | 'in_debate'
  | 'approved'
  | 'rejected'
  | 'withdrawn'
  | 'expired';

/** A group's verbatim passage from the plenary debate on a voted item. */
export interface DebateQuote {
  group_slug: string;
  group_short: string;
  group_color: string | null;
  speaker_name: string;
  quote: string;
  debate_date: string;
  dscd_ref: string;
  page: number;
  source_url: string;
}

export interface Vote {
  id: number;
  session_id: number;
  initiative_id: number | null;
  /** Procedural type of the linked initiative, when one exists. Lets
   *  list rows show a type chip (bill vs non-binding motion). */
  initiative_type?: InitiativeType | null;
  sequence_in_session: number | null;
  title: string;
  description: string | null;
  /** Which part of the law this vote decided (see lib/voteStage.ts). */
  stage?: VoteStageKey | null;
  subgroup_title?: string | null;
  subgroup_text?: string | null;
  stage_groups?: StageGroup[];
  /** "Com t'afecta", from the linked law (not on amendment votes). */
  profile_effects?: Record<string, { ca?: string; es?: string }> | null;
  voted_at: string;
  result: VoteResult;
  ayes: number;
  noes: number;
  abstentions: number;
  absent: number;
  source_url: string | null;
  expediente_raw: string | null;
  graphic_url: string | null;
  proposing_group_slug: string | null;
  proposing_group_short: string | null;
  proposing_group_color: string | null;
  proposed_by_government: boolean;
  /** Who tabled it, as written, when neither one group nor the Government
   *  (the Senate, a regional parliament, several groups, deputies). */
  proposer_text?: string | null;
  /** Several groups that tabled it together, in the Congress's order. */
  proposer_groups?: { slug: string; name_short: string; color_hex: string | null }[];
  /** Approved by assent (acclamation): no roll-call, no tally. Counts are
   *  all 0 — render a dedicated label instead of a 0-0-0 breakdown. */
  approved_by_assent?: boolean;
  plain_title_ca: string | null;
  plain_title_es: string | null;
  plain_summary_ca: string | null;
  plain_summary_es: string | null;
  plain_summary_provider: string | null;
  // Topics attached to the linked Initiative. Empty when the vote has
  // no initiative or its initiative hasn't been LLM-classified yet.
  // Populated by the backend `_load_topics_by_initiative` bulk join.
  topics?: InitiativeTopicSlug[];
  /** Each group's majority stance on this vote, so a list row can show who
   *  backed it without opening the vote. Same shape as the laws list. */
  groups?: LawVoteGroupStance[];
  /** From the debate behind this vote; only the detail endpoint fills it. */
  debate_quotes?: DebateQuote[];
}

/**
 * One seat on the interactive hemicycle, served from
 * `/legislatures/{id}/hemicycle`. Coordinates are pixel positions in
 * the natural-size space of the official Congreso hemicycle PNG
 * (see `HemicycleLayout.image_width` / `image_height`). Both seat
 * fields are NULL until the backend `hemicycle_xv` ingest step runs;
 * the frontend falls back to a synthetic curved-rows layout in that
 * case while keeping every seat clickable.
 */
export type RoleKind = 'govern' | 'mesa' | null;

export interface HemicycleSeat {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  group_slug: string | null;
  group_short: string | null;
  group_color: string | null;
  seat_x: number | null;
  seat_y: number | null;
  constituency: string | null;
  // Public role that distorts ordinary voting patterns. Frontend uses
  // role_kind to render a caveat next to attendance/cohesion metrics.
  role_title: string | null;
  role_kind: RoleKind;
}

export interface HemicycleLayout {
  legislature_id: number;
  image_width: number;
  image_height: number;
  seats: HemicycleSeat[];
}

/**
 * One seat on a vote-specific hemicycle, served from
 * `/votes/{id}/hemicycle`. Same shape as `HemicycleSeat` plus the
 * choice the seat-holder cast on this particular vote — used by
 * `<Hemicycle coloredBy="vote" />` to fill each dot with the aye /
 * no / abstention / no_vote semantic color instead of the group
 * color. Deputies on an open mandate without a vote record default
 * to `"absent"` so every seat stays accounted for.
 */
export type VoteChoice = 'aye' | 'no' | 'abstention' | 'absent' | 'no_vote_recorded';

export interface VoteHemicycleSeat extends HemicycleSeat {
  vote_choice: VoteChoice;
}

export interface VoteHemicycleLayout extends HemicycleLayout {
  vote_id: number;
  seats: VoteHemicycleSeat[];
}

export interface ParliamentaryGroupSummary {
  id: number;
  legislature_id: number;
  slug: string;
  name_short: string;
  name_long: string;
  color_hex: string | null;
  /**
   * Optional URL to an official group logo. NULL in production today —
   * see backend migration `0019_group_logo_url` for the licensing
   * rationale. When present, GroupBadge / GroupChip render the image in
   * place of the colored abbreviation disc.
   */
  logo_url: string | null;
  members_active: number;
}

export interface GroupMemberRow {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  constituency: string | null;
  role: string | null;
  member_since: string;
}

export interface GroupCompositionPartyRow {
  name: string;
  count: number;
}

/**
 * Demographic composition of a parliamentary group's currently open
 * memberships. Every histogram bucket is always present (including
 * ``unknown``); the API guarantees the keys below exist with at least
 * a 0 count. See backend `app/api/groups.py::GroupComposition`.
 */
export interface GroupComposition {
  members_total: number;
  gender_distribution: {
    F: number;
    M: number;
    X: number;
    unknown: number;
    [key: string]: number;
  };
  age_buckets: {
    '<30': number;
    '30-39': number;
    '40-49': number;
    '50-59': number;
    '60+': number;
    unknown: number;
    [key: string]: number;
  };
  member_parties: GroupCompositionPartyRow[];
}

/**
 * Chamber-wide composition aggregate for one legislature. Same
 * shape as ``GroupComposition`` minus ``member_parties`` — used as
 * a reference line on the group composition embed so a reader can
 * compare a group's split against the chamber as a whole.
 */
export interface LegislatureComposition {
  members_total: number;
  gender_distribution: {
    F: number;
    M: number;
    X: number;
    unknown: number;
    [key: string]: number;
  };
  age_buckets: {
    '<30': number;
    '30-39': number;
    '40-49': number;
    '50-59': number;
    '60+': number;
    unknown: number;
    [key: string]: number;
  };
}

export interface Paginated<T> {
  total: number;
  page: number;
  page_size: number;
  items: T[];
}

export interface DissidentPerson {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  constituency: string | null;
  /** 'aye' | 'no' | 'abstention' | 'no_vote' — the choice this person actually cast. */
  vote_choice: string;
}

export interface GroupDissidentBlock {
  group_slug: string;
  group_name_short: string;
  group_color_hex: string | null;
  /** The vote choice the majority of this group made (the dissidents are everyone else). */
  majority_choice: string;
  majority_count: number;
  dissidents: DissidentPerson[];
}

export interface VoteDissidents {
  blocks: GroupDissidentBlock[];
}

export interface CohesionResult {
  group_slug: string;
  group_name_short: string;
  group_color_hex: string | null;
  cohesion: number | null;
  members_voting: number;
  ayes: number;
  noes: number;
  abstentions: number;
  no_vote: number;
}

export interface CoincidenceCell {
  group_a_slug: string;
  group_b_slug: string;
  votes_compared: number;
  coincidence: number | null;
}

export interface AttendanceRow {
  person_id: number;
  full_name: string;
  votes_total: number;
  votes_attended: number;
  attendance: number | null;
}

export interface GroupSummaryRow {
  group_slug: string;
  group_name_short: string;
  group_color_hex: string | null;
  members_active: number;
  avg_cohesion: number | null;
  cohesion_votes_counted: number;
  avg_attendance: number | null;
  attendance_member_count: number;
  // Gender + age (added 2026-05-14 to feed the demographic strip on
  // each summary card). Counts are over currently-open mandates, same
  // denominator as ``members_active``. ``members_age_avg`` is null
  // when none of the deputies has a recorded birth year.
  members_f: number;
  members_m: number;
  members_other: number;
  members_age_avg: number | null;
}

export interface DissidenceRow {
  person_id: number;
  full_name: string;
  votes_compared: number;
  dissents: number;
  dissidence: number | null;
}

/** What we read from one asset declaration (backend app/ingest/congreso/assets.py).
 *  Texts are as the deputy wrote them, in Spanish; amounts in euros. */
export interface AssetDeclarationData {
  name: string | null;
  /** ``as_written`` (here and below): the amount's own text when it says
   *  more than a number ("1.100 MENSUAL"); shown instead of the figure.
   *  Missing on rows read before it existed. */
  income: {
    kind: 'salary' | 'dividends' | 'interest' | 'other';
    concept: string | null;
    amount: number | null;
    as_written?: string | null;
  }[];
  income_tax_paid: number | null;
  income_tax_as_written?: string | null;
  properties: {
    kind: 'urban' | 'rustic' | 'company';
    description: string | null;
    location: string | null;
    acquired: string | null;
    right: string | null;
  }[];
  /** One row per line filled in. Rows read before it have the single
   *  ``deposits_total`` and ``deposits_note`` instead. */
  deposits?: { description: string | null; amount: number | null; as_written: string | null }[];
  deposits_total?: number | null;
  deposits_note?: string | null;
  securities: {
    kind: 'debt' | 'shares' | 'stake';
    description: string | null;
    value: number | null;
    as_written?: string | null;
  }[];
  vehicles: { acquired: string | null; description: string }[];
  other_assets: { description: string | null; value: number | null; as_written?: string | null }[];
  loans: {
    description: string | null;
    granted_on: string | null;
    amount: number | null;
    amount_as_written?: string | null;
    outstanding: number | null;
    outstanding_as_written?: string | null;
  }[];
  other_debts: string | null;
  observations: string | null;
}

/** One "Declaración de Bienes y Rentas": the official PDF, and what we read
 *  from it only when every check passed (status "ok"). */
export interface AssetDeclaration {
  declared_on: string;
  /** 0 is the one filed on taking the seat. */
  sequence: number;
  pdf_url: string;
  status: 'ok' | 'needs_review' | 'pending' | 'failed';
  data: AssetDeclarationData | null;
}

export interface InterestActivity {
  period: string | null;
  employer: string | null;
  /** "public" | "private" from the sector box, "other" for anything else. */
  sector: 'public' | 'private' | 'other' | null;
  sector_as_written: string | null;
  description: string | null;
}

/** A "Declaración de Intereses Económicos", as the deputy wrote it. */
export interface InterestsData {
  name: string | null;
  initial: boolean | null;
  activities: InterestActivity[];
  gifts: { benefactor: string | null; description: string | null }[];
  contributions: { recipient: string | null; description: string | null }[];
  other: string | null;
}

export type ActivitySection =
  | 'public_posts'
  | 'public_renounced'
  | 'pensions_renounced'
  | 'pensions_compatible'
  | 'teaching'
  | 'party_posts'
  | 'creative'
  | 'private_authorised'
  | 'other';

/** The "Registro de Intereses - Actividades" page. Until the plenary agrees
 *  on the activities it only says so: ``awaiting_plenary``. */
export interface ActivitiesData {
  awaiting_plenary?: boolean;
  name?: string | null;
  group?: string | null;
  registered_on?: string | null;
  sections?: Record<ActivitySection, { text: string | null; approved_on: string | null }[]>;
  declarations?: string[];
}

/** The activities register ("activities") or an economic-interests
 *  declaration ("interests"): the PDF, and what we read when checks passed. */
export type InterestDeclaration = {
  declared_on: string | null;
  sequence: number | null;
  pdf_url: string;
  status: 'ok' | 'needs_review' | 'pending' | 'failed';
} & (
  | { kind: 'activities'; data: ActivitiesData | null }
  | { kind: 'interests'; data: InterestsData | null }
);

export interface PersonKPIs {
  person_id: number;
  votes_total: number;
  votes_cast: number;
  attendance_pct: number | null;
  dissents: number;
  dissidence_pct: number | null;
}

export interface TopicVoteStat {
  topic_slug: string;
  topic_name_ca: string;
  topic_color_hex: string | null;
  ayes: number;
  noes: number;
  abstentions: number;
  no_vote: number;
  cast: number;
}

/** How one parliamentary group voted across a set of votes: ``choices``
 *  maps a vote id (string) to the group's majority stance —
 *  ``aye`` / ``no`` / ``abstention`` / ``absent``. Served by
 *  ``GET /votes/group-choices``. */
export interface GroupVoteChoiceRow {
  slug: string;
  name_short: string;
  color_hex: string | null;
  choices: Record<string, string>;
  /** vote id -> deputies of the group who cast that majority choice. */
  deputies?: Record<string, number>;
}

/** One group's Sí/No/Abst breakdown on a single topic (inverse of
 *  TopicVoteStat — keyed by group, scoped to one topic). */
/** A law on a topic and how each group voted it (backend /topics/{slug}/key-laws). */
export interface KeyLaw {
  initiative_id: number;
  type: string;
  title_ca: string | null;
  title_es: string | null;
  /** What was voted: taking (whether to start it), totality, convalidation, other (the text). */
  stage: string;
  verdict: string | null;
  vote_id: number;
  voted_at: string | null;
  groups: { slug: string; name_short: string | null; color_hex: string | null; logo_url: string | null; choice: string }[];
}

/** Every party's literal manifesto quotes on one topic (backend /topics/{slug}/manifesto). */
export interface TopicManifesto {
  /** Quotes per party in the whole manifesto: missing = not read yet. */
  counts: Record<string, number>;
  points: { party: string; quote: string; page: number | null; source_url: string | null }[];
}

/** A group's verbatim passage from a plenary debate on the topic (backend /topics/{slug}/debate-quotes). */
export interface TopicDebateQuote {
  group_slug: string;
  initiative_id: number;
  title_ca: string | null;
  title_es: string | null;
  speaker_name: string;
  quote: string;
  debate_date: string;
  page: number;
  source_url: string;
}

export interface GroupVoteStat {
  group_slug: string;
  group_name_short: string;
  group_color_hex: string | null;
  ayes: number;
  noes: number;
  abstentions: number;
  no_vote: number;
  cast: number;
}

/** One fact of a group snapshot: a topic + the metric that selected it.
 *  ``share`` is the Sí/No proportion for the stance facts, null for proposes. */
export interface GroupSnapshotFact {
  topic_slug: string;
  topic_name_ca: string;
  topic_color_hex: string | null;
  value: number;
  share: number | null;
}

/** The three at-a-glance facts of a parliamentary group. */
export interface GroupSnapshot {
  most_proposed: GroupSnapshotFact | null;
  most_aye: GroupSnapshotFact | null;
  most_no: GroupSnapshotFact | null;
}

/** Per-topic count of distinct initiatives a group has PROPOSED. */
export interface ManifestoPoint {
  topic_slug: string;
  quote: string;
  page: number | null;
  election: string;
  source_url: string | null;
}

export interface ProposesByTopicStat {
  topic_slug: string;
  topic_name_ca: string;
  topic_color_hex: string | null;
  count: number;
}

/** One example vote where a group's majority sided with a given stance. */
export interface GroupStanceExample {
  vote_id: number;
  title: string;
  voted_at: string;
  result: VoteResult;
  plain_title_ca?: string | null;
  plain_title_es?: string | null;
}

export interface TopicGlobalStat {
  topic_slug: string;
  topic_name_ca: string;
  topic_color_hex: string | null;
  initiatives_total: number;
  initiatives_approved: number;
  initiatives_rejected: number;
  initiatives_in_debate: number;
  initiatives_other: number;
}

export interface StatsSummary {
  initiatives_total: number;
  votes_total: number;
  initiatives_classified: number;
}

export interface InitiativeTypeCount {
  type: string;
  count: number;
}

/** Per-legislature comparative KPIs from `/stats/legislatures`, most recent
 *  first. `approval_rate` is approved / votes_total (0 when no votes). */
/** A constituency (province) + its deputy count, for "El teu diputat". */
export interface ConstituencyRow {
  name: string;
  deputies: number;
}

/** One representative of a constituency, with attendance + independence. */
/** A deputy with at least one asset declaration, for the index of them. */
export interface PartyCount {
  key: string;
  people: number;
}

export interface GroupAssets {
  slug: string;
  name_short: string;
  color_hex: string | null;
  members: number;
  read: number;
  income_comparable: number;
  income_median: number | null;
  income_bands: PartyCount[];
  income_sources: PartyCount[];
  with_property: number;
  with_two_or_more_homes: number;
  homes_median: number | null;
  with_shares: number;
  with_loans: number;
  /** People with at least one of each kind; absent from an older backend. */
  property_kinds?: PartyCount[];
  /** People paid by a private employer or self-employed. */
  with_outside_work?: number;
  /** People with rental, dividend or interest income. */
  with_rents?: number;
}

export interface MemberAssets {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  constituency: string | null;
  declared_on: string | null;
  income: { concept: string | null; source: string; amount: number | null; as_written: string | null }[];
  properties: { homes: number; storage: number; land: number; commercial: number; company: number; other: number };
  shares: string[];
  loans: number;
  other_debts: boolean;
}

export interface GroupAssetsDetail extends GroupAssets {
  people: MemberAssets[];
}

export interface AssetDeclarant {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  group_slug: string | null;
  group_short: string | null;
  group_color: string | null;
  constituency: string | null;
  declarations: number;
  latest_declared_on: string;
}

export interface DeputyCard {
  person_id: number;
  full_name: string;
  photo_url: string | null;
  constituency: string | null;
  group_slug: string | null;
  group_short: string | null;
  group_color: string | null;
  attendance_pct: number | null;
  dissidence_pct: number | null;
  votes_cast: number;
}

/** A trivia game option + question, from GET /game/questions. */
export interface GameOption {
  text: string;
  correct: boolean;
  /** When the option is a party: its identity for the coloured-disc badge. */
  party_slug: string | null;
  party_color: string | null;
}

export interface GameQuestion {
  id: string;
  category: 'partits' | 'lleis' | 'temes';
  kind: string;
  /** The law explained in plain language — shown FIRST, the card's lead. */
  law_summary: string;
  /** The law's short plain title, as the card's headline. */
  law_title?: string | null;
  /** "Com t'afecta": [[profile_key, sentence]], in the player's language. */
  law_effects?: string[][];
  /** Short theme tag, e.g. "Habitatge". */
  topic: string | null;
  /** What the text changes (lib/changeTags.ts). */
  change_tags?: string[];
  prompt: string;
  options: GameOption[];
  /** The party the question is about (party_tf), for a badge in the prompt. */
  party_slug: string | null;
  party_color: string | null;
  /** One extra fact revealed after answering (e.g. the tally). */
  reveal: string | null;
  source_kind: string;
  source_id: number;
}

/** "La pregunta del dia" — the public part (no answer / explanation). */
export interface DailyQuestion {
  key: string;
  kind: 'vote' | 'civic';
  prompt: string;
  options: { text: string }[];
  context: string | null;
  /** The law's short plain title, above the context (vote questions). */
  context_title?: string | null;
  source_id: number | null;
  /** The law's main theme and what the text changes, as tags. */
  topic?: { name: string; color_hex: string | null } | null;
  change_tags?: string[];
  /** "Com t'afecta": [[profile_key, sentence]], in the reader's language. */
  effects?: string[][];
}

/** The result after answering the daily question, with the community tally. */
export interface DailyAnswer {
  correct_index: number;
  explanation: string;
  source_id: number | null;
  counts: number[];
  total: number;
}

/** One group's majority stance on a vote, for the alignment questionnaire. */
export interface AlignGroupPosition {
  slug: string;
  name_short: string;
  color_hex: string | null;
  choice: 'aye' | 'no' | 'abstention';
}

export interface AlignTopic {
  slug: string;
  name_ca: string;
  name_es?: string | null;
  name_en?: string | null;
  color_hex?: string | null;
}

/** A vote presented in "Com et representen?" with each group's real stance. */
export interface AlignQuestion {
  vote_id: number;
  title: string;
  plain_title_ca: string | null;
  plain_title_es: string | null;
  plain_summary_ca: string | null;
  plain_summary_es: string | null;
  topics: AlignTopic[];
  group_positions: AlignGroupPosition[];
  /** What the text changes (lib/changeTags.ts). */
  change_tags?: string[];
  /** "Com t'afecta": {profile_key: {ca, es}}. */
  profile_effects?: Record<string, { ca?: string; es?: string }> | null;
}

export interface LegislatureStat {
  id: number;
  number: string;
  name_ca: string;
  name_es: string;
  start_date: string;
  end_date: string | null;
  status: string;
  sessions: number;
  votes_total: number;
  approved: number;
  rejected: number;
  tie: number;
  assent: number;
  approval_rate: number;
}

export interface InitiativeStatusCount {
  status: string;
  count: number;
}

export interface VoteResultCount {
  result: VoteResult;
  count: number;
}

export interface GroupProposalCount {
  slug: string;
  name_short: string;
  color_hex: string | null;
  count: number;
}

export interface InitiativeMini {
  id: number;
  type: string;
  official_id: string;
  title_original: string;
  title_ca: string | null;
  status: string;
  submitted_at: string | null;
  plain_title_ca?: string | null;
  plain_title_es?: string | null;
  plain_summary_ca?: string | null;
  plain_summary_es?: string | null;
  plain_summary_provider?: string | null;
}

export interface TopicCount {
  topic_slug: string;
  topic_name_ca: string;
  topic_color_hex: string | null;
  count: number;
}

export interface ProposerCount {
  slug: string;
  name_short: string;
  color_hex: string | null;
  count: number;
}

export interface GroupActivity {
  recent_initiatives: InitiativeMini[];
  topic_distribution: TopicCount[];
}

export interface TopicProposers {
  top_proposers: ProposerCount[];
  recent_initiatives: InitiativeMini[];
}

export interface CrossTopicGroupSummary {
  slug: string;
  name_ca: string;
  color_hex: string | null;
}

export interface CrossGroupSummary {
  slug: string;
  name_short: string;
  name_long: string;
  color_hex: string | null;
}

export interface CrossTopicGroup {
  topic: CrossTopicGroupSummary;
  group: CrossGroupSummary;
  initiatives_on_topic_by_group: ProposerCount[];
  topic_distribution_for_group: TopicCount[];
  joint_initiatives: InitiativeMini[];
  joint_initiatives_total: number;
}

export interface InitiativeVoteSummary {
  id: number;
  voted_at: string;
  result: VoteResult;
  ayes: number;
  noes: number;
  abstentions: number;
  absent: number;
  /** Approved by acclamation: no roll call, so the tally is all zeroes. */
  approved_by_assent?: boolean;
  /** What this particular vote decided, for the chain on the law's page. */
  title?: string | null;
  description?: string | null;
  plain_title_ca?: string | null;
  plain_title_es?: string | null;
  /** Which part of the law this vote decided (see lib/voteStage.ts). */
  stage?: VoteStageKey | null;
  subgroup_title?: string | null;
  subgroup_text?: string | null;
  stage_groups?: StageGroup[];
}

/** What a single vote decided within its law, derived server-side from the
 *  vote XML's subgroup lines: a group's amendment, the final text, the
 *  organic-law whole-text vote, one point of a motion… */
export type VoteStageKey =
  | 'consideration'
  | 'totality'
  | 'amendment'
  | 'senate_amendment'
  | 'final'
  | 'whole'
  | 'point'
  | 'validation'
  | 'as_bill';

/** A group that signed the amendment a vote decided. */
export interface StageGroup {
  slug: string;
  name_short: string;
  color_hex: string | null;
}

/** One vote of a deputy (GET /persons/{id}/votes). */
export interface PersonVoteItem {
  vote_id: number;
  voted_at: string;
  title_ca: string | null;
  title_es: string | null;
  /** The chamber's own wording, when there is no plain title. */
  subject: string;
  initiative_id: number | null;
  initiative_type: InitiativeType | null;
  stage: VoteStageKey | null;
  subgroup_text: string | null;
  result: VoteResult;
  /** aye | no | abstention | absent | no_vote_recorded */
  choice: string;
  /** Their group's majority on that vote, if it had one. */
  group_majority: string | null;
  /** They cast a vote different from their group's majority. */
  dissent: boolean;
  group: { slug: string; name_short: string; color_hex: string | null } | null;
  topic: InitiativeTopicSlug | null;
}

export interface PersonVotesPage {
  total: number;
  all_total: number;
  dissent_total: number;
  page: number;
  page_size: number;
  items: PersonVoteItem[];
}

export interface InitiativeTopicSlug {
  slug: string;
  name_ca: string;
  name_es: string | null;
  name_en: string | null;
  color_hex: string | null;
  icon: string | null;
  kind: string;
}

export interface Initiative {
  id: number;
  chamber_id: number;
  legislature_id: number;
  type: InitiativeType;
  official_id: string;
  title_original: string;
  title_ca: string | null;
  title_es: string | null;
  title_en: string | null;
  summary: string | null;
  /**
   * Bill author's own "Exposición de motivos" / "Preámbulo" prose,
   * extracted from the BOCG PDF linked in the open-data feed. Distinct
   * from `summary` (open-data feed, mostly NULL) and from the
   * LLM-generated `plain_summary_*` short version. May be long
   * (1-12 k chars); the UI collapses it.
   */
  object_text: string | null;
  status: InitiativeStatus;
  submitted_at: string | null;
  submitted_by: string | null;
  source_url: string | null;
  plain_title_ca: string | null;
  plain_title_es: string | null;
  plain_summary_ca: string | null;
  plain_summary_es: string | null;
  plain_summary_provider: string | null;
  plain_summary_generated_at: string | null;
  /**
   * LLM-extracted "who does this directly affect" tags per locale,
   * e.g. `{ es: ['inquilinos'], ca: ['llogaters'] }`. NULL until the
   * extraction job has processed the row; empty lists when the model
   * couldn't name a concrete audience.
   */
  affected_audiences: { ca: string[]; es: string[] } | null;
  /** What the bill's own text says: concrete measures with their article. */
  text_points?: { ca?: { text: string; ref: string | null }[]; es?: { text: string; ref: string | null }[] } | null;
  /** Symmetric "what it changes" tags read from the text. */
  change_tags?: string[] | null;
  /** The passage behind each tag, per language. */
  change_evidence?: { ca?: Record<string, string>; es?: Record<string, string> } | null;
  /**
   * "full" | "partial" (too long: start of the text) | "empty"; prefixed
   * "boe_" when the text read is a Real Decreto-ley as published in the BOE.
   */
  text_analysis_source?: string | null;
  /** Everyday situations the law touches directly ("jove", "llogater"...),
   *  each with what the text establishes for it, per language. */
  profile_effects?: Record<string, { ca?: string; es?: string }> | null;
  /** A decree-law and the bill it became, pointed at each other. */
  decree_link?: DecreeLink | null;
  /** The same proposal tabled again (same plain title), oldest first. */
  same_title?: SameProposal[];
  /** From the debate behind the latest vote. */
  debate_quotes?: DebateQuote[];
  // BOE link — populated by the nightly enrichment worker for
  // approved laws that have been formally published. NULL when the
  // initiative hasn't reached publication or the matcher couldn't
  // confidently pair it.
  boe_id?: string | null;
  boe_url?: string | null;
  /**
   * Date the published law enters into force. ISO YYYY-MM-DD. Lifted
   * from the BOE consolidated-legislation API's ``fecha_vigencia``
   * field (already parsed from the law's "Disposición final" by the
   * BOE itself). NULL while the initiative remains a bill.
   */
  boe_entry_in_force?: string | null;
  /** The norm's official title as the BOE published it ("Ley 8/2026, de ..."). */
  boe_title?: string | null;
  /** A decree-law's fate in Congress per the BOE (decisions of the
   *  Diputación Permanente have no vote file), and the day of it. */
  validation_outcome?: 'convalidated' | 'repealed' | null;
  validation_on?: string | null;
  /** The day the BOE published it, YYYY-MM-DD. */
  boe_published_on?: string | null;
  /**
   * Populated by the dedicated `/initiatives/{id}` detail endpoint;
   * legacy callers that hit the same endpoint may receive empty arrays
   * if the backend has not been upgraded yet.
   */
  votes?: InitiativeVoteSummary[];
  topics?: InitiativeTopicSlug[];
}

/**
 * One initiative as returned by the `/initiatives` list (the laws lens).
 * Extends {@link Initiative} with the result of its most recent linked
 * vote, so a row can show a credible outcome even when the imported
 * `status` is unreliable (e.g. Reial Decret Llei, always "submitted").
 */
/** How one parliamentary group voted on a law's decisive vote. */
export interface LawVoteGroupStance {
  slug: string;
  name_short: string;
  color_hex: string | null;
  choice: 'aye' | 'no' | 'abstention';
  /** Deputies of the group backing that stance (the group's majority). */
  deputies: number;
  /** Deputies of the group with any record on the vote, absences included. */
  total: number;
}

/**
 * The decisive (most recent) vote on an initiative, with its tally and every
 * group's stance, so the laws list can show who voted what without opening
 * the law. Null while an initiative has no linked vote yet.
 */
export interface LawLatestVote {
  vote_id: number;
  result: VoteResult | null;
  voted_at: string | null;
  ayes: number;
  noes: number;
  abstentions: number;
  absent: number;
  approved_by_assent: boolean;
  groups: LawVoteGroupStance[];
  /** Procedural stage of this vote: what was actually voted. */
  stage?: 'taking' | 'totality' | 'convalidation' | 'other';
  /** What it means for the initiative; null while it is in progress. */
  verdict?: VoteResult | null;
}

/** Another presentation of the same proposal: withdrawn and filed again,
 *  re-registered after it lapsed, filed by another group. */
export interface SameProposal {
  id: number;
  type: InitiativeType;
  status: InitiativeStatus;
  /** Outcome of its decisive vote, if it had one. */
  verdict: VoteResult | null;
  official_id: string;
  submitted_at: string | null;
}

/** "from_decree": this bill comes from a validated Real Decreto-ley;
 *  "as_bill": this decree is also being processed as a bill. */
export interface DecreeLink {
  kind: 'from_decree' | 'as_bill';
  id: number;
  official_id: string;
  label: string;
}

export interface InitiativeListItem extends Initiative {
  /** The initiative's verdict from its latest vote (a rejected amendment
   *  to the whole text is NOT a rejected law); null while in progress. */
  latest_vote_result: VoteResult | null;
  latest_vote?: LawLatestVote | null;
}

/** One affected-audience tag and how many initiatives carry it. */
export interface AudienceCount {
  tag: string;
  count: number;
}

export type ScheduledSessionStatus =
  | 'scheduled'
  | 'modified'
  | 'cancelled'
  | 'completed'
  | 'planned';

export interface ScheduledAgendaItem {
  id: number;
  scheduled_session_id: number;
  position: number;
  section: string | null;
  kind: string | null;
  proposing_group: string | null;
  subject: string;
  official_id: string | null;
  target_minister: string | null;
}

export interface ScheduledSession {
  id: number;
  chamber_id: number;
  legislature_id: number;
  session_number: number;
  date: string;
  pdf_url: string | null;
  status: ScheduledSessionStatus;
  fetched_at: string | null;
  last_seen_at: string | null;
  items: ScheduledAgendaItem[];
}

export type NewsletterLanguage = 'ca' | 'es' | 'en';

export interface NewsletterSubscriptionResponse {
  status: 'pending_confirmation' | 'confirmed' | 'unsubscribed';
  detail: string;
}

/** Generic shape returned by every /confirm/* and /unsubscribe/* endpoint. */
export interface SubscriptionConfirmation {
  status: 'pending_confirmation' | 'confirmed' | 'unsubscribed';
  detail: string;
}

export interface Mandate {
  id: number;
  person_id: number;
  chamber_id: number;
  legislature_id: number;
  start_date: string;
  end_date: string | null;
  constituency: string | null;
  electoral_list_party: string | null;
}

// ---------------------------------------------------------------------------
// Endpoints
// ---------------------------------------------------------------------------

// The 29 November 2026 election: official Congress candidacies from the BOE.
// CANDIDACIES_PREVIEW_ELECTION (server-only, never set in production) reads
// another election's lists, e.g. 2023-07, to look at the page before the
// BOE publishes this one's.
const CANDIDACIES_ELECTION = process.env.CANDIDACIES_PREVIEW_ELECTION;
const electionQuery = (sep: '?' | '&') =>
  CANDIDACIES_ELECTION ? `${sep}election=${encodeURIComponent(CANDIDACIES_ELECTION)}` : '';

/** The Congreso de los Diputados row in `/chambers` (slug `es-congreso`).
 *  `/legislatures` also lists other chambers' terms (e.g. the Parlament de
 *  Catalunya), so "the active legislature" has to be scoped to this one. */
export const CONGRESS_CHAMBER_ID = 1;

/** Used when `/legislatures` fails or reports no active term: the XV
 *  legislature, which the backfill stored as id 1 (ids are NOT
 *  chronological, so never pick "the highest id"). */
export const FALLBACK_LEGISLATURE_ID = 1;

/** The Congress term in office: `status === 'active'`, newest `start_date`
 *  first (two can briefly overlap around a constitution day). It may have
 *  voted nothing yet: see {@link pickActiveLegislature} for the term the
 *  site shows by default. */
export function pickInOfficeLegislature(rows: Legislature[]): Legislature | null {
  return (
    rows
      .filter((l) => l.chamber_id === CONGRESS_CHAMBER_ID && l.status === 'active')
      .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? null
  );
}

/** The term every record page shows by default: the one in office once it
 *  has voted, until then the newest that has. A chamber just constituted
 *  (the XVI, 23 Dec 2026) votes nothing for weeks, and defaulting to it
 *  left the laws, votes and tracker pages empty. Rows without
 *  `vote_count` (an older API) count as having votes. */
export function pickActiveLegislature(rows: Legislature[]): Legislature | null {
  const inOffice = pickInOfficeLegislature(rows);
  if (!inOffice || (inOffice.vote_count ?? 1) > 0) return inOffice;
  return (
    rows
      .filter((l) => l.chamber_id === CONGRESS_CHAMBER_ID && (l.vote_count ?? 1) > 0)
      .sort((a, b) => b.start_date.localeCompare(a.start_date))[0] ?? inOffice
  );
}

/** The term in office when it has not voted yet (and the one shown
 *  instead), for the "a new legislature has just started" notice; null
 *  otherwise. */
export function newLegislatureGap(
  rows: Legislature[],
): { inOffice: Legislature; shown: Legislature } | null {
  const inOffice = pickInOfficeLegislature(rows);
  const shown = pickActiveLegislature(rows);
  if (!inOffice || !shown || inOffice.id === shown.id) return null;
  return { inOffice, shown };
}

export const api = {
  // Every page id the sitemap lists (backend /sitemap/ids, cached 6 h there).
  sitemap: {
    ids: () =>
      request<{
        votes: [number, string][];
        initiatives: [number, string | null][];
        persons: number[];
        days: string[];
      }>('/sitemap/ids', { revalidate: 21600 }),
  },
  elections: {
    candidacies: () =>
      request<CandidaciesStatus>(`/elections/2026/candidacies${electionQuery('?')}`, {
        revalidate: 600,
      }),
    constituency: (name: string) =>
      request<ConstituencyCandidacies>(
        `/elections/2026/candidacies/constituency?name=${encodeURIComponent(name)}${electionQuery('&')}`,
        { revalidate: 600 },
      ),
    /** The count: latest snapshot, or ``step``. ``election`` overrides the
     *  preview one (the page shows 2023 as reference before 29-N). */
    results: (step?: number | null, election?: string) =>
      request<ElectionResults>(
        `/elections/2026/results${
          election ? `?election=${encodeURIComponent(election)}` : electionQuery('?')
        }${step ? `${election || CANDIDACIES_ELECTION ? '&' : '?'}step=${step}` : ''}`,
        // The backend caches 20 s; on the night a count moves every minute.
        { revalidate: 20 },
      ),
    person: (personId: number) =>
      request<PersonCandidacies>(
        `/elections/2026/candidacies/person/${personId}${electionQuery('?')}`,
        { revalidate: 600 },
      ),
  },
  // Press coverage of the 29 November 2026 election (pacts, coalitions,
  // candidacies): a Google News pass-through, cached 30 min by the backend.
  news: {
    elections: (locale: string, party?: string | null) =>
      request<ElectionNewsItem[]>(
        `/news/elections?locale=${locale}${party ? `&party=${encodeURIComponent(party)}` : ''}`,
        { revalidate: 1800 },
      ),
  },
  chambers: {
    list: () => request<Chamber[]>('/chambers', { revalidate: AGG_REVALIDATE }),
    get: (slug: string) => request<Chamber>(`/chambers/${slug}`, { revalidate: AGG_REVALIDATE }),
  },
  game: {
    questions: (
      n = 7,
      seed?: number,
      legislatureId?: number,
      lang?: string,
      category?: string,
      topicSlug?: string,
    ) => {
      const qs = new URLSearchParams({ n: String(n) });
      if (seed != null) qs.set('seed', String(seed));
      if (legislatureId != null) qs.set('legislature_id', String(legislatureId));
      // Questions are generated server-side, so the locale must travel with
      // the request for the prompts/reveals to come back in the right language.
      if (lang) qs.set('lang', lang);
      // The duel fetches one pool per category so the roulette always has a
      // question of the colour it lands on.
      if (category) qs.set('category', category);
      // "Play on housing": the same narrowing the alignment quiz offers.
      if (topicSlug) qs.set('topic_slug', topicSlug);
      // No revalidate: each round should be a fresh draw (unless seeded).
      return request<GameQuestion[]>(`/game/questions?${qs.toString()}`, { revalidate: 0 });
    },
  },
  dailyQuestion: {
    get: (lang?: string) =>
      request<DailyQuestion | null>(`/daily-question${lang ? `?lang=${lang}` : ''}`, {
        revalidate: 0,
      }),
    answer: (key: string, option: number, lang?: string) =>
      request<DailyAnswer>(`/daily-question/answer${lang ? `?lang=${lang}` : ''}`, {
        method: 'POST',
        body: JSON.stringify({ key, option }),
        revalidate: 0,
      }),
  },
  align: {
    /** ``seed`` > 0 asks for a different (reproducible) set of votes;
     *  ``topicSlug`` restricts them to one subject. */
    questions: (n = 8, legislatureId?: number, seed?: number, topicSlug?: string) => {
      const qs = new URLSearchParams({ n: String(n) });
      if (legislatureId != null) qs.set('legislature_id', String(legislatureId));
      if (seed) qs.set('seed', String(seed));
      if (topicSlug) qs.set('topic_slug', topicSlug);
      return request<AlignQuestion[]>(`/align/questions?${qs.toString()}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
    /** A tie-break round: votes where the groups tied at the top of a
     *  reader's result did not all vote the same, minus the ones answered. */
    tiebreak: (slugs: string[], exclude: number[], n = 3) => {
      const qs = new URLSearchParams({ n: String(n), split: slugs.join(',') });
      if (exclude.length > 0) qs.set('exclude', exclude.join(','));
      return request<AlignQuestion[]>(`/align/questions?${qs.toString()}`, { revalidate: 0 });
    },
  },
  legislatures: {
    list: (chamberId?: number) =>
      request<Legislature[]>(chamberId ? `/legislatures?chamber_id=${chamberId}` : '/legislatures', {
        revalidate: AGG_REVALIDATE,
      }),
    hemicycle: (legislatureId: number) =>
      request<HemicycleLayout>(`/legislatures/${legislatureId}/hemicycle`, {
        revalidate: AGG_REVALIDATE,
      }),
    composition: (legislatureId: number) =>
      request<LegislatureComposition>(
        `/legislatures/${legislatureId}/composition`,
        { revalidate: AGG_REVALIDATE },
      ),
    /**
     * The Congress legislature in office, or null when the list fails or
     * none is active. Same cached `/legislatures` call as `list`, so every
     * page that asks in one render shares a single request.
     */
    active: () =>
      request<Legislature[]>(`/legislatures?chamber_id=${CONGRESS_CHAMBER_ID}`, {
        revalidate: AGG_REVALIDATE,
      })
        .then(pickActiveLegislature)
        .catch(() => null),
    /**
     * Id of the Congress legislature in office: what "current" means for
     * every list scoped to the present term (laws, the chamber map, the
     * agenda). Falls back to {@link FALLBACK_LEGISLATURE_ID}. Never throws.
     */
    activeId: async (): Promise<number> =>
      (await api.legislatures.active())?.id ?? FALLBACK_LEGISLATURE_ID,
  },
  persons: {
    list: (params: {
      q?: string;
      legislature_id?: number;
      page?: number;
      page_size?: number;
    } = {}) => {
      const qs = new URLSearchParams();
      if (params.q) qs.set('q', params.q);
      if (params.legislature_id) qs.set('legislature_id', String(params.legislature_id));
      if (params.page) qs.set('page', String(params.page));
      if (params.page_size) qs.set('page_size', String(params.page_size));
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<Paginated<Person>>(`/persons${suffix}`);
    },
    get: (id: number) => request<Person>(`/persons/${id}`, { revalidate: AGG_REVALIDATE }),
    mandates: (id: number) =>
      request<Mandate[]>(`/persons/${id}/mandates`, { revalidate: AGG_REVALIDATE }),
    topicStats: (id: number) =>
      request<TopicVoteStat[]>(`/persons/${id}/topic-stats`, { revalidate: AGG_REVALIDATE }),
    assets: (id: number) =>
      request<AssetDeclaration[]>(`/persons/${id}/assets`, { revalidate: AGG_REVALIDATE }),
    interests: (id: number) =>
      request<InterestDeclaration[]>(`/persons/${id}/interests`, { revalidate: AGG_REVALIDATE }),
    assetDeclarants: () =>
      request<AssetDeclarant[]>('/persons/asset-declarants', { revalidate: AGG_REVALIDATE }),
    kpis: (id: number) =>
      request<PersonKPIs>(`/persons/${id}/kpis`, { revalidate: AGG_REVALIDATE }),
    /** The deputy's votes, newest first, with their group's stance. */
    votes: (id: number, params: { dissent?: boolean; topic_slug?: string; page?: number } = {}) => {
      const qs = new URLSearchParams();
      if (params.dissent) qs.set('dissent', 'true');
      if (params.topic_slug) qs.set('topic_slug', params.topic_slug);
      if (params.page && params.page > 1) qs.set('page', String(params.page));
      const q = qs.toString();
      return request<PersonVotesPage>(`/persons/${id}/votes${q ? `?${q}` : ''}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
    constituencies: (legislatureId?: number) => {
      const qs = legislatureId != null ? `?legislature_id=${legislatureId}` : '';
      return request<ConstituencyRow[]>(`/persons/constituencies${qs}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
    byConstituency: (constituency: string, legislatureId?: number) => {
      const qs = new URLSearchParams({ constituency });
      if (legislatureId != null) qs.set('legislature_id', String(legislatureId));
      return request<DeputyCard[]>(`/persons/by-constituency?${qs.toString()}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
  },
  initiatives: {
    /** What Congress approved and what happened next (the /seguiment page). */
    tracker: (legislatureId: number) =>
      request<TrackerResponse>(`/initiatives/tracker?legislature_id=${legislatureId}`, {
        revalidate: LIST_REVALIDATE,
      }),
    get: (id: number) => request<Initiative>(`/initiatives/${id}`, { revalidate: LIST_REVALIDATE }),
    related: (id: number, limit = 6) =>
      request<Initiative[]>(`/initiatives/${id}/related?limit=${limit}`, {
        revalidate: LIST_REVALIDATE,
      }),
    list: (
      params: {
        legislature_id?: number;
        chamber_id?: number;
        /** True → only law-creating types; false → only positions; omit → all. */
        creates_law?: boolean;
        initiative_type?: InitiativeType;
        status?: InitiativeStatus;
        /** Outcome of the latest linked vote — what the row shows. Use this
         *  (not status) for the laws view; status is an unreliable lifecycle. */
        /** One outcome, or a comma-separated list the API evaluates as OR. */
        result?: string;
        topic_slug?: string;
        proposing_group_slug?: string;
        /** Affected-audience tag(s), comma-separated, evaluated as OR. */
        audience?: string;
        q?: string;
        /** 'recent' (tabled, default) | 'voted' (latest vote first) |
         *  'close' (narrowest final-vote margin first). The last two keep
         *  only initiatives that have been voted. */
        sort?: 'recent' | 'voted' | 'close';
        /** Comma-separated ids: those rows, in the list shape. */
        ids?: string;
        /** "What the text changes" tags, comma-separated, OR-ed. */
        change?: string;
        /** An everyday situation ("jove", "llogater"...): only laws with a
         *  concrete measure for it. */
        profile?: string;
        /** How PSOE and PP voted on the latest vote: 'agree' (same choice)
         *  or 'disagree' (different choices). */
        big_two?: 'agree' | 'disagree';
        page?: number;
        page_size?: number;
      } = {},
    ) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') qs.set(k, String(v));
      });
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<Paginated<InitiativeListItem>>(`/initiatives${suffix}`, {
        revalidate: LIST_REVALIDATE,
      });
    },
    /** How many laws touch each everyday situation, in display order. */
    profiles: () =>
      request<{ key: string; count: number }[]>('/initiatives/profiles', {
        revalidate: AGG_REVALIDATE,
      }),
    /** Affected-audience tags in use, most common first, for the filter. */
    audiences: (params: { legislature_id?: number; creates_law?: boolean; lang?: string; limit?: number } = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        if (v !== undefined && v !== '') qs.set(k, String(v));
      });
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<AudienceCount[]>(`/initiatives/audiences${suffix}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
  },
  topics: {
    list: (params: { kind?: TopicKind } = {}) => {
      const qs = params.kind ? `?kind=${params.kind}` : '';
      return request<Topic[]>(`/topics${qs}`, { revalidate: AGG_REVALIDATE });
    },
    get: (slug: string) => request<Topic>(`/topics/${slug}`, { revalidate: AGG_REVALIDATE }),
    initiatives: (slug: string, params: { legislature_id?: number; status?: string } = {}) => {
      const qs = new URLSearchParams();
      if (params.legislature_id != null) qs.set('legislature_id', String(params.legislature_id));
      if (params.status) qs.set('status', params.status);
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      // Same shape as the laws list, so the hub renders the same card.
      return request<InitiativeListItem[]>(`/topics/${slug}/initiatives${suffix}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
    // Recent press mentions of this topic, sourced via the backend's
    // Google News RSS pass-through. Returns ``[]`` on upstream failure
    // — the Topic Hub treats an empty list as "no news section here",
    // same null-tolerant contract as the rest of the enrichments.
    news: (slug: string, locale: string) =>
      request<TopicNewsItem[]>(
        `/topics/${slug}/news?locale=${locale}`,
        // Backend already caches 1h in Redis; mirror that here so we
        // don't refetch on every render in the same window.
        { revalidate: 3600 },
      ),
    // Per-group Sí/No breakdown on this topic — feeds the "who votes for /
    // against on this topic" widget. Inverse of groups.topicStats.
    groupStats: (slug: string) =>
      request<GroupVoteStat[]>(`/topics/${slug}/group-stats`, {
        revalidate: AGG_REVALIDATE,
      }),
    // The latest laws on the topic and how each group voted them: the vote
    // guide's "compare the parties" step.
    keyLaws: (slug: string, n = 8) =>
      request<KeyLaw[]>(`/topics/${slug}/key-laws?n=${n}`, { revalidate: AGG_REVALIDATE }),
    // Every party's literal manifesto quotes on the topic, for one election.
    manifesto: (slug: string, election = '2026-11') =>
      request<TopicManifesto>(`/topics/${slug}/manifesto?election=${election}`, {
        revalidate: AGG_REVALIDATE,
      }),
    // Each group's latest verbatim passages from plenary debates on the topic.
    debateQuotes: (slug: string, perGroup = 2) =>
      request<TopicDebateQuote[]>(`/topics/${slug}/debate-quotes?per_group=${perGroup}`, {
        revalidate: AGG_REVALIDATE,
      }),
  },
  groups: {
    list: (legislatureId?: number) =>
      request<ParliamentaryGroupSummary[]>(
        legislatureId ? `/groups?legislature_id=${legislatureId}` : '/groups',
        { revalidate: AGG_REVALIDATE },
      ),
    get: (slug: string) =>
      request<ParliamentaryGroupSummary>(`/groups/${slug}`, { revalidate: AGG_REVALIDATE }),
    members: (slug: string) =>
      request<GroupMemberRow[]>(`/groups/${slug}/members`, { revalidate: AGG_REVALIDATE }),
    assets: (slug: string) =>
      request<GroupAssetsDetail>(`/groups/${slug}/assets`, { revalidate: AGG_REVALIDATE }),
    assetsSummary: () =>
      request<GroupAssets[]>('/groups/assets-summary', { revalidate: AGG_REVALIDATE }),
    topicStats: (slug: string) =>
      request<TopicVoteStat[]>(`/groups/${slug}/topic-stats`, { revalidate: AGG_REVALIDATE }),
    // Three at-a-glance facts (proposes / votes Sí / votes No most), aggregated
    // across the group's whole history. Feeds the group snapshot embed.
    snapshot: (slug: string) =>
      request<GroupSnapshot>(`/groups/${slug}/snapshot`, { revalidate: AGG_REVALIDATE }),
    manifesto: (slug: string) =>
      request<ManifestoPoint[]>(`/groups/${slug}/manifesto`, { revalidate: AGG_REVALIDATE }),
    proposesByTopic: (slug: string) =>
      request<ProposesByTopicStat[]>(`/groups/${slug}/proposes-by-topic`, {
        revalidate: AGG_REVALIDATE,
      }),
    stanceExamples: (slug: string, topic: string, stance: 'aye' | 'no') =>
      request<GroupStanceExample[]>(
        `/groups/${slug}/stance-examples?topic=${encodeURIComponent(topic)}&stance=${stance}`,
        { revalidate: AGG_REVALIDATE },
      ),
    composition: (slug: string) =>
      request<GroupComposition>(`/groups/${slug}/composition`, { revalidate: AGG_REVALIDATE }),
  },
  stats: {
    summary: () => request<StatsSummary>('/stats/summary', { revalidate: AGG_REVALIDATE }),
    initiativesByType: () =>
      request<InitiativeTypeCount[]>('/stats/initiatives/by-type', { revalidate: AGG_REVALIDATE }),
    initiativesByStatus: () =>
      request<InitiativeStatusCount[]>('/stats/initiatives/by-status', { revalidate: AGG_REVALIDATE }),
    votesByResult: () =>
      request<VoteResultCount[]>('/stats/votes/by-result', { revalidate: AGG_REVALIDATE }),
    legislatures: () =>
      request<LegislatureStat[]>('/stats/legislatures', { revalidate: AGG_REVALIDATE }),
    votesByProposingGroup: () =>
      request<GroupProposalCount[]>('/stats/votes/by-proposing-group', { revalidate: AGG_REVALIDATE }),
    topicsGlobal: () =>
      request<TopicGlobalStat[]>('/stats/topics/global', { revalidate: AGG_REVALIDATE }),
    byGroup: (slug: string, legislatureId?: number) => {
      const qs = legislatureId ? `?legislature_id=${legislatureId}` : '';
      return request<GroupActivity>(`/stats/by-group/${slug}${qs}`, { revalidate: AGG_REVALIDATE });
    },
    byTopicProposers: (slug: string, legislatureId?: number) => {
      const qs = legislatureId ? `?legislature_id=${legislatureId}` : '';
      return request<TopicProposers>(`/stats/by-topic/${slug}/proposers${qs}`, { revalidate: AGG_REVALIDATE });
    },
    crossTopicGroup: (
      topicSlug: string,
      groupSlug: string,
      legislatureId?: number,
    ) => {
      const qs = legislatureId ? `?legislature_id=${legislatureId}` : '';
      return request<CrossTopicGroup>(
        `/stats/cross/topic/${encodeURIComponent(topicSlug)}/group/${encodeURIComponent(groupSlug)}${qs}`,
        { revalidate: AGG_REVALIDATE },
      );
    },
  },
  metrics: {
    groupSummary: (legislatureId: number) =>
      request<GroupSummaryRow[]>(
        `/metrics/group-summary?legislature_id=${legislatureId}`,
        { revalidate: AGG_REVALIDATE },
      ),
    cohesion: (voteId: number) =>
      request<CohesionResult[]>(`/metrics/cohesion?vote_id=${voteId}`, { revalidate: AGG_REVALIDATE }),
    coincidence: (legislatureId: number, range: { from?: string; to?: string } = {}) => {
      const qs = new URLSearchParams({ legislature_id: String(legislatureId) });
      if (range.from) qs.set('from', range.from);
      if (range.to) qs.set('to', range.to);
      return request<CoincidenceCell[]>(`/metrics/coincidence?${qs.toString()}`, { revalidate: AGG_REVALIDATE });
    },
    attendance: (legislatureId: number, range: { from?: string; to?: string } = {}) => {
      const qs = new URLSearchParams({ legislature_id: String(legislatureId) });
      if (range.from) qs.set('from', range.from);
      if (range.to) qs.set('to', range.to);
      return request<AttendanceRow[]>(`/metrics/attendance?${qs.toString()}`, { revalidate: AGG_REVALIDATE });
    },
    dissidence: (legislatureId: number, range: { from?: string; to?: string } = {}) => {
      const qs = new URLSearchParams({ legislature_id: String(legislatureId) });
      if (range.from) qs.set('from', range.from);
      if (range.to) qs.set('to', range.to);
      return request<DissidenceRow[]>(`/metrics/dissidence?${qs.toString()}`, { revalidate: AGG_REVALIDATE });
    },
  },
  agenda: {
    upcoming: () =>
      request<ScheduledSession>('/agenda/upcoming', { revalidate: AGG_REVALIDATE }).catch(
        (err) => {
          if (err instanceof ApiError && err.status === 404) return null;
          throw err;
        },
      ),
    sessions: (params: { legislature_id: number; upcoming_only?: boolean; status?: string }) => {
      const qs = new URLSearchParams({
        legislature_id: String(params.legislature_id),
      });
      if (params.upcoming_only) qs.set('upcoming_only', 'true');
      if (params.status) qs.set('status', params.status);
      return request<ScheduledSession[]>(`/agenda/sessions?${qs.toString()}`, {
        revalidate: AGG_REVALIDATE,
      });
    },
    itemsByTopic: (topicSlug: string, legislatureId: number) =>
      request<ScheduledAgendaItem[]>(
        `/agenda/items/by-topic/${encodeURIComponent(topicSlug)}?legislature_id=${legislatureId}`,
        { revalidate: AGG_REVALIDATE },
      ),
  },
  push: {
    publicKey: () => request<{ public_key: string }>('/push/public-key'),
    subscribe: (body: {
      endpoint: string;
      keys: { p256dh: string; auth: string };
      topic_slugs: string[];
      // Optional group follow list — empty/omitted keeps the
      // backwards-compatible topic-only behaviour. The server reads
      // a missing field as 'no groups'.
      group_slugs?: string[];
    }) =>
      request<{
        id: number;
        endpoint: string;
        topic_slugs: string[];
        group_slugs: string[];
      }>('/push/subscribe', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    /** Follow or unfollow one law for a browser that is already subscribed. */
    followInitiative: (body: {
      endpoint: string;
      initiative_id: number;
      following: boolean;
    }) =>
      request<{ following: number[] }>('/push/follow-initiative', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    /** Which of these laws does this browser follow? POST, so the endpoint
     *  (which identifies a browser) stays out of query strings and logs. */
    following: (body: { endpoint: string; initiative_ids: number[] }) =>
      request<{ following: number[] }>('/push/following', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    updateInterests: (body: {
      endpoint: string;
      topic_slugs: string[];
      // When omitted the server preserves the existing group set
      // untouched (None semantics). Pass an empty array to clear.
      group_slugs?: string[];
    }) =>
      request<{
        id: number;
        endpoint: string;
        topic_slugs: string[];
        group_slugs: string[];
      }>('/push/interests', {
        method: 'PATCH',
        body: JSON.stringify(body),
      }),
    unsubscribe: (body: { endpoint: string }) =>
      request<{ status: string; detail: string | null }>('/push/unsubscribe', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    /**
     * Native (APNs/FCM) device-token registration from the Capacitor app.
     * Parallel to the Web Push endpoints above and keyed by the device
     * token instead of a browser endpoint. Idempotent upsert: calling
     * again with the same token updates its interests.
     */
    registerDevice: (body: {
      token: string;
      platform: 'ios' | 'android' | 'web';
      topic_slugs: string[];
      group_slugs: string[];
    }) =>
      request<{
        token: string;
        platform: string;
        topic_slugs: string[];
        group_slugs: string[];
      }>('/push/devices', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
    unregisterDevice: (body: { token: string }) =>
      request<{ status: string; detail: string | null }>('/push/devices/unregister', {
        method: 'POST',
        body: JSON.stringify(body),
      }),
  },
  newsletter: {
    /**
     * Submit an email to the backend newsletter waitlist. The server replies
     * with `pending_confirmation` and dispatches a confirmation email — the
     * subscription is not active until the recipient clicks the link.
     */
    subscribe: (body: { email: string; language?: NewsletterLanguage }) =>
      request<NewsletterSubscriptionResponse>('/newsletter', {
        method: 'POST',
        body: JSON.stringify({
          email: body.email,
          language: body.language ?? 'ca',
        }),
      }),
  },
  subscriptions: {
    /**
     * Confirm a pending newsletter or alert subscription by exchanging the
     * token emailed to the user for a `confirmed` status. The Next.js
     * `/confirm/{kind}/{token}` page proxies this call so that clicking the
     * link in the email lands on a styled brand page instead of a bare
     * JSON response from the backend.
     */
    confirmNewsletter: (token: string) =>
      request<SubscriptionConfirmation>(
        `/confirm/newsletter/${encodeURIComponent(token)}`,
      ),
    confirmAlert: (token: string) =>
      request<SubscriptionConfirmation>(
        `/confirm/alert/${encodeURIComponent(token)}`,
      ),
  },
  votes: {
    list: (params: {
      chamber_id?: number;
      legislature_id?: number;
      topic_slug?: string;
      proposing_group_slug?: string;
      result?: VoteResult;
      law_only?: boolean;
      /** Only non-binding positions (PNL and motions). */
      positions_only?: boolean;
      /** 'recent' (default) | 'close' (narrowest margin first). */
      sort?: 'recent' | 'close';
      date_from?: string;
      date_to?: string;
      q?: string;
      page?: number;
      page_size?: number;
    } = {}) => {
      const qs = new URLSearchParams();
      Object.entries(params).forEach(([k, v]) => {
        // Skip false booleans so the URL stays clean (law_only defaults false).
        if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
      });
      const suffix = qs.toString() ? `?${qs.toString()}` : '';
      return request<Paginated<Vote>>(`/votes${suffix}`, { revalidate: LIST_REVALIDATE });
    },
    get: (id: number) => request<Vote>(`/votes/${id}`, { revalidate: LIST_REVALIDATE }),
    /** Per-group majority stance across the given vote ids. Feeds the
     *  party-stance discs on the session sheet. */
    groupChoices: (ids: number[]) =>
      request<{ groups: GroupVoteChoiceRow[] }>(
        `/votes/group-choices?ids=${ids.join(',')}`,
        { revalidate: AGG_REVALIDATE },
      ),
    dissidents: (id: number) =>
      request<VoteDissidents>(`/votes/${id}/dissidents`, {
        revalidate: AGG_REVALIDATE,
      }),
    /**
     * Hemicycle layout for one specific vote — seats are the same
     * as `/legislatures/{id}/hemicycle` but each carries the choice
     * cast on this vote. Cached server-side for 1 h; once a vote is
     * published the records don't change.
     */
    hemicycle: (id: number) =>
      request<VoteHemicycleLayout>(`/votes/${id}/hemicycle`, {
        revalidate: AGG_REVALIDATE,
      }),
  },
};
