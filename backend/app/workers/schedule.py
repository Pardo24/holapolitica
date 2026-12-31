"""Cadence configuration for periodic ingest and newsletter jobs.

We use ``rq-scheduler``'s cron syntax. The scheduler must be run alongside
the worker (the same Redis connection picks up due jobs). To install
schedules at startup, run::

    python -m app.workers.schedule install

Re-running ``install`` is idempotent: each schedule is identified by a
stable id, and we cancel the previous version before recreating it. To
clear everything::

    python -m app.workers.schedule clear

Schedule choices:

- ``ingest_latest_votes`` — every 4 hours. Sessions land 24-48h after
  being held; we don't need to be tighter than that, but checking 6×/day
  costs nothing and keeps freshness reasonable.
- ``ingest_active_deputies`` — daily at 06:30. The portal regenerates the
  CSV/XML/JSON ~05:00, so this gives the publish job time to settle.
- ``ingest_initiatives`` — daily at 06:45.
- ``send_weekly_digest`` — Mondays at 09:00 Europe/Madrid (08:00 UTC).
  Gives a human time to add an editor's note via the preview endpoint
  before the send fires (TODO: a separate "scheduled but unsent" mode if
  we want a soft gate).
"""

from __future__ import annotations

import sys

from redis import Redis
from rq_scheduler import Scheduler  # type: ignore[import-untyped]

from app.core.config import get_settings
from app.core.logging import configure_logging, get_logger
from app.workers import jobs

configure_logging()
log = get_logger(__name__)


def _scheduler() -> Scheduler:
    return Scheduler(connection=Redis.from_url(get_settings().redis_url))


