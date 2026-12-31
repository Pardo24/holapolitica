"""Pydantic schemas for API request/response models.

These define the public shape of data returned by the API. They are intentionally
separate from SQLAlchemy models so we can evolve them independently and never
leak internal columns by accident.
"""

from datetime import date, datetime

from pydantic import BaseModel, ConfigDict, EmailStr, Field, computed_field

from app.models import (
    ChamberLevel,
    InitiativeStatus,
    InitiativeType,
    LegislatureStatus,
    ScheduledSessionStatus,
    VoteChoice,
    VoteResult,
)
from app.services.vote_stage import vote_stage

# ---------------------------------------------------------------------------
# Common
# ---------------------------------------------------------------------------


class PaginatedResponse(BaseModel):
    """Generic paginated response envelope."""

    total: int
    page: int
    page_size: int
    items: list[object]  # Subclasses should narrow this with the proper item type


# ---------------------------------------------------------------------------
# Chambers
# ---------------------------------------------------------------------------


class ChamberRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    slug: str
    name_ca: str
    name_es: str
    name_en: str
    country: str
    region: str | None = None
    level: ChamberLevel
    website: str | None = None


# ---------------------------------------------------------------------------
# Legislatures
# ---------------------------------------------------------------------------


class LegislatureRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    chamber_id: int
    number: str
    name_ca: str
    name_es: str
    name_en: str
    start_date: date
    end_date: date | None = None
    status: LegislatureStatus
    # Plenary votes recorded so far. A legislature just constituted has
    # none for weeks (XVI: 23 Dec 2026 to its first plenary in January);
    # the site shows the previous one's record meanwhile.
    vote_count: int = 0


# ---------------------------------------------------------------------------
# Persons and mandates
# ---------------------------------------------------------------------------


class PersonRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    full_name: str
    given_names: str | None = None
    family_names: str | None = None
    gender: str | None = None
    birth_year: int | None = None
    photo_url: str | None = None
    biography_url: str | None = None
    # Current parliamentary group (group with an open membership for this
    # person's most recent mandate). Resolved at API time, not stored.
    current_group_slug: str | None = None
    current_group_short: str | None = None
    current_group_color: str | None = None
    current_constituency: str | None = None
    # Public role that modifies expected voting behaviour. Frontend uses
    # role_kind to decide whether to surface a caveat next to attendance
    # / cohesion metrics. See Person model docstring for buckets.
    role_title: str | None = None
    role_kind: str | None = None
    # Free-text biography paragraph and committee/role assignments,
    # scraped from the Congreso ficha page. ``bio_text`` is multi-line
    # plain text (paragraph breaks as ``\n\n``); ``commissions`` is a
    # list of verbatim source strings. Both NULL when the ficha hasn't
    # been scraped yet — frontend hides the section in that case.
    bio_text: str | None = None
    commissions: list[str] | None = None
    # Wikidata enrichment (best-effort, populated by background
    # worker). NULL when the matcher couldn't find a confident pair.
    # ``wikidata_qid`` is the durable Q-id; the three localised
    # Wikipedia URLs let the frontend deep-link to the visitor's
    # language without an additional client-side lookup.
    wikidata_qid: str | None = None
    wikipedia_url_ca: str | None = None
    wikipedia_url_es: str | None = None
    wikipedia_url_en: str | None = None
    wikipedia_summary_ca: str | None = None
    wikipedia_summary_es: str | None = None
    wikipedia_summary_en: str | None = None
    education: str | None = None
    profession: str | None = None


class MandateRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    person_id: int
    chamber_id: int
    legislature_id: int
    start_date: date
    end_date: date | None = None
    constituency: str | None = None
    electoral_list_party: str | None = None


class MandateWithPerson(MandateRead):
    person: PersonRead


# ---------------------------------------------------------------------------
# Parliamentary groups
# ---------------------------------------------------------------------------


class ParliamentaryGroupRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    legislature_id: int
    slug: str
    name_short: str
    name_long: str
    color_hex: str | None = None
    # Optional URL to an official group logo. NULL in production today —
    # see migration ``0019_group_logo_url`` for the licensing rationale.
    # When present, the frontend's :file:`GroupBadge` / :file:`GroupChip`
    # render the image in place of the colored abbreviation disc.
    logo_url: str | None = None


# ---------------------------------------------------------------------------
# Topics
# ---------------------------------------------------------------------------


class TopicRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    slug: str
    name_ca: str
    name_es: str
    name_en: str
    color_hex: str | None = None
    icon: str | None = None
    # 'theme' (the editorial 17-topic taxonomy) or 'sdg' (the 17 UN
    # Sustainable Development Goals). See ``app.models.Topic.kind``.
    kind: str = "theme"
    description_ca: str | None = None
    description_es: str | None = None
    description_en: str | None = None


class TopicNewsRead(BaseModel):
    """One Google News press mention for a topic, normalised for the API."""

    model_config = ConfigDict(from_attributes=True)

    title: str
    url: str
    source: str
    published_at: datetime | None = None


class ElectionNewsRead(TopicNewsRead):
    """One article on the 29-N election, with the parties its headline names."""

    parties: list[str] = []


# ---------------------------------------------------------------------------
# Initiatives
# ---------------------------------------------------------------------------


class InitiativeRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    chamber_id: int
    legislature_id: int
    type: InitiativeType
    official_id: str
    title_original: str
    title_ca: str | None = None
    title_es: str | None = None
    title_en: str | None = None
    summary: str | None = None
    # ``object_text`` is the bill's own "Exposición de motivos" prose,
    # extracted from the BOCG PDF — distinct from the LLM-generated
    # ``plain_summary_*`` fields. May be long; the frontend collapses it.
    object_text: str | None = None
    status: InitiativeStatus
    submitted_at: date | None = None
    submitted_by: str | None = None
    source_url: str | None = None
    # The one-line headline. NULL for rows generated before the field
    # existed; clients fall back to deriving one from the summary.
    plain_title_ca: str | None = None
    plain_title_es: str | None = None
    plain_summary_ca: str | None = None
    plain_summary_es: str | None = None
    plain_summary_provider: str | None = None
    plain_summary_generated_at: datetime | None = None
    # LLM-extracted audiences: {"ca": [...], "es": [...]} short tags of
    # who the initiative directly affects. NULL until the extraction
    # job has run; empty lists when no concrete audience was named.
    affected_audiences: dict[str, list[str]] | None = None
    # What the bill's text says (concrete measures with their article) and
    # what it changes (symmetric tags with the passage behind each). NULL
    # until the text analysis has run; see app/services/law_text.py.
    text_points: dict[str, list[dict[str, str | None]]] | None = None
    change_tags: list[str] | None = None
    change_evidence: dict[str, dict[str, str]] | None = None
    text_analysis_source: str | None = None
    text_analysis_provider: str | None = None
    text_analysis_generated_at: datetime | None = None
    # Everyday situations the law touches directly, each with what the
    # text establishes for it; see app/services/law_profiles.py.
    profile_effects: dict[str, dict[str, str]] | None = None
    # Boletín Oficial del Estado reference — populated by the worker
    # ``enrich_initiatives_boe`` for approved initiatives that have
    # been formally published as law. NULL otherwise. ``boe_id`` is
    # the human-readable BOE-A-YYYY-NNNNN string; ``boe_url`` is the
    # deep link the frontend renders.
    boe_id: str | None = None
    boe_url: str | None = None
    boe_entry_in_force: date | None = None
    boe_title: str | None = None
    boe_published_on: date | None = None
    validation_outcome: str | None = None
    validation_on: date | None = None


class StageGroup(BaseModel):
    """A group that signed the amendment a vote decided."""

    slug: str
    name_short: str
    color_hex: str | None = None


