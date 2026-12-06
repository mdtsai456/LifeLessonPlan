"""a generation makes either a model or a picture

Revision ID: 0008
Revises: 0007
"""

import sqlalchemy as sa
from alembic import op

revision = "0008"
down_revision = "0007"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column(
        "generations", sa.Column("output", sa.String(), server_default="model", nullable=False)
    )


def downgrade() -> None:
    op.drop_column("generations", "output")
