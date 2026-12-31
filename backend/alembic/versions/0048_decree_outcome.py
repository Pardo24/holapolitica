"""A decree-law's fate in Congress, from the BOE; drop leaked LLM reasoning.

``validation_outcome`` ("convalidated" / "repealed") and ``validation_on``
come from the later references of each decree-law's consolidated text in
the BOE ("SE PUBLICA Acuerdo de convalidación, por Resolución de ...").
They cover the decisions of the Diputación Permanente, whose votes are not
in the open-data vote files.

The data step clears the Catalan summaries that stored a reasoning model's
private reasoning (``[{'type': 'thinking', ...}]``) instead of its answer:
16 initiatives and 13 votes since Nov 2026. NULL makes the nightly
language repair translate them again, now reading only the answer.

And it reopens the XV's mandates and group memberships that the automatic
transition of 23 Dec 2026 closed on the legislature's last day: a concluded
legislature keeps its final composition open, as X-XIV always have, and
closing them emptied the XV's hemicycle and groups. Only rows ended exactly
on their legislature's end date are touched; departures before it stay.

Revision ID: 0048_decree_outcome
Revises: 0047_initiative_boe_publication
"""

from __future__ import annotations

import sqlalchemy as sa

from alembic import op

revision: str = "0048_decree_outcome"
down_revision: str | None = "0047_initiative_boe_publication"
branch_labels = None
depends_on = None

_LEAKED = "[{'type': 'thinking'%"


def upgrade() -> None:
    op.add_column("initiatives", sa.Column("validation_outcome", sa.String(16), nullable=True))
    op.add_column("initiatives", sa.Column("validation_on", sa.Date(), nullable=True))
    op.execute("""
        UPDATE group_memberships SET end_date = NULL
        WHERE id IN (
            SELECT gm.id FROM group_memberships gm
            JOIN mandates m ON m.id = gm.mandate_id
            JOIN legislatures l ON l.id = m.legislature_id
            WHERE l.status = 'concluded' AND gm.end_date = l.end_date
        )
        """)
    op.execute("""
        UPDATE mandates SET end_date = NULL
        WHERE id IN (
            SELECT m.id FROM mandates m
            JOIN legislatures l ON l.id = m.legislature_id
            WHERE l.status = 'concluded' AND m.end_date = l.end_date
        )
        """)
    for table in ("initiatives", "votes"):
        op.execute(
            sa.text(
                f"UPDATE {table} SET plain_summary_ca = NULL WHERE plain_summary_ca LIKE :p"
            ).bindparams(p=_LEAKED)
        )


def downgrade() -> None:
    op.drop_column("initiatives", "validation_on")
    op.drop_column("initiatives", "validation_outcome")
