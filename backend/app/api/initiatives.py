"""API endpoints for individual initiatives.

The bulk ``/dump/initiatives`` endpoint already exposes the full
dataset for journalists and researchers. This router adds the
single-row reader the public frontend needs to render the rich
"Exposición de motivos" prose on the vote-detail page when a vote
links to an initiative.

Aggregate listings (by topic, by group, by status) live elsewhere —
in :mod:`app.api.topics` and :mod:`app.api.stats` — to keep each
router's responsibility narrow.
"""

import json
import re
from collections import Counter, defaultdict
from collections.abc import Sequence
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import ColumnElement, String, and_, case, desc, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_session
from app.models import (
    Initiative,
    InitiativeStatus,
    InitiativeTopic,
    InitiativeType,
    Legislature,
    ParliamentaryGroup,
    Topic,
    Vote,
    VoteChoice,
    VoteRecord,
)
from app.schemas import (
    InitiativeDetail,
    InitiativeRead,
    InitiativeTopicSlug,
    InitiativeVoteSummary,
)
from app.services.affected import normalise_audience_tag
from app.services.cache import cached, cached_endpoint
from app.services.debate_quotes import load_debate_quotes
from app.services.law_profiles import PROFILES
from app.services.law_text import CHANGE_TAGS
from app.services.vote_stage import (
    is_amendment_sql,
    latest_first,
    stage_groups_for,
    vote_stage,
)

router = APIRouter(prefix="/initiatives", tags=["initiatives"])

# Initiative types that CREATE LAW (binding). Mirrors the frontend's
# ``LAW_TYPE_BINDING`` in frontend/lib/lawTypes.ts — kept in sync by hand.
# These are the initiatives that actually change the law; the rest
# (PNL / Moció / Interpel·lació) are positions, surfaced as a secondary lens.
_LAW_TYPES: tuple[InitiativeType, ...] = (
    InitiativeType.PROYECTO_LEY,
    InitiativeType.PROPOSICION_LEY,
    InitiativeType.REAL_DECRETO_LEY,
)


def _split_csv(value: str | None) -> list[str]:
    """Parse a possibly-comma-separated query value into a clean slug list."""
    if value is None:
        return []
    return [token.strip() for token in value.split(",") if token.strip()]


def _vote_stage(title: str | None) -> str:
    """Where in its procedure a vote sits, from the Congreso's subject line.

    Mirrors ``voteStage`` in frontend/lib/sessionSummary.ts. Two stages
    change what the vote's result means for the INITIATIVE:

    - ``taking`` (toma en consideración): approving it only lets the bill
      start its passage. It is not a law; it is in progress.
    - ``totality`` (debate de totalidad): the vote is on amendments to the
      whole text. Rejecting them means the bill goes on; approving them
      sends it back, which ends it.
    """
    t = (title or "").strip().lower()
    if t.startswith("avocación"):
        # The plenary claims the final say on a bill its committee would
        # otherwise pass alone: a step of the procedure, approved almost
        # unanimously, never the law itself. Read as "approved" it listed
        # 11 unfinished bills as passed laws on /seguiment (Dec 2026).
        return "procedural"
    if t.startswith("toma en consideración"):
        return "taking"
    if t.startswith("debate de totalidad") or t.startswith("debates de totalidad"):
        return "totality"
    if t.startswith("convalidación o derogación"):
        return "convalidation"
    return "other"


def _initiative_verdict(stage: str, result: str | None) -> str | None:
    """What a latest vote means for its initiative.

    ``approved`` / ``rejected`` / ``tie`` when the initiative's fate was
    decided, ``None`` while it is still in progress. Reading the raw vote
    result instead put "Rejected" on bills whose amendments to the whole
    text were rejected (they go on), "Approved" on bills those amendments
    sent back (they ended), and "Approved" on bills that had only been
    admitted for consideration.
    """
    if stage == "totality":
        if result == "rejected":
            return None
        if result == "approved":
            return "rejected"
    if stage == "taking" and result == "approved":
        return None
    if stage == "procedural":
        return None
    return result


