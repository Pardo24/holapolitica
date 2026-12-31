"""Following the Congreso into the XVI legislature (23 Dec 2026) without
mixing it with the XV: app/ingest/congreso/legislature_transition.py and the
per-legislature initiative key (migration 0046)."""

from __future__ import annotations

from collections.abc import AsyncGenerator
from datetime import date

import pytest
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.ingest.congreso.legislature_transition import (
    int_to_roman,
    legislature_mismatch,
    open_next_legislature,
    roman_to_int,
    roster_start_date,
    starts_new_legislature,
)
from app.models import (
    Base,
    Chamber,
    GroupMembership,
    Initiative,
    Legislature,
    Mandate,
    ParliamentaryGroup,
    Person,
)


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
                    name_ca="XV legislatura",
                    name_es="XV legislatura",
                    name_en="15th legislature",
                    start_date=date(2023, 8, 17),
                    status="active",
                ),
            ]
        )
        await s.commit()
        yield s
    await engine.dispose()


def _xv() -> Legislature:
    return Legislature(
        chamber_id=1,
        number="XV",
        name_ca="",
        name_es="",
        name_en="",
        start_date=date(2023, 8, 17),
        status="active",
    )


def test_roman_numerals_both_ways() -> None:
    for n, roman in [(10, "X"), (14, "XIV"), (15, "XV"), (16, "XVI"), (19, "XIX"), (24, "XXIV")]:
        assert int_to_roman(n) == roman
        assert roman_to_int(roman) == n


def test_the_constitution_day_is_the_most_common_start() -> None:
    constitution = date(2026, 12, 23)
    # 340 sworn in at the constitution, 10 substitutes later.
    starts = [constitution] * 340 + [date(2027, 3, 1)] * 10
    assert roster_start_date(starts) == constitution
    assert roster_start_date([]) is None


def test_only_a_much_later_roster_opens_a_new_legislature() -> None:
    xv = _xv()
    assert starts_new_legislature(xv, date(2026, 12, 23))
    # The XV's own roster, substitutions included, never does.
    assert not starts_new_legislature(xv, date(2023, 8, 17))
    assert not starts_new_legislature(xv, date(2023, 9, 1))
    assert not starts_new_legislature(xv, None)


def test_votes_from_another_legislature_are_held_back() -> None:
    xv = _xv()
    assert legislature_mismatch(xv, 16)
    assert not legislature_mismatch(xv, 15)
    assert not legislature_mismatch(xv, None)


async def test_opening_the_xvi_concludes_the_xv(session: AsyncSession) -> None:
    xv = (await session.execute(select(Legislature))).scalar_one()
    chamber = await session.get(Chamber, 1)
    assert chamber is not None
    person = Person(full_name="Ana García")
    group = ParliamentaryGroup(legislature_id=xv.id, slug="gp-a", name_short="A", name_long="A")
    session.add_all([person, group])
    await session.flush()
    mandate = Mandate(
        person_id=person.id, chamber_id=1, legislature_id=xv.id, start_date=date(2023, 8, 17)
    )
    session.add(mandate)
    await session.flush()
    membership = GroupMembership(
        mandate_id=mandate.id, group_id=group.id, start_date=date(2023, 8, 17)
    )
    session.add(membership)
    await session.commit()

    xvi = await open_next_legislature(session, chamber, xv, date(2026, 12, 23))

    assert (xvi.number, xvi.status, xvi.start_date) == ("XVI", "active", date(2026, 12, 23))
    assert xvi.name_en == "16th legislature"
    assert (xv.status, xv.end_date) == ("concluded", date(2026, 12, 22))
    active = (
        (await session.execute(select(Legislature).where(Legislature.status == "active")))
        .scalars()
        .all()
    )
    assert [leg.number for leg in active] == ["XVI"]
    # Her XV seat stays as it was when the XV ended, like every past term's:
    # the XV's hemicycle and groups read the open ones (closing them all
    # emptied both). A re-election opens a separate XVI mandate.
    await session.refresh(mandate)
    await session.refresh(membership)
    assert mandate.end_date is None
    assert membership.end_date is None


async def test_each_legislature_keeps_its_own_expediente(session: AsyncSession) -> None:
    xv = (await session.execute(select(Legislature))).scalar_one()
    chamber = await session.get(Chamber, 1)
    assert chamber is not None
    xvi = await open_next_legislature(session, chamber, xv, date(2026, 12, 23))

    def bill(legislature_id: int, title: str) -> Initiative:
        return Initiative(
            chamber_id=1,
            legislature_id=legislature_id,
            type="proyecto_ley",
            official_id="121/000001/0000",
            title_original=title,
            status="submitted",
        )

    session.add_all([bill(xv.id, "XV bill"), bill(xvi.id, "XVI bill")])
    await session.commit()
    titles = (await session.execute(select(Initiative.title_original))).scalars().all()
    assert sorted(titles) == ["XV bill", "XVI bill"]

    # Within one legislature the number is still unique.
    session.add(bill(xvi.id, "duplicate"))
    with pytest.raises(IntegrityError):
        await session.commit()


def test_vote_backfill_numerals_cover_any_term() -> None:
    """The votes portlet takes Roman numerals; a fixed X-XV table made the
    catch-up job crash on the XVI (31 Dec 2026)."""
    from app.ingest.congreso.backfill import legislature_to_int, legislature_to_roman

    assert legislature_to_int("XVI") == 16
    assert legislature_to_int("XIV") == 14
    assert legislature_to_roman(16) == "XVI"
    assert legislature_to_roman("XVII") == "XVII"
