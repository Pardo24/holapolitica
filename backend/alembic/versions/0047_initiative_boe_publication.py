"""When and as what an approved initiative was published in the BOE.

``boe_title`` is the norm's official title ("Ley 8/2026, de 3 de junio,
de ..."), which carries its number; ``boe_published_on`` the day the BOE
published it. With ``boe_entry_in_force`` they make the /seguiment tracker:
approved by Congress, published, in force.

Revision ID: 0047_initiative_boe_publication
Revises: 0046_initiative_unique_per_legislature
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0047_initiative_boe_publication"
down_revision: str | None = "0046_initiative_unique_per_legislature"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("initiatives", sa.Column("boe_title", sa.Text(), nullable=True))
    op.add_column("initiatives", sa.Column("boe_published_on", sa.Date(), nullable=True))


def downgrade() -> None:
    op.drop_column("initiatives", "boe_published_on")
    op.drop_column("initiatives", "boe_title")