SCHEDULE_DEFINITIONS: list[tuple[str, str, str, object]] = [
    # (job_id, queue_name, cron_string, callable). Job IDs use dashes/underscores
    # only — rq.validate_job_id rejects dots.
    ("monitor-ingest-latest-votes", "ingest", "0 */4 * * *", jobs.ingest_latest_votes),
    ("monitor-ingest-deputies", "ingest", "30 6 * * *", jobs.ingest_active_deputies),
    # Sittings the 4-hourly job never saw as "latest" (the XV's last one,
    # 2 Oct 2026, was missing until Dec): compare the portal's calendar
    # with the DB, before the morning link and summary passes.
    ("monitor-catch-up-votes", "ingest", "20 6 * * *", jobs.catch_up_vote_days),
    ("monitor-ingest-initiatives", "ingest", "45 6 * * *", jobs.ingest_initiatives),
    # PNL (Proposición no de Ley, series 162) scraped from the
    # Liferay search portlet — daily, after the bulk-JSON initiatives
    # importer so the two upserts don't fight for the same row. PNLs
    # are roughly half of plenary votes; without this job the topic
    # classifier (below) never sees them, leaving /avui rows
    # "Sense classificar" forever. See ``app/ingest/congreso/pnl.py``.
    ("monitor-ingest-pnl", "ingest", "50 6 * * *", jobs.ingest_pnl),
    # Auto-classify any initiative that still lacks a topic from the
    # current LLM provider. Runs every 6 h so a backlog after the daily
    # PNL ingest catches up within a day, then becomes a near-no-op
    # (just newly-imported rows each tick). ``batch_size=200`` caps
    # the LLM cost — Mistral pricing makes a full run cents/day.
    (
        "monitor-classify-pending",
        "ingest",
        "30 */6 * * *",
        jobs.classify_pending_initiatives,
    ),
    # "Who does this affect" extraction — trails the classifier tick by
    # 15 minutes so freshly-summarised initiatives get their audience
    # tags within the same 6h window. Cheap: one small LLM call per
    # pending row, capped at 200/tick.
    (
        "monitor-affected-pending",
        "ingest",
        "45 */6 * * *",
        jobs.generate_affected_pending,
    ),
    # Read the text of law-making initiatives (BOCG PDF): concrete measures
    # with their article, and the symmetric "what it changes" tags. One PDF
    # and one long LLM call per law, so a small batch per tick; new bills
    # arrive a few a week.
    (
        "monitor-law-text-pending",
        "ingest",
        "55 */6 * * *",
        jobs.analyse_law_texts_pending,
    ),
    # "What changes for you", per everyday situation: one short LLM call
    # per law over what the text pass already read, so after it.
    (
        "monitor-law-profiles-pending",
        "ingest",
        "25 1-23/6 * * *",
        jobs.analyse_law_profiles_pending,
    ),
    # Upcoming agenda: daily at 08:00 (after the calendar publishes any
    # overnight Mesa decisions), plus an extra Monday 14:00 run because the
    # Mesa typically tweaks the week's pleno on Friday afternoon / Monday
    # morning. Cron is interpreted in Madrid local time (TZ=Europe/Madrid
    # passed to the rq-scheduler container env). See
    # ``docs/upcoming-votes-source.md`` §"Concrete ingest plan".
    (
        "monitor-ingest-upcoming-agenda",
        "ingest",
        "0 8 * * *",
        jobs.ingest_upcoming_agenda,
    ),
    (
        "monitor-ingest-upcoming-agenda-monday",
        "ingest",
        "0 14 * * 1",
        jobs.ingest_upcoming_agenda,
    ),
    ("monitor-newsletter-weekly", "newsletter", "0 8 * * 1", jobs.send_weekly_digest),
    # Bluesky distribution — runs 30 minutes AFTER each ingest cron so
    # newly-imported votes have a chance to land before we tweet. A no-
    # op when ``BLUESKY_ENABLE`` is false (the default); the job exits
    # cleanly without consuming the rate budget. Operator turns it on
    # by setting BLUESKY_HANDLE + BLUESKY_APP_PASSWORD in .env and
    # flipping BLUESKY_ENABLE=true, then re-running ``install``.
    (
        "monitor-social-bluesky",
        "newsletter",
        "30 */4 * * *",
        jobs.post_recent_votes_to_bluesky,
    ),
    # Open-data enrichment — chained at night so each pass depends
    # on the previous: Wikidata at 03:00 sets per-locale Wikipedia
    # URLs, Wikipedia REST at 03:30 ingests article extracts for any
    # newly-linked persons, BOE consolidated-legislation API at 04:00
    # matches approved laws to their BOE_A_… entries (+ entry-into-
    # force date). All idempotent; a missed run picks up next day.
    ("monitor-enrich-wikidata", "ingest", "0 3 * * *", jobs.enrich_persons_wikidata),
    ("monitor-enrich-wikipedia", "ingest", "30 3 * * *", jobs.enrich_persons_wikipedia),
    ("monitor-enrich-boe", "ingest", "0 4 * * *", jobs.enrich_initiatives_boe),
    # PNL / motion texts from the BOCG (07:00, after the 06:50 PNL import),
    # then plain summaries for any initiative that has text but no summary
    # yet (07:05). Both capped per run; same queue, so they run in order.
    ("monitor-motion-texts", "ingest", "0 7 * * *", jobs.enrich_motion_texts),
    (
        "monitor-summarise-pending",
        "ingest",
        "5 7 * * *",
        jobs.summarise_pending_initiatives,
    ),
    # Votes that carry their own text (procedural ones: convalidations,
    # motions, amendment blocks) have no initiative behind them, so the
    # job above never reaches them and the card shows the raw legal
    # description. Runs between it and the language repair, so the ES
    # summary generated here is translated into CA at 07:15 the same day.
    (
        "monitor-summarise-pending-votes",
        "ingest",
        "10 7 * * *",
        jobs.summarise_pending_votes,
    ),
    # Plain summaries must exist in both CA and ES. After the morning
    # ingests (06:45 initiatives, 06:50 PNL), translate any summary that
    # only landed in one language. Near no-op once the backlog is clear.
    (
        "monitor-summary-language-gaps",
        "ingest",
        "15 7 * * *",
        jobs.repair_summary_language_gaps,
    ),
    # The headline, once the summaries and their translations exist. Last in
    # the morning block because it reads what the two jobs above wrote.
    (
        "monitor-plain-titles",
        "ingest",
        "20 7 * * *",
        jobs.backfill_plain_titles,
    ),
    # The 29-N candidacies: the BOE publishes them as presented and then as
    # proclaimed, on days the electoral calendar only bounds. Every three
    # hours; outside the window the job returns at once. See
    # ``app/ingest/candidacies.py``.
    ("monitor-candidacies", "ingest", "5 */3 * * *", jobs.refresh_candidacies),
    # Deputies' asset declarations: new PDFs on the Congreso fichas, read
    # by OCR + LLM, 40 per run. Mondays 04:30, after the night's enrichment.
    # See ``app/ingest/congreso/assets.py``.
    ("monitor-asset-declarations", "ingest", "30 4 * * 1", jobs.refresh_asset_declarations),
    # Their economic interests and activities register, the same way, an
    # hour later; registers rewritten since last week are read again. See
    # ``app/ingest/congreso/interests.py``.
    ("monitor-interest-declarations", "ingest", "30 5 * * 1", jobs.refresh_interest_declarations),
    # One verbatim quote per group from each recent plenary debate, 40 debates
    # per run. Recent debates only: the legislature's backlog is a manual run.
    # See ``app/ingest/congreso/debate_quotes.py``.
    ("monitor-debate-quotes", "ingest", "50 4 * * *", jobs.refresh_debate_quotes),
]