@router.get("", response_model=dict)
# Ten minutes per combination of filters, and at most two computed at once
# per worker: see cached_endpoint. The ingest jobs clear the prefix.
@cached_endpoint("initiatives:list:v1:", 600, max_concurrent=2)
async def list_initiatives(
    legislature_id: int | None = Query(None, description="Filter by legislature"),
    chamber_id: int | None = Query(None, description="Filter by chamber"),
    creates_law: bool | None = Query(
        None,
        description=(
            "True → only law-creating types (Projecte/Proposició de Llei, "
            "Reial Decret Llei). False → only non-binding positions (PNL, "
            "Moció, Interpel·lació). Omit for all. This is the 'laws' lens."
        ),
    ),
    initiative_type: InitiativeType | None = Query(
        None, description="Filter by a specific initiative type."
    ),
    status_filter: InitiativeStatus | None = Query(
        None, alias="status", description="Filter by lifecycle status."
    ),
    result: str | None = Query(
        None,
        description=(
            "Filter by the OUTCOME of the latest linked vote — what the row "
            "actually shows: 'approved', 'rejected', or 'pending' (no decisive "
            "vote yet), or a comma-separated list of them evaluated as OR. "
            "Use this, not 'status', for the laws view: the portal's imported "
            "lifecycle status is unreliable (an approved law often still reads "
            "as 'in_debate')."
        ),
    ),
    topic_slug: str | None = Query(
        None, description="Topic slug, or a comma-separated list evaluated as OR."
    ),
    proposing_group_slug: str | None = Query(
        None,
        description=(
            "Filter by the parliamentary group that proposed the initiative "
            "(resolved via its linked votes). Single slug or comma-separated "
            "list; the synthetic slug 'govern' matches Government-proposed."
        ),
    ),
    audience: str | None = Query(
        None,
        description=(
            "Filter by an affected audience tag ('inquilinos', 'autònoms'…) "
            "as extracted into ``affected_audiences``. Single tag or a "
            "comma-separated list evaluated as OR. Matching is exact on the "
            "tag and language-agnostic: the Catalan and Spanish lists are "
            "both searched, so a reader filters in their own language."
        ),
    ),
    q: str | None = Query(
        None,
        description=(
            "Full-text search across the initiative's title, summary, "
            "preamble/object text and plain-language summaries (Postgres "
            "'spanish' config, ranked by relevance; supports multi-word and "
            '"quoted phrases"). Falls back to a title substring match off '
            "Postgres."
        ),
    ),
    change: str | None = Query(
        None,
        description=(
            "What the text changes, from the analysis of the bill's own text: "
            "tax_up, tax_down, rights_expand, rights_restrict, env_strengthen, "
            "env_relax, public_more, private_more. Comma-separated, OR-ed."
        ),
    ),
    profile: str | None = Query(
        None,
        description=(
            "An everyday situation the law applies to directly ('jove', "
            "'llogater', 'autonom'...; see GET /initiatives/profiles). Only "
            "laws whose text has a measure for that situation."
        ),
    ),
    big_two: str | None = Query(
        None,
        description=(
            "How the two largest groups, PSOE (gp-socialista) and PP "
            "(gp-popular), voted on the initiative's latest vote, each by the "
            "majority of its deputies: 'agree' (same choice) or 'disagree' "
            "(different choices). Votes where either group has no majority "
            "(a tie, or carried by assent with no records) match neither."
        ),
    ),
    ids: str | None = Query(
        None,
        description=(
            "Comma-separated initiative ids. Returns those rows in the list "
            "shape (latest vote with each group's stance, topics), which is "
            "what the embeddable law card renders."
        ),
    ),
    sort: str = Query(
        "recent",
        description=(
            "'recent' (default): most recently tabled first. 'voted': most "
            "recently VOTED first. 'close': narrowest margin between ayes and "
            "noes on the latest vote first. 'voted' and 'close' keep only "
            "initiatives that have been voted; 'close' also drops votes "
            "carried by assent, which have no tally to compare."
        ),
    ),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
    session: AsyncSession = Depends(get_session),
) -> dict[str, object]:
    """List initiatives with combinable filters — the 'laws' lens.

    Powers the /lleis view. Callers pass ``creates_law=true`` to surface
    only the initiatives that actually become law and demote the non-binding
    positions (PNL / Moció) to a secondary lens. Each row carries
    ``latest_vote_result`` so the view can show a credible outcome even for
    series (e.g. Reial Decret Llei) whose imported ``status`` is unreliable.

    Order: most recent first by ``submitted_at`` (NULLs last), then id,
    unless ``sort`` asks for the latest vote's date or margin.
    """
    base_stmt = select(Initiative)
    count_stmt = select(func.count(func.distinct(Initiative.id))).select_from(Initiative)

    conditions: list[ColumnElement[bool]] = []
    # "What it changes": the tags are a JSON list of slugs; match the quoted
    # slug in the serialised column, as the audience filter does.
    change_tags = (
        [tok for tok in _split_csv(change) if tok in CHANGE_TAGS] if isinstance(change, str) else []
    )
    if change_tags:
        serialised_tags = func.cast(Initiative.change_tags, String)
        conditions.append(
            or_(*(serialised_tags.contains(f'"{tag}"', autoescape=True) for tag in change_tags))
        )
    # "What changes for you": the effects are a JSON object keyed by
    # situation; match the quoted key in the serialised column.
    if isinstance(profile, str) and profile in PROFILES:
        serialised_effects = func.cast(Initiative.profile_effects, String)
        conditions.append(serialised_effects.contains(f'"{profile}":', autoescape=True))
    wanted_ids = (
        [int(tok) for tok in _split_csv(ids) if tok.isdigit()] if isinstance(ids, str) else []
    )
    if wanted_ids:
        conditions.append(Initiative.id.in_(wanted_ids))
    if legislature_id is not None:
        conditions.append(Initiative.legislature_id == legislature_id)
    if chamber_id is not None:
        conditions.append(Initiative.chamber_id == chamber_id)
    if creates_law is True:
        conditions.append(Initiative.type.in_(_LAW_TYPES))
    elif creates_law is False:
        conditions.append(Initiative.type.not_in(_LAW_TYPES))
    if initiative_type is not None:
        conditions.append(Initiative.type == initiative_type)
    if status_filter is not None:
        conditions.append(Initiative.status == status_filter)
    # Outcome filter — by the LATEST linked vote's result, which is what the
    # row displays. Filtering on Initiative.status here would be wrong: an
    # approved law often still carries status='in_debate' from the portal, so
    # the "approved" chip would return nothing while "in debate" returns rows
    # that visibly show "Approved". We rank each initiative's votes by date and
    # match the most recent one (a bill voted in parts is judged by its final
    # vote); "pending" means no decisive vote has happened yet.
    # Several outcomes are OR-ed, like the topic and group filters: "approved
    # or rejected" is a question ("what has the chamber actually settled?")
    # and one chip at a time could not ask it.
    results = [r for r in _split_csv(result) if r in ("approved", "rejected", "pending")]
    if results:
        title_lc = func.lower(func.coalesce(Vote.title, ""))
        is_totality = or_(
            title_lc.like("debate de totalidad%"), title_lc.like("debates de totalidad%")
        )
        is_taking = title_lc.like("toma en consideraci%")
        # The SQL twin of _initiative_verdict: NULL = still in progress. The
        # vote on the Senate's changes is the law's last step: approved
        # whichever changes it keeps.
        verdict = case(
            (title_lc.like("enmiendas del senado%"), "approved"),
            (and_(is_totality, Vote.result == "rejected"), None),
            (and_(is_totality, Vote.result == "approved"), "rejected"),
            (and_(is_taking, Vote.result == "approved"), None),
            else_=func.cast(Vote.result, String),
        )
        latest_sq = (
            select(
                Vote.initiative_id.label("iid"),
                verdict.label("res"),
                func.row_number()
                .over(partition_by=Vote.initiative_id, order_by=latest_first())
                .label("rn"),
            )
            .where(Vote.initiative_id.is_not(None))
            # Amendments are votes on changes TO the law, not on the law.
            .where(~is_amendment_sql())
            .subquery()
        )
        decided = [r for r in results if r != "pending"]
        # Named apart from the audience block's `clauses` below: same name,
        # different element type, and mypy fixes it on the first assignment.
        outcome_clauses = []
        if "pending" in results:
            # In progress: never voted, or its latest vote kept it alive
            # (admitted for consideration, amendments to the whole rejected).
            outcome_clauses.append(Initiative.id.not_in(select(latest_sq.c.iid)))
            outcome_clauses.append(
                Initiative.id.in_(
                    select(latest_sq.c.iid).where(latest_sq.c.rn == 1, latest_sq.c.res.is_(None))
                )
            )
        if decided:
            outcome_clauses.append(
                Initiative.id.in_(
                    select(latest_sq.c.iid).where(latest_sq.c.rn == 1, latest_sq.c.res.in_(decided))
                )
            )
        conditions.append(or_(*outcome_clauses) if len(outcome_clauses) > 1 else outcome_clauses[0])
    # Audience filter — "show me the laws that touch me". The tags live in a
    # JSON column ({"ca": [...], "es": [...]}), and we match the quoted tag
    # against the serialised column: exact on the whole tag (the quotes stop
    # "joves" matching "joves agricultors"), language-agnostic, and portable
    # to SQLite, which the tests run on. Several tags are OR-ed, like topics.
    audience_tags = [normalise_audience_tag(tag) for tag in _split_csv(audience)]
    if audience_tags:
        serialised = func.cast(Initiative.affected_audiences, String)
        clauses = []
        for tag in audience_tags:
            # The JSON column stores non-ASCII escaped ("ciudadanía"), so
            # matching the literal accented tag silently found nothing — and
            # "ciudadanía" alone is 141 laws. json.dumps reproduces exactly
            # the stored form, quotes included; the raw form is kept as well
            # for any row written without escaping.
            clauses.append(serialised.contains(json.dumps(tag), autoescape=True))
            clauses.append(serialised.contains(f'"{tag}"', autoescape=True))
        conditions.append(or_(*clauses))
    # Full-text search. On Postgres we run the 'spanish' FTS config over the
    # title + summary + preamble (object_text) + plain-language summaries and
    # rank by relevance — so "lleis sobre X" surfaces a bill even when X only
    # appears in the body, with stemming and multi-word / "quoted phrase"
    # support. SQLite (tests) has no tsvector, so it falls back to a title
    # substring match. At ~1.5k initiatives the per-row to_tsvector is
    # instantaneous; a GIN index can be added later if the table grows.
    dialect_name = getattr(getattr(session.bind, "dialect", None), "name", "postgresql")
    fts_rank = None
    if q:
        if dialect_name == "postgresql":
            search_doc = func.concat_ws(
                " ",
                Initiative.title_original,
                Initiative.summary,
                Initiative.object_text,
                Initiative.plain_summary_es,
                Initiative.plain_summary_ca,
            )
            tsv = func.to_tsvector("spanish", search_doc)
            tsq = func.websearch_to_tsquery("spanish", q)
            conditions.append(tsv.op("@@")(tsq))
            fts_rank = func.ts_rank(tsv, tsq)
        else:
            conditions.append(Initiative.title_original.ilike(f"%{q}%"))

    topic_slugs = _split_csv(topic_slug)
    if topic_slugs:
        base_stmt = base_stmt.join(
            InitiativeTopic, InitiativeTopic.initiative_id == Initiative.id
        ).join(Topic, Topic.id == InitiativeTopic.topic_id)
        count_stmt = count_stmt.join(
            InitiativeTopic, InitiativeTopic.initiative_id == Initiative.id
        ).join(Topic, Topic.id == InitiativeTopic.topic_id)
        conditions.append(Topic.slug.in_(topic_slugs))

    # Proposing-group filter: who SUBMITTED the initiative, read from its
    # submitted_by text (the group's long name in it, co-signers included,
    # the same match as /stats and the games; "Gobierno" for the
    # Government). It used to go through the linked votes' proposer, but a
    # group's amendment to the whole text of a Government bill is a vote
    # that group "proposed", so filtering by VOX listed Government bills.
    # Votes stay the fallback for an initiative with no submitted_by.
    # IN-subqueries and ORs, never a JOIN, so rows can't duplicate and
    # break pagination.
    group_slugs = _split_csv(proposing_group_slug)
    if group_slugs:
        wants_government = "govern" in group_slugs
        real_group_slugs = [s for s in group_slugs if s != "govern"]
        by_text: list[Any] = []
        by_vote: list[Any] = []
        if wants_government:
            by_text.append(Initiative.submitted_by.ilike("Gobierno%"))
            by_vote.append(Vote.proposed_by_government.is_(True))
        if real_group_slugs:
            names = (
                (
                    await session.execute(
                        select(ParliamentaryGroup.name_long)
                        .where(ParliamentaryGroup.slug.in_(real_group_slugs))
                        .distinct()
                    )
                )
                .scalars()
                .all()
            )
            by_text.extend(Initiative.submitted_by.ilike(f"%{n}%") for n in names if n)
            gid_subq = select(ParliamentaryGroup.id).where(
                ParliamentaryGroup.slug.in_(real_group_slugs)
            )
            by_vote.append(Vote.proposing_group_id.in_(gid_subq))
        proposer: list[Any] = []
        if by_text:
            proposer.append(or_(*by_text))
        if by_vote:
            vote_subq = select(Vote.initiative_id).where(
                and_(Vote.initiative_id.is_not(None), or_(*by_vote))
            )
            proposer.append(
                and_(
                    or_(Initiative.submitted_by.is_(None), Initiative.submitted_by == ""),
                    Initiative.id.in_(vote_subq),
                )
            )
        if proposer:
            conditions.append(or_(*proposer))

    if big_two in ("agree", "disagree"):
        conditions.append(_big_two_clause(agree=big_two == "agree"))

    # Orderings by the latest vote. Joined against a one-row-per-initiative
    # subquery (rn == 1), so the join can't duplicate rows, and it doubles
    # as the "has been voted" filter these orderings imply.
    sort_mode = sort if sort in ("voted", "close") else "recent"
    vote_order: list[Any] = []
    if sort_mode != "recent":
        last_vote = (
            select(
                Vote.initiative_id.label("iid"),
                Vote.voted_at.label("voted_at"),
                Vote.ayes.label("ayes"),
                Vote.noes.label("noes"),
                Vote.approved_by_assent.label("by_assent"),
                func.row_number()
                .over(partition_by=Vote.initiative_id, order_by=latest_first())
                .label("rn"),
            )
            .where(Vote.initiative_id.is_not(None))
            .where(~is_amendment_sql())
            .subquery()
        )
        on_last = and_(last_vote.c.iid == Initiative.id, last_vote.c.rn == 1)
        base_stmt = base_stmt.join(last_vote, on_last)
        count_stmt = count_stmt.join(last_vote, on_last)
        if sort_mode == "close":
            # A vote carried by assent has no tally; "close" would put it
            # first with a margin of 0, which is the opposite of true.
            conditions.append(last_vote.c.by_assent.is_not(True))
            conditions.append((last_vote.c.ayes + last_vote.c.noes) > 0)
            vote_order = [
                func.abs(last_vote.c.ayes - last_vote.c.noes).asc(),
                last_vote.c.voted_at.desc(),
            ]
        else:
            vote_order = [last_vote.c.voted_at.desc()]

    if conditions:
        base_stmt = base_stmt.where(and_(*conditions))
        count_stmt = count_stmt.where(and_(*conditions))

    total = (await session.execute(count_stmt)).scalar_one()
    # When searching, order by relevance first; otherwise most-recent first.
    recency = (Initiative.submitted_at.desc().nullslast(), Initiative.id.desc())
    # An explicit sort is the reader's question and wins over relevance;
    # relevance then breaks its ties.
    rank = [fts_rank.desc()] if fts_rank is not None else []
    base_ordered = base_stmt.order_by(*vote_order, *rank, *recency)
    stmt = base_ordered.offset((page - 1) * page_size).limit(page_size)
    items = list((await session.execute(stmt)).scalars().unique().all())

    item_ids = [i.id for i in items]
    latest_vote_by_initiative = await _load_latest_vote(session, item_ids)
    topics_by_initiative = await _load_topics_by_initiative(session, item_ids)
    decree_links = await _load_decree_links(session, items)
    same_title = await _load_same_title(session, items)
    if not ids:
        items = _one_card_per_proposal(items, latest_vote_by_initiative, decree_links)

    return {
        "total": total,
        "page": page,
        "page_size": page_size,
        "items": [
            {
                **InitiativeRead.model_validate(i).model_dump(mode="json"),
                # The initiative's verdict from its latest vote, not the
                # vote's raw result (see _initiative_verdict). None while
                # the initiative is still in progress.
                "latest_vote_result": (latest_vote_by_initiative.get(i.id) or {}).get("verdict"),
                # The whole decisive vote, so a list row can show who voted
                # what without opening the initiative. None until it is voted.
                "latest_vote": latest_vote_by_initiative.get(i.id),
                "topics": [
                    InitiativeTopicSlug.model_validate(tp).model_dump(mode="json")
                    for tp in topics_by_initiative.get(i.id, [])
                ],
                "decree_link": decree_links.get(i.id),
                # The decree-law/bill pair is told by decree_link already.
                "same_title": [
                    s
                    for s in same_title.get(i.id, [])
                    if s["id"] != (decree_links.get(i.id) or {}).get("id")
                ],
            }
            for i in items
        ],
    }


