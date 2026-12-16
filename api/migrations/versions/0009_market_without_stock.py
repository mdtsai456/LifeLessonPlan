"""market shopping has no stock and no conditions on how many are bought

Revision ID: 0009
Revises: 0008
"""

import json
from collections.abc import Callable
from typing import Any

import sqlalchemy as sa
from alembic import op

revision = "0009"
down_revision = "0008"
branch_labels = None
depends_on = None

AMOUNTS = ("category_subtotal", "total_amount")


def without_stock(settings: dict[str, Any]) -> None:
    for slot in settings["slots"]:
        del slot["stock"]
    kept = [c for c in settings["conditions"] if c["type"] in AMOUNTS]
    for condition in kept:
        del condition["material_id"]
    if not kept and settings["mode"] != "order_list":
        # These modes need a condition; this one always holds, so the game stays playable.
        kept = [{"type": "total_amount", "operator": "gte", "value": 0, "tag_id": None}]
    settings["conditions"] = kept


def with_stock(settings: dict[str, Any]) -> None:
    """The stocks and the dropped conditions are gone; this only restores the old shape."""
    for slot in settings["slots"]:
        slot["stock"] = 1
    for condition in settings["conditions"]:
        condition["material_id"] = None


def rewrite(change: Callable[[dict[str, Any]], None], before: int, after: int) -> None:
    connection = op.get_bind()
    rows = connection.execute(
        sa.text(
            "SELECT id, content FROM game_configurations "
            "WHERE game_type = 'market_shopping' AND schema_version = :before"
        ),
        {"before": before},
    ).all()
    for configuration_id, content in rows:
        stored = json.loads(content)
        change(stored["settings"])
        connection.execute(
            sa.text(
                "UPDATE game_configurations SET content = :content, schema_version = :after "
                "WHERE id = :id"
            ),
            {
                "content": json.dumps(stored, ensure_ascii=False),
                "after": after,
                "id": configuration_id,
            },
        )


def upgrade() -> None:
    rewrite(without_stock, 1, 2)


def downgrade() -> None:
    rewrite(with_stock, 2, 1)
