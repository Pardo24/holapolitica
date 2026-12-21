"""Follow the Congreso into a new legislature without mixing two of them.

Every importer writes into the legislature marked ``active``. The portal
does not say which legislature its live files belong to: the day a new one
is constituted, the active-deputies file simply lists the new chamber and
the votes page shows its sessions. Read into the old legislature, that
closes the mandates of everyone not re-elected, opens the newcomers'
mandates in a legislature they never sat in, and files the new votes
under the old one.

What the active roster does carry is each deputy's ``FECHACONDICIONPLENA``,
the day they took up the seat. At a constitution almost every deputy shares
that day, which is how this module dates the new legislature: when the
roster's most common start date is well after the active legislature began,
the active one is concluded the day before and the next one opened from
that date. Mid-legislature substitutions never move the most common date.

The votes page is guarded separately: votes whose URL says ``Leg<N>`` for a
legislature other than the active one are not imported (see
:func:`legislature_mismatch`), and wait for the roster to open it.
"""

from __future__ import annotations

from collections import Counter
from datetime import date, timedelta

from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.logging import get_logger
from app.models import Chamber, GroupMembership, Legislature, LegislatureStatus, Mandate

log = get_logger(__name__)

# A legislature lasts at least months; a roster whose deputies mostly started
# this long after the active legislature did belongs to the next one.
_NEW_LEGISLATURE_AFTER = timedelta(days=60)

_ROMAN = [
    (1000, "M"),
    (900, "CM"),
    (500, "D"),
    (400, "CD"),
    (100, "C"),
    (90, "XC"),
    (50, "L"),
    (40, "XL"),
    (10, "X"),
    (9, "IX"),
    (5, "V"),
    (4, "IV"),
    (1, "I"),
]


def int_to_roman(n: int) -> str:
    out = []
    for value, letters in _ROMAN:
        while n >= value:
            out.append(letters)
            n -= value
    return "".join(out)


def roman_to_int(roman: str) -> int:
    values = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
    total = 0
    prev = 0
    for ch in reversed(roman.strip().upper()):
        v = values[ch]
        total = total - v if v < prev else total + v
        prev = max(prev, v)
    return total


def _ordinal_en(n: int) -> str:
    suffix = "th" if 10 <= n % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(n % 10, "th")
    return f"{n}{suffix}"


def roster_start_date(start_dates: list[date]) -> date | None:
    """The day most deputies on the roster took up their seat."""
    if not start_dates:
        return None
    return Counter(start_dates).most_common(1)[0][0]


def starts_new_legislature(active: Legislature, roster_start: date | None) -> bool:
    return roster_start is not None and roster_start > active.start_date + _NEW_LEGISLATURE_AFTER


def legislature_mismatch(active: Legislature, portal_number: int | None) -> bool:
    """True when the portal shows another legislature than the active one."""
    return portal_number is not None and portal_number != roman_to_int(active.number)


async def open_next_legislature(
    session: AsyncSession, chamber: Chamber, active: Legislature, started: date
) -> Legislature:
    """Conclude ``active`` the day before ``started`` and open the next one."""
    number = roman_to_int(active.number) + 1
    roman = int_to_roman(number)
    nxt = (
        await session.execute(
            select(Legislature).where(
                Legislature.chamber_id == chamber.id, Legislature.number == roman
            )
        )
    ).scalar_one_or_none()
    active.status = LegislatureStatus.CONCLUDED
    active.end_date = started - timedelta(days=1)
    # Its seats end with it: the new roster opens the new mandates, and an
    # open XV mandate would count a re-elected deputy twice.
    open_mandates = select(Mandate.id).where(
        Mandate.legislature_id == active.id, Mandate.end_date.is_(None)
    )
    await session.execute(
        update(GroupMembership)
        .where(GroupMembership.mandate_id.in_(open_mandates), GroupMembership.end_date.is_(None))
        .values(end_date=active.end_date)
    )
    await session.execute(
        update(Mandate)
        .where(Mandate.legislature_id == active.id, Mandate.end_date.is_(None))
        .values(end_date=active.end_date)
    )
    if nxt is None:
        nxt = Legislature(
            chamber_id=chamber.id,
            number=roman,
            name_ca=f"{roman} legislatura",
            name_es=f"{roman} legislatura",
            name_en=f"{_ordinal_en(number)} legislature",
            start_date=started,
            status=LegislatureStatus.ACTIVE,
        )
        session.add(nxt)
    else:
        nxt.status = LegislatureStatus.ACTIVE
        nxt.start_date = started
        nxt.end_date = None
    await session.commit()
    await session.refresh(nxt)
    log.warning(
        "legislature.transition",
        concluded=active.number,
        concluded_on=active.end_date.isoformat(),
        opened=nxt.number,
        opened_on=started.isoformat(),
    )
    return nxt