# How far along an initiative got, to pick which of several presentations of
# one proposal leads its card: decided by a vote, then in progress, then
# merely tabled, then closed without a decision.
_STATUS_RANK = {"approved": 3, "rejected": 3, "in_debate": 2, "submitted": 1}


def _proposal_rank(item: Initiative, verdict: str | None) -> tuple[int, str]:
    rank = 3 if verdict in ("approved", "rejected") else _STATUS_RANK.get(str(item.status), 0)
    return (rank, item.submitted_at.isoformat() if item.submitted_at else "")


def _one_card_per_proposal(
    items: list[Initiative],
    latest: dict[int, dict[str, Any]],
    decree_links: dict[int, dict[str, object]],
) -> list[Initiative]:
    """One card per proposal on a page.

    The same proposal is often tabled more than once: withdrawn and filed
    again, re-registered after it lapsed, filed by two groups, or a decree-
    law and the bill it became. Listed side by side they read as duplicates
    with contradictory outcomes ("Retirada", "En tràmit", "Caducada" under
    one title). The furthest-along one keeps the card; the others are named
    on it (``same_title`` / ``decree_link``), so nothing disappears.
    """
    parent = {i.id: i.id for i in items}

    def find(x: int) -> int:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a: int, b: int) -> None:
        if a in parent and b in parent:
            parent[find(a)] = find(b)

    by_title: dict[str, int] = {}
    for i in items:
        if i.plain_title_ca:
            if i.plain_title_ca in by_title:
                union(i.id, by_title[i.plain_title_ca])
            else:
                by_title[i.plain_title_ca] = i.id
        linked = (decree_links.get(i.id) or {}).get("id")
        if isinstance(linked, int):
            union(i.id, linked)

    best: dict[int, Initiative] = {}
    for i in items:
        root = find(i.id)
        verdict = (latest.get(i.id) or {}).get("verdict")
        current = best.get(root)
        if current is None or _proposal_rank(i, verdict) > _proposal_rank(
            current, (latest.get(current.id) or {}).get("verdict")
        ):
            best[root] = i
    keep = {i.id for i in best.values()}
    return [i for i in items if i.id in keep]


