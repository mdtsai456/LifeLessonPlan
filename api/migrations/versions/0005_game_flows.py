"""game flows

Revision ID: 0005
Revises: 0004
"""

import sqlalchemy as sa
from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "game_flows",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("student_id", sa.Integer(), nullable=False),
        sa.Column("revision", sa.Integer(), server_default="1", nullable=False),
        sa.Column("content", sa.String(), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.ForeignKeyConstraint(["student_id"], ["students.id"]),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("student_id"),
        sqlite_autoincrement=True,
    )
    op.create_table(
        "game_flow_configurations",
        sa.Column("game_flow_id", sa.Integer(), nullable=False),
        sa.Column("configuration_id", sa.Integer(), nullable=False),
        sa.ForeignKeyConstraint(["configuration_id"], ["game_configurations.id"]),
        sa.ForeignKeyConstraint(["game_flow_id"], ["game_flows.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("game_flow_id", "configuration_id"),
    )
    op.create_index(
        op.f("ix_game_flow_configurations_configuration_id"),
        "game_flow_configurations",
        ["configuration_id"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        op.f("ix_game_flow_configurations_configuration_id"),
        table_name="game_flow_configurations",
    )
    op.drop_table("game_flow_configurations")
    op.drop_table("game_flows")