# RQ kills a job after 180 s unless told otherwise. One speech is one LLM call
# at the provider's pace, so a plenary week's speeches take far longer.
JOB_TIMEOUTS_S: dict[str, int] = {
    "monitor-debate-quotes": 3600,
    # One long reasoning-model call per law: 36 of these runs hit the 180 s
    # default in a week (Dec 2026) and lost the batch they had paid for.
    "monitor-law-profiles-pending": 1800,
    "monitor-law-text-pending": 1800,
    # boe.es at one request a second: searches, details, decree outcomes.
    "monitor-enrich-boe": 1800,
    # A missed sitting is ~2 requests at 1 req/s plus its import.
    "monitor-catch-up-votes": 1800,
    # A new legislature's roster: 350 deputies, most of them new rows.
    "monitor-ingest-deputies": 900,
    # Also killed at 180 s in the week to 31 Dec 2026: Wikipedia every
    # night (9 of 9), the classifier and the declaration readers once each.
    "monitor-enrich-wikipedia": 1800,
    "monitor-classify-pending": 1800,
    "monitor-asset-declarations": 3600,
    "monitor-interest-declarations": 3600,
}


def install() -> None:
    """(Re-)create every recurring schedule defined above."""
    sched = _scheduler()
    # Cancel any prior version with the same id before recreating.
    for existing in sched.get_jobs():
        if existing.id in {jid for jid, *_ in SCHEDULE_DEFINITIONS}:
            sched.cancel(existing)

    for job_id, queue_name, cron_string, fn in SCHEDULE_DEFINITIONS:
        sched.cron(
            cron_string,
            func=fn,
            id=job_id,
            queue_name=queue_name,
            use_local_timezone=False,
            repeat=None,
            timeout=JOB_TIMEOUTS_S.get(job_id),
        )
        log.info("schedule.installed", job_id=job_id, cron=cron_string, queue=queue_name)


def clear() -> None:
    """Cancel every Monitor Parlamentari schedule (leaves user-created ones alone)."""
    sched = _scheduler()
    cancelled = 0
    for existing in sched.get_jobs():
        if existing.id.startswith("monitor-") or existing.id.startswith("monitor."):
            sched.cancel(existing)
            cancelled += 1
    log.info("schedule.cleared", count=cancelled)


def main() -> None:
    if len(sys.argv) < 2 or sys.argv[1] not in {"install", "clear"}:
        raise SystemExit("Usage: python -m app.workers.schedule {install|clear}")
    if sys.argv[1] == "install":
        install()
    else:
        clear()


if __name__ == "__main__":
    main()