async def _load_same_title(
    session: AsyncSession, items: Sequence[Initiative]
) -> dict[int, list[dict[str, Any]]]:
    """Other initiatives with the same plain title: the same proposal
    tabled again (see ``_one_card_per_proposal``). Per initiative id, a list
    of ``{id, type, status, verdict, official_id, submitted_at}``, oldest
    first; ``verdict`` is the outcome of its decisive vote, if any."""
    titles = {i.plain_title_ca for i in items if i.plain_title_ca}
    if not titles:
        return {}
    rows = (
        await session.execute(
            select(
                Initiative.id,
                Initiative.plain_title_ca,
                Initiative.type,
                Initiative.status,
                Initiative.official_id,
                Initiative.submitted_at,
            ).where(Initiative.plain_title_ca.in_(titles))
        )
    ).all()
    groups: dict[str, list[Any]] = {}
    for r in rows:
        groups.setdefault(r[1], []).append(r)
    if not any(len(g) > 1 for g in groups.values()):
        return {}
    sibling_ids = [r[0] for g in groups.values() if len(g) > 1 for r in g]
    verdicts = await _load_latest_vote(session, sibling_ids)
    out: dict[int, list[dict[str, Any]]] = {}
    for i in items:
        group = groups.get(i.plain_title_ca or "", [])
        others = sorted(
            (r for r in group if r[0] != i.id),
            key=lambda r: (r[5].isoformat() if r[5] else "", r[0]),
        )
        if others:
            out[i.id] = [
                {
                    "id": r[0],
                    "type": str(r[2]),
                    "status": str(r[3]),
                    "verdict": (verdicts.get(r[0]) or {}).get("verdict"),
                    "official_id": r[4],
                    "submitted_at": r[5].isoformat() if r[5] else None,
                }
                for r in others
            ]
    return out


_FROM_DECREE_RE = re.compile(r"procedente del real decreto-ley (\d+)/(\d{4})", re.IGNORECASE)
_DECREE_RE = re.compile(r"^\s*real decreto-ley (\d+)/(\d{4})\b", re.IGNORECASE)


