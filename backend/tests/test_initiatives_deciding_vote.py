"""A law's card shows the vote that decided it, not the last one it had.

The Senate's amendments come back to Congress one vote each, weeks after
the vote on the committee report. Taking the latest vote put the last of
those on the card: "approved, 171-175" for a law passed 179-33.
"""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import UTC, date, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.api.initiatives import _load_latest_vote
from app.models import Base, Chamber, Initiative, Legislature, Vote
from app.models import Session as SessionRow

pytestmark = pytest.mark.anyio

DICTAMEN = "Dictámenes de Comisiones sobre iniciativas legislativas."
SENADO = "Enmiendas del Senado."


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture
async def session() -> AsyncGenerator[AsyncSession, None]:
    engine = create_async_engine("sqlite+aiosqlite:///:memory:")
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as s:
        s.add(
            Chamber(
                id=1,
                slug="es-congreso",
                name_ca="Congrés",
                name_es="Congreso",
                name_en="Congress",
                level="national",
            )
        )
        s.add(
            Legislature(
                id=1,
                chamber_id=1,
                number="XV",
                name_ca="XV",
                name_es="XV",
                name_en="XV",
                start_date=date(2023, 8, 17),
                status="active",
            )
        )
        s.add_all(
            [
                SessionRow(id=1, chamber_id=1, legislature_id=1, date=date(2026, 7, 14)),
                SessionRow(id=2, chamber_id=1, legislature_id=1, date=date(2026, 9, 16)),
            ]
        )
        for iid in (1, 2):
            s.add(
                Initiative(
                    id=iid,
                    chamber_id=1,
                    legislature_id=1,
                    type="proyecto_ley",
                    official_id=f"121/00000{iid}/0000",
                    title_original=f"Proyecto de Ley {iid}",
                    status="approved",
                )
            )
        await s.flush()

        def vote(
            vid: int,
            iid: int,
            sess: int,
            seq: int,
            title: str,
            desc: str,
            sg: str | None,
            result: str,
            ayes: int,
            noes: int,
        ) -> Vote:
            return Vote(
                id=vid,
                session_id=sess,
                initiative_id=iid,
                sequence_in_session=seq,
                title=title,
                description=desc,
                subgroup_title=sg,
                voted_at=datetime(
                    2026, 7 if sess == 1 else 9, 14 if sess == 1 else 16, 12, tzinfo=UTC
                ),
                result=result,
                ayes=ayes,
                noes=noes,
                abstentions=0,
                absent=0,
                approved_by_assent=False,
            )

        s.add_all(
            [
                # 1: amendments, the committee report, then the Senate's changes.
                vote(
                    10,
                    1,
                    1,
                    1,
                    DICTAMEN,
                    "Proyecto de Ley 1",
                    "Enmiendas presentadas por el GP Mixto",
                    "rejected",
                    26,
                    315,
                ),
                vote(
                    11,
                    1,
                    1,
                    54,
                    DICTAMEN,
                    "Votación del dictamen del Proyecto de Ley 1",
                    None,
                    "approved",
                    179,
                    33,
                ),
                vote(
                    12,
                    1,
                    2,
                    19,
                    SENADO,
                    "Proyecto de Ley 1",
                    "Votación separada de las enmiendas.",
                    "approved",
                    338,
                    0,
                ),
                vote(
                    13,
                    1,
                    2,
                    57,
                    SENADO,
                    "Proyecto de Ley 1",
                    "Votación separada de las enmiendas.",
                    "rejected",
                    171,
                    175,
                ),
                # 2: only the Senate's changes are on file.
                vote(
                    20,
                    2,
                    2,
                    60,
                    SENADO,
                    "Proyecto de Ley 2",
                    "Votación separada de las enmiendas.",
                    "rejected",
                    150,
                    190,
                ),
            ]
        )
        await s.commit()
        yield s
    await engine.dispose()


async def test_card_shows_the_committee_report_vote_not_the_last_senate_one(
    session: AsyncSession,
) -> None:
    picked = await _load_latest_vote(session, [1, 2])
    assert picked[1]["vote_id"] == 11
    assert (picked[1]["ayes"], picked[1]["noes"], picked[1]["verdict"]) == (179, 33, "approved")


async def test_without_a_deciding_vote_the_senate_step_still_means_approved(
    session: AsyncSession,
) -> None:
    picked = await _load_latest_vote(session, [2])
    assert picked[2]["vote_id"] == 20
    assert picked[2]["verdict"] == "approved"