class InitiativeVoteSummary(BaseModel):
    """Compact vote row attached to the initiative detail response.

    The dedicated /initiatives/{id} page needs to surface "the vote" without
    forcing a second round-trip through the votes search endpoint, which
    indexes title/description text rather than the foreign key.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    voted_at: datetime
    result: VoteResult
    ayes: int
    noes: int
    abstentions: int
    absent: int
    approved_by_assent: bool = False
    # What this particular vote decided. A law is voted several times (the
    # amendments, the whole text, the Senate's changes) and the page has to
    # say which is which; without these the chain was a list of dates.
    title: str | None = None
    description: str | None = None
    plain_title_ca: str | None = None
    plain_title_es: str | None = None
    # Which part of the law it decided: a group's amendment, the final text…
    # (verbatim from the XML; ``stage`` is derived, see vote_stage.py).
    subgroup_title: str | None = None
    subgroup_text: str | None = None
    # The groups that signed the amendment, when ``stage`` is one.
    stage_groups: list[StageGroup] = []

    @computed_field  # type: ignore[prop-decorator]
    @property
    def stage(self) -> str | None:
        return vote_stage(self.title, self.description, self.subgroup_title, self.subgroup_text)


class InitiativeTopicSlug(BaseModel):
    """Minimal topic descriptor for the initiative detail page."""

    model_config = ConfigDict(from_attributes=True)

    slug: str
    name_ca: str
    name_es: str | None = None
    name_en: str | None = None
    color_hex: str | None = None
    icon: str | None = None
    kind: str = "theme"


class DebateQuoteRead(BaseModel):
    """A group's verbatim passage from the plenary debate on a voted item."""

    group_slug: str
    group_short: str
    group_color: str | None = None
    speaker_name: str
    quote: str
    debate_date: date
    dscd_ref: str
    page: int
    source_url: str


class InitiativeDetail(InitiativeRead):
    """Extended initiative payload for the detail page.

    Adds the related votes (so the page can show "the vote, if it happened"
    inline) and topic classifications (used both as breadcrumbs and as the
    seed for the "similar initiatives" section).
    """

    votes: list[InitiativeVoteSummary] = []
    topics: list[InitiativeTopicSlug] = []
    # A decree-law and the bill it became, pointed at each other: kind
    # "from_decree" | "as_bill", id, official_id, label.
    decree_link: dict[str, object] | None = None
    # The same proposal tabled again (same plain title): id, type, status,
    # verdict, official_id, submitted_at. See api/initiatives.py.
    same_title: list[dict[str, object]] = []
    # From the debate behind the latest vote. One passage per group, each
    # speaker's in the Mixed Group. See app/ingest/congreso/debate_quotes.py.
    debate_quotes: list[DebateQuoteRead] = []


# ---------------------------------------------------------------------------
# Votes
# ---------------------------------------------------------------------------


class VoteProposerGroup(BaseModel):
    """One of the groups that tabled a text together."""

    slug: str
    name_short: str
    color_hex: str | None = None


class VoteRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    session_id: int
    initiative_id: int | None = None
    # Procedural type of the linked initiative (proyecto_ley,
    # proposicion_no_ley, mocion, …). Lets the frontend show a type chip
    # on vote rows so a reader can tell a binding bill from a non-binding
    # motion at a glance. NULL when the vote has no linked initiative.
    initiative_type: InitiativeType | None = None
    sequence_in_session: int | None = None
    title: str
    description: str | None = None
    # See InitiativeVoteSummary: which part of the law this vote decided.
    subgroup_title: str | None = None
    subgroup_text: str | None = None
    stage_groups: list[StageGroup] = []
    voted_at: datetime
    result: VoteResult
    ayes: int
    noes: int
    abstentions: int
    absent: int
    source_url: str | None = None
    expediente_raw: str | None = None
    graphic_url: str | None = None
    # Group that proposed/registered this vote, derived from ``description``
    # ("Proposición no de Ley del Grupo Parlamentario X, …") or from the
    # linked Initiative.submitted_by. Populated by
    # ``app.services.proposing_group``; null when no single group can be
    # reliably extracted (government bills, multi-group co-signed bills).
    proposing_group_slug: str | None = None
    proposing_group_short: str | None = None
    proposing_group_color: str | None = None
    proposed_by_government: bool = False
    # Who tabled it, as the Congress writes it, when that is neither one
    # group nor the Government: the Senate, a regional parliament, several
    # groups, a list of deputies.
    proposer_text: str | None = None
    # Several groups that tabled it together, in the order the Congress
    # lists them; then ``proposer_text`` is empty.
    proposer_groups: list[VoteProposerGroup] = []
    # True when approved by assent (acclamation): no roll-call, no tally.
    # The frontend renders a dedicated label instead of a 0-0-0 count.
    approved_by_assent: bool = False
    # Plain-language summary, pulled from the linked Initiative when one
    # exists, per locale. NULL when the vote isn't initiative-linked yet,
    # or when the generator declined / hasn't run for that locale.
    plain_title_ca: str | None = None
    plain_title_es: str | None = None
    plain_summary_ca: str | None = None
    plain_summary_es: str | None = None
    plain_summary_provider: str | None = None
    # Topics attached to the linked Initiative (when one exists and has
    # been classified). Empty list when the vote has no initiative,
    # the initiative hasn't been classified yet, or the classifier
    # declined. The list_votes handler populates this in a single bulk
    # JOIN, so it costs one extra query per page, not N+1.
    topics: list[InitiativeTopicSlug] = []
    # "Com t'afecta", from the linked initiative: what its text establishes
    # for each everyday situation. Shown on every vote card of a law.
    profile_effects: dict[str, dict[str, str]] | None = None
    # From the debate behind this vote; only the detail endpoint fills it.
    debate_quotes: list[DebateQuoteRead] = []

    @computed_field  # type: ignore[prop-decorator]
    @property
    def stage(self) -> str | None:
        return vote_stage(self.title, self.description, self.subgroup_title, self.subgroup_text)


class VoteRecordRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    vote_id: int
    mandate_id: int
    choice: VoteChoice
    group_id_at_time: int | None = None


# ---------------------------------------------------------------------------
# Subscriptions
# ---------------------------------------------------------------------------


class NewsletterSubscriptionCreate(BaseModel):
    email: EmailStr
    language: str = Field(default="ca", pattern="^(ca|es|en)$")


class AlertSubscriptionCreate(BaseModel):
    email: EmailStr
    target_type: str = Field(pattern="^(topic|person|group)$")
    target_id: int
    language: str = Field(default="ca", pattern="^(ca|es|en)$")


class SubscriptionConfirmation(BaseModel):
    """Returned after a successful subscription request."""

    message: str
    requires_confirmation: bool = True


# ---------------------------------------------------------------------------
# Scheduled (upcoming) sessions and agenda items
# ---------------------------------------------------------------------------


class ScheduledAgendaItemRead(BaseModel):
    """One numbered item in an upcoming session's orden del día.

    Faithful, factual copy of the source PDF — no editorial framing, no
    auto-classification at this stage. Topics will join later via the
    standard classifier on the linked ``Initiative`` once a vote materialises.
    """

    model_config = ConfigDict(from_attributes=True)

    id: int
    position: int
    section: str
    kind: str
    proposing_group: str | None = None
    subject: str
    official_id: str | None = None
    target_minister: str | None = None
    last_seen_at: datetime


class ScheduledSessionRead(BaseModel):
    """An upcoming / planned plenary session."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    chamber_id: int
    legislature_id: int
    session_number: int
    date: date
    pdf_url: str | None = None
    status: ScheduledSessionStatus
    fetched_at: datetime | None = None
    last_seen_at: datetime
    items: list[ScheduledAgendaItemRead] = []