async def _load_decree_links(
    session: AsyncSession, items: Sequence[Initiative]
) -> dict[int, dict[str, object]]:
    """A decree-law and the bill it became, pointed at each other.

    After the Congress validates a Real Decreto-ley it can also process it
    as a bill ("procedente del Real Decreto-ley 14/2026"), so the groups
    can amend it. Two real initiatives, one law: the decree already in
    force, the bill still in progress. Shown side by side with no link, a
    reader took them for a duplicate with contradictory outcomes.

    Returns, per initiative id, ``{"kind": "from_decree" | "as_bill",
    "id", "official_id", "label"}``.
    """
    out: dict[int, dict[str, object]] = {}
    wanted: list[tuple[int, str, str]] = []  # (item id, kind, number/year)
    for it in items:
        title = it.title_original or ""
        if (m := _FROM_DECREE_RE.search(title)) is not None:
            wanted.append((it.id, "from_decree", f"{m.group(1)}/{m.group(2)}"))
        elif it.type == InitiativeType.REAL_DECRETO_LEY and (m := _DECREE_RE.match(title)):
            wanted.append((it.id, "as_bill", f"{m.group(1)}/{m.group(2)}"))
    for item_id, kind, number in wanted:
        if kind == "from_decree":
            stmt = select(Initiative.id, Initiative.official_id).where(
                Initiative.type == InitiativeType.REAL_DECRETO_LEY,
                Initiative.title_original.ilike(f"Real Decreto-ley {number},%"),
            )
        else:
            stmt = select(Initiative.id, Initiative.official_id).where(
                Initiative.type == InitiativeType.PROYECTO_LEY,
                Initiative.title_original.ilike(f"%procedente del Real Decreto-ley {number},%"),
            )
        row = (await session.execute(stmt.limit(1))).first()
        if row is not None:
            out[item_id] = {
                "kind": kind,
                "id": row[0],
                "official_id": row[1],
                "label": f"Real Decreto-ley {number}",
            }
    return out


async def _load_topics_by_initiative(
    session: AsyncSession, initiative_ids: list[int]
) -> dict[int, list[Topic]]:
    """Bulk-load topic rows per initiative id (empty list when unclassified).

    One indexed query; mirrors the loader on the votes list so list rows can
    show topic chips without an N+1.
    """
    if not initiative_ids:
        return {}
    rows = (
        await session.execute(
            select(InitiativeTopic.initiative_id, Topic)
            .join(Topic, Topic.id == InitiativeTopic.topic_id)
            .where(InitiativeTopic.initiative_id.in_(initiative_ids))
            # Editorial themes only. The SDG taxonomy has no page of its own
            # (``/agenda-2030`` redirects to ``/topics``), so an SDG chip was
            # a label with nowhere to go, and it sat next to the theme that
            # says the same thing: "Educación de calidad" beside "Educación".
            # The rows stay in the database for when that lens ships.
            .where(Topic.kind == "theme")
        )
    ).all()
    by_id: dict[int, list[Topic]] = {iid: [] for iid in initiative_ids}
    for initiative_id, topic in rows:
        by_id.setdefault(initiative_id, []).append(topic)
    return by_id


# The two groups the "do the big two agree?" filter compares. Groups are
# stored once per legislature; the slug is the same in every term.
_BIG_TWO: tuple[str, str] = ("gp-socialista", "gp-popular")


def _group_majority_sq(slug: str, vote_ids: Any) -> Any:
    """``(vote_id, choice)`` for every vote in ``vote_ids`` (a subquery) on
    which the group ``slug`` had one majority stance (aye, no or abstention).
    A tie at the top is no majority, as in app/services/group_majority.py."""
    tally = (
        select(
            VoteRecord.vote_id.label("vote_id"),
            func.cast(VoteRecord.choice, String).label("choice"),
            func.count().label("n"),
        )
        .join(ParliamentaryGroup, ParliamentaryGroup.id == VoteRecord.group_id_at_time)
        .where(ParliamentaryGroup.slug == slug)
        .where(VoteRecord.vote_id.in_(vote_ids))
        .where(VoteRecord.choice.in_(_STANCES))
        .group_by(VoteRecord.vote_id, VoteRecord.choice)
        .subquery()
    )
    ranked = select(
        tally.c.vote_id,
        tally.c.choice,
        func.rank().over(partition_by=tally.c.vote_id, order_by=tally.c.n.desc()).label("rk"),
    ).subquery()
    return (
        select(ranked.c.vote_id.label("vote_id"), func.min(ranked.c.choice).label("choice"))
        .where(ranked.c.rk == 1)
        .group_by(ranked.c.vote_id)
        .having(func.count() == 1)
        .subquery()
    )


def _big_two_clause(*, agree: bool) -> ColumnElement[bool]:
    """Initiatives whose latest vote (amendments aside, as the outcome
    filter) had PSOE and PP on the same side, or on different sides."""
    last = (
        select(
            Vote.initiative_id.label("iid"),
            Vote.id.label("vote_id"),
            func.row_number()
            .over(partition_by=Vote.initiative_id, order_by=latest_first())
            .label("rn"),
        )
        .where(Vote.initiative_id.is_not(None))
        .where(~is_amendment_sql())
        .subquery()
    )
    # Only the laws' latest votes are tallied, not every vote on record.
    latest_ids = select(last.c.vote_id).where(last.c.rn == 1)
    a = _group_majority_sq(_BIG_TWO[0], latest_ids)
    b = _group_majority_sq(_BIG_TWO[1], latest_ids)
    same = a.c.choice == b.c.choice
    return Initiative.id.in_(
        select(last.c.iid)
        .join(a, a.c.vote_id == last.c.vote_id)
        .join(b, b.c.vote_id == last.c.vote_id)
        .where(last.c.rn == 1, same if agree else ~same)
    )


# The three stances that are a POSITION. Absent / no-record are not, so a
# group that only failed to show up has no stance to report.
_STANCES: tuple[VoteChoice, ...] = (VoteChoice.AYE, VoteChoice.NO, VoteChoice.ABSTENTION)


