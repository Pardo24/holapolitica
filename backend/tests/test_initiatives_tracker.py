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
        s.add(
            Legislature(
                id=2,
                chamber_id=1,
                number="XVI",
                name_ca="XVI",
                name_es="XVI",
                name_en="XVI",
                start_date=date(2026, 12, 23),
                status="active",
            )
        )
        dictamen = (
            "Dictámenes de Comisiones sobre iniciativas legislativas.",
            None,
            "Votación del dictamen.",
        )
        conjunto = (
            "Dictámenes de Comisiones sobre iniciativas legislativas.",
            None,
            "Votación de conjunto.",
        )
        senado = (
            "Enmiendas del Senado.",
            "Proyecto de Ley 11.",
            "Votación separada de las enmiendas",
        )
        consideracion = ("Toma en consideración de proposiciones de ley.", None, None)
        avocacion = (
            "Avocación de iniciativas legislativas.",
            "Votación de la solicitud de avocación por el Pleno de la Cámara.",
            None,
        )
        convalidacion = (
            "Convalidación o derogación de reales decretos-leyes.",
            "Real Decreto-ley 1/2026.",
            None,
        )
        como_proyecto = (
            "Convalidación o derogación de reales decretos-leyes.",
            "Tramitación como proyecto de ley del Real Decreto-ley 1/2026.",
            None,
        )
        # (id, type, status, BOE published on, [(vote fields, result, ayes, day)])
        rows = [
            # Approved and published: the imported status says "expired".
            (1, "proyecto_ley", "expired", date(2026, 6, 3), [(dictamen, "approved", 180, 1)]),
            # Approved, not published yet.
            (2, "proposicion_ley", "in_debate", None, [(dictamen, "approved", 180, 2)]),
            # Only taken into consideration: not a law, not on the tracker.
            (3, "proposicion_ley", "in_debate", None, [(consideracion, "approved", 180, 3)]),
            # Rejected: not on the tracker.
            (4, "proyecto_ley", "in_debate", None, [(conjunto, "rejected", 170, 4)]),
            # Decrees: convalidated, repealed, and published but not voted yet.
            (
                5,
                "real_decreto_ley",
                "submitted",
                date(2026, 4, 1),
                [(convalidacion, "approved", 180, 5)],
            ),
            (
                6,
                "real_decreto_ley",
                "submitted",
                date(2026, 4, 8),
                [(convalidacion, "rejected", 170, 6)],
            ),
            (7, "real_decreto_ley", "submitted", date(2026, 4, 20), []),
            # The plenary only claimed the bill (avocación): not a law yet.
            (8, "proyecto_ley", "approved", None, [(avocacion, "approved", 340, 8)]),
            # Convalidated by the Diputación Permanente: no vote, the BOE says so.
            (9, "real_decreto_ley", "submitted", date(2026, 10, 1), []),
            # Convalidated, then NOT sent on as a bill: still convalidated.
            (
                10,
                "real_decreto_ley",
                "submitted",
                date(2026, 4, 2),
                [(convalidacion, "approved", 180, 10), (como_proyecto, "rejected", 170, 11)],
            ),
            # Passed, then the Senate's changes, the last one turned down:
            # approved, with the tally of the law's own vote.
            (
                11,
                "proyecto_ley",
                "in_debate",
                None,
                [(dictamen, "approved", 177, 12), (senado, "rejected", 140, 20)],
            ),
        ]
        vote_id = 0
        for iid, kind, status, published, votes in rows:
            s.add(
                Initiative(
                    id=iid,
                    chamber_id=1,
                    legislature_id=1,
                    type=kind,
                    official_id=f"121/0000{iid:02d}/0000",
                    title_original=f"Iniciativa {iid}",
                    status=status,
                    boe_id=f"BOE-A-2026-{iid}" if published else None,
                    boe_title=f"Ley {iid}/2026" if published else None,
                    boe_published_on=published,
                    validation_outcome="convalidated" if iid == 9 else None,
                    validation_on=date(2026, 10, 16) if iid == 9 else None,
                )
            )
            for (title, description, subgroup), result, ayes, day in votes:
                vote_id += 1
                s.add(
                    Vote(
                        id=vote_id,
                        session_id=1,
                        sequence_in_session=vote_id,
                        initiative_id=iid,
                        title=title,
                        description=description,
                        subgroup_title=subgroup,
                        voted_at=datetime(2026, 5, day, 12, tzinfo=UTC),
                        result=result,
                        ayes=ayes,
                        noes=350 - ayes - 10,
                        abstentions=0,
                        absent=10,
                        approved_by_assent=False,
                    )
                )
        await s.commit()
        yield s
    await engine.dispose()


async def test_laws_are_the_approved_ones_whatever_their_status(session: AsyncSession) -> None:
    # The XVI is active but has not voted yet: the XV is shown.
    out = await tracker(legislature_id=None, session=session)
    assert out["legislature_id"] == 1
    laws = out["laws"]
    assert [c["id"] for c in laws] == [11, 2, 1]  # newest step first
    assert laws[2]["boe_title"] == "Ley 1/2026"
    assert laws[2]["boe_published_on"] == "2026-06-03"
    assert laws[1]["boe_id"] is None
    # The Senate's last change failed; the law's own vote passed 177-163.
    assert laws[0]["ayes"] == 177
    assert laws[0]["voted_at"].startswith("2026-05-20")


async def test_decrees_by_what_congress_did(session: AsyncSession) -> None:
    out = await tracker(legislature_id=1, session=session)
    verdicts = {c["id"]: (c["verdict"], c["verdict_source"]) for c in out["decrees"]}
    assert verdicts == {
        5: ("approved", "vote"),
        6: ("rejected", "vote"),
        7: (None, None),
        9: ("approved", "boe"),
        10: ("approved", "vote"),
    }
    assert out["counts"] == {
        "laws_approved": 3,
        "laws_published": 1,
        "laws_awaiting_publication": 2,
        "decrees": 5,
        "decrees_convalidated": 3,
        "decrees_repealed": 1,
        "decrees_pending": 1,
    }
