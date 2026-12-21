"""Alembic stores the current revision in alembic_version.version_num, a
VARCHAR(32). A longer id fails the migration at the very end, and the API
container cannot start (2026-12-21, "0046_initiative_unique_per_legislature")."""

from __future__ import annotations

import re
from pathlib import Path

VERSIONS = Path(__file__).resolve().parent.parent / "alembic" / "versions"


def test_every_revision_id_fits_alembic_version() -> None:
    ids = {
        path.name: m.group(1)
        for path in VERSIONS.glob("*.py")
        if (m := re.search(r'^revision: str = "([^"]+)"', path.read_text(encoding="utf-8"), re.M))
    }
    assert ids, "no migrations found"
    too_long = {name: rev for name, rev in ids.items() if len(rev) > 32}
    assert too_long == {}
