"""failed logins are counted in memory, per source address and account

Revision ID: 0009
Revises: 0008
"""

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.drop_column("teachers", "failed_login_count")
    op.drop_column("teachers", "failed_login_window_start")
    op.drop_column("teachers", "locked_until")


def downgrade() -> None:
    op.add_column(
        "teachers",
        sa.Column("failed_login_count", sa.Integer(), server_default="0", nullable=False),
    )
    op.add_column("teachers", sa.Column("failed_login_window_start", sa.DateTime(), nullable=True))
    op.add_column("teachers", sa.Column("locked_until", sa.DateTime(), nullable=True))