async def _load_latest_vote(
    session: AsyncSession, initiative_ids: list[int]
) -> dict[int, dict[str, Any]]:
    """Map each initiative id to the vote that decided it, else its most
    recent linked vote: the tally AND how each parliamentary group voted.

    A law's deciding vote is its vote on the whole text or on the committee
    report. The Senate's amendments come back to Congress weeks later, one
    vote each, and the last of those was shown as "the" vote of the law: a
    171-175 under "approved" for a law passed 179-33 (Dec 2026). Without a
    vote on the whole (a committee with full powers, older data) the
    latest vote stands, as before.

    Two bulk queries for the whole page (the votes, then their records), so
    the laws list can show who voted what on every card without a request
    per row. Empty when an initiative has no linked vote yet, which is the
    case for roughly 3 in 5 law-creating initiatives (still in progress).
    """
    if not initiative_ids:
        return {}
    rows = (
        await session.execute(
            select(
                Vote.id,
                Vote.initiative_id,
                Vote.result,
                Vote.title,
                Vote.voted_at,
                Vote.ayes,
                Vote.noes,
                Vote.abstentions,
                Vote.absent,
                Vote.approved_by_assent,
                Vote.description,
                Vote.subgroup_title,
                Vote.subgroup_text,
            ).where(Vote.initiative_id.in_(initiative_ids))
            # Every vote of a sitting carries the same noon timestamp, so the
            # order within the day is the session's own: sequence, then id.
            # Ordering by the date alone picked an arbitrary vote of the day,
            # often an amendment, as "the" vote of the law.
            .order_by(*latest_first())
        )
    ).all()

    latest: dict[int, dict[str, Any]] = {}
    chosen: dict[int, Any] = {}
    newest_any: dict[int, Any] = {}
    deciding: dict[int, Any] = {}
    for row in rows:
        initiative_id = row[1]
        if initiative_id is None:
            continue
        newest_any.setdefault(initiative_id, row)
        if vote_stage(row[3], row[10], row[11], row[12]) in ("whole", "final"):
            deciding.setdefault(initiative_id, row)
        if initiative_id in chosen:
            continue
        # A group's amendment is a vote on a change TO the law, not on the
        # law: its result says nothing about how the law ended. Skip them,
        # unless they are all the law has (then the latest one stands).
        if vote_stage(row[3], row[10], row[11], row[12]) == "amendment":
            continue
        # Nor are the plenary claiming a bill (avocación) or a decree-law
        # being sent on as a bill (tramitación como proyecto de ley): the
        # second one's result was read as the decree's convalidation.
        if _vote_stage(row[3]) == "procedural" or (
            vote_stage(row[3], row[10], row[11], row[12]) == "as_bill"
        ):
            continue
        chosen[initiative_id] = row
    for initiative_id, row in newest_any.items():
        chosen.setdefault(initiative_id, row)
    chosen.update(deciding)
    picked = list(chosen.values())

    for (
        vote_id,
        initiative_id,
        result,
        title,
        voted_at,
        ayes,
        noes,
        abst,
        absent,
        by_assent,
        description,
        subgroup_title,
        subgroup_text,
    ) in picked:
        stage = _vote_stage(title)
        raw = str(result) if result is not None else None
        # The Congress's vote on the Senate's changes is the law's last step:
        # whichever changes it keeps, the law is approved.
        if vote_stage(title, description, subgroup_title, subgroup_text) == "senate_amendment":
            raw = "approved"
        latest[initiative_id] = {
            # The procedural stage of this vote, so a card can say what
            # was voted ("amendments to the whole text") next to a verdict
            # that is not the vote's own result.
            "stage": stage,
            # What it means for the initiative; None = still in progress.
            "verdict": _initiative_verdict(stage, raw),
            "vote_id": vote_id,
            # ``VoteResult`` is a StrEnum, so the row value is already a
            # plain string; ``str(...)`` normalises it for the JSON body.
            "result": str(result) if result is not None else None,
            "voted_at": voted_at.isoformat() if voted_at is not None else None,
            "ayes": ayes,
            "noes": noes,
            "abstentions": abst,
            "absent": absent,
            "approved_by_assent": by_assent,
            "groups": [],
        }

    stances = await _load_group_stances(session, [v["vote_id"] for v in latest.values()])
    for payload in latest.values():
        payload["groups"] = stances.get(int(payload["vote_id"]), [])
    return latest


async def _load_group_stances(
    session: AsyncSession, vote_ids: list[int]
) -> dict[int, list[dict[str, Any]]]:
    """Each group's majority stance on each vote, biggest delegation first.

    Same aggregation as the alignment questionnaire: a group's stance is
    whichever of aye/no/abstention most of its deputies cast. ``deputies``
    is how many backed that stance, so the card can show "PP 135" rather
    than implying unanimity.
    """
    if not vote_ids:
        return {}
    rows = (
        await session.execute(
            select(
                VoteRecord.vote_id,
                ParliamentaryGroup.slug,
                ParliamentaryGroup.name_short,
                ParliamentaryGroup.color_hex,
                ParliamentaryGroup.logo_url,
                VoteRecord.choice,
                func.count(),
            )
            .join(ParliamentaryGroup, ParliamentaryGroup.id == VoteRecord.group_id_at_time)
            .where(VoteRecord.vote_id.in_(vote_ids))
            .group_by(
                VoteRecord.vote_id,
                ParliamentaryGroup.slug,
                ParliamentaryGroup.name_short,
                ParliamentaryGroup.color_hex,
                ParliamentaryGroup.logo_url,
                VoteRecord.choice,
            )
        )
    ).all()

    counts: dict[tuple[int, str], dict[str, int]] = defaultdict(dict)
    meta: dict[str, tuple[str, str | None, str | None]] = {}
    for vote_id, slug, name_short, color_hex, logo_url, choice, n in rows:
        counts[(vote_id, slug)][str(choice)] = n
        meta[slug] = (name_short, color_hex, logo_url)

    out: dict[int, list[dict[str, Any]]] = defaultdict(list)
    for (vote_id, slug), per_choice in counts.items():
        stance, backing = max(
            ((c, per_choice.get(str(c), 0)) for c in _STANCES), key=lambda kv: kv[1]
        )
        if backing == 0:
            continue  # the group was only absent / unrecorded
        name_short, color_hex, logo_url = meta[slug]
        out[vote_id].append(
            {
                "slug": slug,
                "name_short": name_short,
                "color_hex": color_hex,
                # So a reader recognises the party by its emblem rather than
                # by decoding a colour key.
                "logo_url": logo_url,
                "choice": stance.value,
                "deputies": backing,
                "total": sum(per_choice.values()),
            }
        )
    for items in out.values():
        items.sort(key=lambda g: (-int(g["deputies"]), str(g["slug"])))
    return dict(out)


# What Congress approves, and what happens to it after (the /seguiment page).
_BILL_TYPES = (InitiativeType.PROYECTO_LEY, InitiativeType.PROPOSICION_LEY)


