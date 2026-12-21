"""An initiative is unique per legislature, not per chamber.

The Congreso restarts expediente numbers every legislature: the XVI's first
bill is 121/000001 again. With the old (chamber, official_id) key the
importer would have overwritten the XV bill with that number with the new
one. All rows so far are the XV's (legislature 1), so no duplicates exist.

Revision ID: 0046_initiative_unique_per_legislature
Revises: 0045_interest_declarations
"""

from __future__ import annotations

from alembic import op

revision: str = "0046_initiative_unique_per_legislature"
down_revision: str | None = "0045_interest_declarations"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_constraint("uq_initiative_chamber_official_id", "initiatives", type_="unique")
    op.create_unique_constraint(
        "uq_initiative_chamber_legislature_official_id",
        "initiatives",
        ["chamber_id", "legislature_id", "official_id"],
    )


def downgrade() -> None:
    op.drop_constraint(
        "uq_initiative_chamber_legislature_official_id", "initiatives", type_="unique"
    )
    op.create_unique_constraint(
        "uq_initiative_chamber_official_id", "initiatives", ["chamber_id", "official_id"]
    )
