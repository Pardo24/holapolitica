"""GET /initiatives/tracker: what Congress approved, and what happened next
(the /seguiment page)."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.initiatives import tracker
from app.models import Base, Chamber, Initiative, Legislature, Vote
from app.models import Session as SessionRow


@pytest.fixture
async def session() -> AsyncGenerator[AsyncSession, None]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as s:
        s.add_all(
            [
                Chamber(
                    id=1,
                    slug="es-congreso",
                    name_ca="Congrés",
                    name_es="Congreso",
                    name_en="Congress",
                    level="national",
                ),
                Legislature(
                    id=1,
                    chamber_id=1,
                    number="XV",
                    name_ca="XV",
                    name_es="XV",
                    name_en="XV",
                    start_date=date(2023, 8, 17),
                    status="active",
                ),
                SessionRow(id=1, chamber_id=1, legislature_id=1, date=date(2026, 5, 1)),
            ]
        )
        # (id, type, status, BOE published on, vote title, vote result)
        rows = [
            # Approved and published: the imported status says "expired".
            (1, "proyecto_ley", "expired", date(2026, 6, 3), "Dictámenes de comisión", "approved"),
            # Approved, not published yet.
            (2, "proposicion_ley", "in_debate", None, "Dictámenes de comisión", "approved"),
            # Only taken into consideration: not a law, not on the tracker.
            (3, "proposicion_ley", "in_debate", None, "Toma en consideración", "approved"),
            # Rejected: not on the tracker.
            (4, "proyecto_ley", "in_debate", None, "Dictámenes de comisión", "rejected"),
            # Decrees: convalidated, repealed, and published but not voted yet.
            (
                5,
                "real_decreto_ley",
                "submitted",
                date(2026, 4, 1),
                "Convalidación o derogación",
                "approved",
            ),
            (
                6,
                "real_decreto_ley",
                "submitted",
                date(2026, 4, 8),
                "Convalidación o derogación",
                "rejected",
            ),
            (7, "real_decreto_ley", "submitted", date(2026, 4, 20), None, None),
        ]
        for iid, kind, status, published, vote_title, result in rows:
            s.add(
                Initiative(
                    id=iid,
                    chamber_id=1,
                    legislature_id=1,
                    type=kind,
                    official_id=f"121/00000{iid}/0000",
                    title_original=f"Iniciativa {iid}",
                    status=status,
                    boe_id=f"BOE-A-2026-{iid}" if published else None,
                    boe_title=f"Ley {iid}/2026" if published else None,
                    boe_published_on=published,
                )
            )
            if vote_title:
                s.add(
                    Vote(
                        id=iid,
                        session_id=1,
                        initiative_id=iid,
                        title=vote_title,
                        voted_at=datetime(2026, 5, iid, 12, tzinfo=UTC),
                        result=result,
                        ayes=180,
                        noes=160,
                        abstentions=0,
                        absent=10,
                        approved_by_assent=False,
                    )
                )
        await s.commit()
        yield s
    await engine.dispose()


async def test_laws_are_the_approved_ones_whatever_their_status(session: AsyncSession) -> None:
    out = await tracker(legislature_id=None, session=session)
    assert out["legislature_id"] == 1
    laws = out["laws"]
    assert [c["id"] for c in laws] == [2, 1]  # newest vote first
    assert laws[1]["boe_title"] == "Ley 1/2026"
    assert laws[1]["boe_published_on"] == "2026-06-03"
    assert laws[0]["boe_id"] is None


async def test_decrees_by_what_congress_did(session: AsyncSession) -> None:
    out = await tracker(legislature_id=1, session=session)
    verdicts = {c["id"]: c["verdict"] for c in out["decrees"]}
    assert verdicts == {5: "approved", 6: "rejected", 7: None}
    assert out["counts"] == {
        "laws_approved": 2,
        "laws_published": 1,
        "laws_awaiting_publication": 1,
        "decrees": 3,
        "decrees_convalidated": 1,
        "decrees_repealed": 1,
        "decrees_pending": 1,
    }