@router.get("/tracker", response_model=dict)
async def tracker(
    legislature_id: int | None = Query(
        None, description="Legislature; omitted, the active one (the newest if several)."
    ),
    session: AsyncSession = Depends(get_session),
) -> dict[str, object]:
    """Every law Congress approved and every decree-law it decided on, with
    what happened next.

    Laws (government bills and law proposals): approved when Congress
    passed the text itself (the dictamen, the whole-text vote, or its
    vote on the Senate's changes), or when the BOE published them; then
    whether the BOE published them (title, number and day) and when they
    enter into force. The tally shown is that decisive vote, never the
    last amendment of the day. Decree-laws: in force from their
    publication; Congress then convalidates them (they stay) or repeals
    them (they lapse), by its own vote or, while dissolved, through the
    Diputación Permanente as the BOE records it. Facts only, from the
    votes and the BOE: no judgement on any of them.

    Omitted, the legislature is the newest one with any vote: a chamber
    just constituted has none, and an empty page told readers nothing.
    """
    if legislature_id is None:
        legislature_id = await _newest_legislature_with_votes(session)
    leg_id = legislature_id

    async def factory() -> dict[str, object]:
        rows = list(
            (
                await session.execute(
                    select(Initiative).where(
                        Initiative.legislature_id == leg_id,
                        Initiative.type.in_((*_BILL_TYPES, InitiativeType.REAL_DECRETO_LEY)),
                    )
                )
            )
            .scalars()
            .all()
        )
        votes = (
            await session.execute(
                select(
                    Vote.initiative_id,
                    Vote.title,
                    Vote.description,
                    Vote.subgroup_title,
                    Vote.subgroup_text,
                    Vote.result,
                    Vote.voted_at,
                    Vote.ayes,
                    Vote.noes,
                    Vote.abstentions,
                    Vote.approved_by_assent,
                )
                .where(Vote.initiative_id.in_([i.id for i in rows]))
                .order_by(*latest_first())
            )
        ).all()
        by_initiative: dict[int, list[Any]] = {}
        for v in votes:
            by_initiative.setdefault(int(v.initiative_id), []).append(v)

        def first(vs: list[Any], stages: tuple[str, ...]) -> Any:
            for v in vs:
                if vote_stage(v.title, v.description, v.subgroup_title, v.subgroup_text) in stages:
                    return v
            return None

        def passed(v: Any) -> bool:
            return v is not None and (str(v.result) == "approved" or bool(v.approved_by_assent))

        def card(
            i: Initiative, tally: Any, at: Any, verdict: str | None, source: str | None
        ) -> dict[str, object]:
            return {
                "id": i.id,
                "type": str(i.type),
                "official_id": i.official_id,
                "title_original": i.title_original,
                "plain_title_ca": i.plain_title_ca,
                "plain_title_es": i.plain_title_es,
                "voted_at": at.isoformat() if at is not None else None,
                "verdict": verdict,
                # "vote" = a plenary vote we hold; "boe" = the resolution
                # published in the BOE (the Diputación Permanente's ones).
                "verdict_source": source,
                "ayes": tally.ayes if tally is not None else None,
                "noes": tally.noes if tally is not None else None,
                "abstentions": tally.abstentions if tally is not None else None,
                "approved_by_assent": tally.approved_by_assent if tally is not None else None,
                "boe_id": i.boe_id or None,
                "boe_url": i.boe_url,
                "boe_title": i.boe_title,
                "boe_published_on": i.boe_published_on.isoformat() if i.boe_published_on else None,
                "boe_entry_in_force": (
                    i.boe_entry_in_force.isoformat() if i.boe_entry_in_force else None
                ),
            }

        laws: list[dict[str, object]] = []
        decrees: list[dict[str, object]] = []
        for i in rows:
            vs = by_initiative.get(i.id, [])
            if i.type == InitiativeType.REAL_DECRETO_LEY:
                validation = first(vs, ("validation",))
                if validation is not None:
                    raw = str(validation.result)
                    verdict = raw if raw in ("approved", "rejected") else None
                    decrees.append(card(i, validation, validation.voted_at, verdict, "vote"))
                elif i.validation_outcome is not None:
                    verdict = "approved" if i.validation_outcome == "convalidated" else "rejected"
                    decrees.append(card(i, None, i.validation_on, verdict, "boe"))
                elif i.boe_id:
                    decrees.append(card(i, None, None, None, None))
                continue
            # The text itself: the whole-text vote of an organic law comes
            # after its dictamen, so the newest of the two decides.
            decisive = first(vs, ("whole", "final"))
            senate = first(vs, ("senate_amendment",))
            if not (passed(decisive) or senate is not None or i.boe_id):
                continue
            last_step = senate if senate is not None else decisive
            laws.append(
                card(
                    i,
                    decisive if passed(decisive) else None,
                    last_step.voted_at if last_step is not None else None,
                    "approved",
                    "vote" if last_step is not None else "boe",
                )
            )

        def newest_first(c: dict[str, object]) -> tuple[str, str]:
            return (
                str(c["voted_at"] or c["boe_published_on"] or ""),
                str(c["boe_published_on"] or ""),
            )

        laws.sort(key=newest_first, reverse=True)
        decrees.sort(key=newest_first, reverse=True)
        published = [c for c in laws if c["boe_id"]]
        return {
            "legislature_id": leg_id,
            "counts": {
                "laws_approved": len(laws),
                "laws_published": len(published),
                "laws_awaiting_publication": len(laws) - len(published),
                "decrees": len(decrees),
                "decrees_convalidated": sum(1 for c in decrees if c["verdict"] == "approved"),
                "decrees_repealed": sum(1 for c in decrees if c["verdict"] == "rejected"),
                "decrees_pending": sum(1 for c in decrees if c["verdict"] is None),
            },
            "laws": laws,
            "decrees": decrees,
        }

    # Under the lists' prefix, so the ingest jobs clear it with them.
    return await cached(f"initiatives:list:tracker:v2:{leg_id}", 1800, factory)


async def _newest_legislature_with_votes(session: AsyncSession) -> int:
    """The newest legislature that has held a vote, else the newest one."""
    from app.models import Session as SittingSession

    with_votes = (
        await session.execute(
            select(SittingSession.legislature_id)
            .join(Legislature, Legislature.id == SittingSession.legislature_id)
            .join(Vote, Vote.session_id == SittingSession.id)
            .order_by(Legislature.start_date.desc())
            .limit(1)
        )
    ).scalar_one_or_none()
    if with_votes is not None:
        return int(with_votes)
    newest = (
        await session.execute(
            select(Legislature.id).order_by(Legislature.start_date.desc()).limit(1)
        )
    ).scalar_one_or_none()
    return int(newest or 1)


@router.get("/profiles", response_model=list[dict[str, object]])
async def list_profiles(
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, object]]:
    """How many initiatives (laws and non-binding positions) touch each
    everyday situation directly.

    Every situation, in display order, with its count (zero included), for
    the "I a tu, que t'afecta?" picker. Aggregated in Python, as the
    audiences are, so the SQLite tests run the same path.
    """

    async def factory() -> list[dict[str, object]]:
        rows = (
            await session.execute(
                select(Initiative.profile_effects).where(Initiative.profile_effects.is_not(None))
            )
        ).all()
        counts: Counter[str] = Counter()
        for (effects,) in rows:
            if isinstance(effects, dict):
                counts.update(k for k in effects if k in PROFILES)
        return [{"key": key, "count": counts.get(key, 0)} for key in PROFILES]

    return await cached("initiatives:profiles", 3600, factory)


@router.get("/audiences", response_model=list[dict[str, object]])
async def list_audiences(
    legislature_id: int | None = Query(None, description="Filter by legislature"),
    creates_law: bool | None = Query(
        None, description="Same lens as the list endpoint: law-creating types only."
    ),
    lang: str = Query("ca", pattern="^(ca|es)$", description="Language of the returned tags."),
    limit: int = Query(40, ge=1, le=200),
    session: AsyncSession = Depends(get_session),
) -> list[dict[str, object]]:
    """The affected-audience tags in use, most common first.

    Powers the "laws that affect me" filter: a reader picks a collective
    ("arrendataris", "autònoms") instead of guessing search words. Counted
    over the same lens the list uses, so every tag offered returns rows.

    Aggregated in Python rather than with ``jsonb_array_elements`` so the
    tests, which run on SQLite, exercise the same code path. At ~1.5k rows
    with a tiny JSON column each, one pass costs nothing and the result is
    cached for an hour.
    """
    conditions: list[Any] = [Initiative.affected_audiences.is_not(None)]
    if legislature_id is not None:
        conditions.append(Initiative.legislature_id == legislature_id)
    if creates_law is True:
        conditions.append(Initiative.type.in_(_LAW_TYPES))
    elif creates_law is False:
        conditions.append(Initiative.type.not_in(_LAW_TYPES))

    async def factory() -> list[dict[str, object]]:
        rows = (
            await session.execute(select(Initiative.affected_audiences).where(and_(*conditions)))
        ).all()
        counts: Counter[str] = Counter()
        for (audiences,) in rows:
            if not isinstance(audiences, dict):
                continue
            tags = audiences.get(lang) or []
            if not isinstance(tags, list):
                continue
            # One initiative counts once per tag, never twice for a repeat.
            for tag in {t.strip() for t in tags if isinstance(t, str) and t.strip()}:
                counts[tag] += 1
        return [{"tag": tag, "count": n} for tag, n in counts.most_common(limit)]

    return await cached(
        f"initiatives:audiences:{legislature_id}:{creates_law}:{lang}:{limit}", 3600, factory
    )


@router.get("/{initiative_id}", response_model=InitiativeDetail)
async def get_initiative(
    initiative_id: int,
    session: AsyncSession = Depends(get_session),
) -> InitiativeDetail:
    """Get a single initiative by its numeric primary key.

    Returns the full :class:`InitiativeDetail` shape, including the
    ``object_text`` preamble extracted from the bill's BOCG PDF when
    available, plus the linked votes (so the standalone initiative page
    can surface "the vote" without a second round-trip) and the topic
    classifications (used for breadcrumbs and similar-initiative seeds).
    """
    row = (
        await session.execute(select(Initiative).where(Initiative.id == initiative_id))
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Initiative not found")

    votes = (
        (
            await session.execute(
                select(Vote)
                .where(Vote.initiative_id == initiative_id)
                .order_by(desc(Vote.voted_at))
            )
        )
        .scalars()
        .all()
    )

    topic_rows = (
        (
            await session.execute(
                select(Topic)
                .join(InitiativeTopic, InitiativeTopic.topic_id == Topic.id)
                .where(InitiativeTopic.initiative_id == initiative_id)
            )
        )
        .scalars()
        .all()
    )

    # Re-use the InitiativeRead fields by serialising the ORM row then
    # adding the joined collections. Pydantic builds the response model
    # from `model_validate` so the from_attributes config applies.
    base = InitiativeRead.model_validate(row)
    decree_link = (await _load_decree_links(session, [row])).get(row.id)
    all_groups = list((await session.execute(select(ParliamentaryGroup))).scalars().all())
    vote_rows = []
    for v in votes:
        summary = InitiativeVoteSummary.model_validate(v)
        signers = stage_groups_for(summary.stage, v.subgroup_title, v.subgroup_text, all_groups)
        vote_rows.append(
            summary.model_copy(update={"stage_groups": signers}) if signers else summary
        )
    return InitiativeDetail(
        **base.model_dump(),
        votes=vote_rows,
        topics=[InitiativeTopicSlug.model_validate(t) for t in topic_rows],
        decree_link=decree_link,
        same_title=[
            s
            for s in (await _load_same_title(session, [row])).get(row.id, [])
            if s["id"] != (decree_link or {}).get("id")
        ],
        debate_quotes=(
            await load_debate_quotes(
                session, votes[0].id, votes[0].expediente_raw or row.official_id
            )
            if votes
            else []
        ),
    )


@router.get("/{initiative_id}/related", response_model=list[InitiativeRead])
async def related_initiatives(
    initiative_id: int,
    limit: int = Query(6, ge=1, le=20),
    session: AsyncSession = Depends(get_session),
) -> list[Initiative]:
    """Return initiatives that share at least one topic with the given row.

    Ranking is by the number of overlapping topics (descending) and then
    by submission date (most recent first), so the strongest match leads
    the list. The originating initiative itself is excluded.
    """
    own_topic_ids = (
        (
            await session.execute(
                select(InitiativeTopic.topic_id).where(
                    InitiativeTopic.initiative_id == initiative_id
                )
            )
        )
        .scalars()
        .all()
    )
    if not own_topic_ids:
        return []

    overlap_count = func.count(InitiativeTopic.topic_id).label("overlap")
    stmt = (
        select(Initiative, overlap_count)
        .join(InitiativeTopic, InitiativeTopic.initiative_id == Initiative.id)
        .where(InitiativeTopic.topic_id.in_(own_topic_ids))
        .where(Initiative.id != initiative_id)
        .group_by(Initiative.id)
        .order_by(desc(overlap_count), desc(Initiative.submitted_at))
        .limit(limit)
    )
    rows = (await session.execute(stmt)).all()
    return [row[0] for row in rows]
