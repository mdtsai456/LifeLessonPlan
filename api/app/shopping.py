"""Whether a MarketShopping task can be finished: is there any cart that meets every condition?

A cart is how many of each product is bought. The search keeps, for every reachable number of
items, the set of reachable totals as the bits of one integer, so it stays exact without trying
carts one by one.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

Operator = Literal["eq", "gte", "lte"]
Subject = Literal[
    "product_quantity", "category_quantity", "category_subtotal", "total_quantity", "total_amount"
]

# Reachable carts: number of items -> the amounts reachable with that many, one bit per dollar.
Carts = dict[int, int]


@dataclass(frozen=True)
class Product:
    material_id: int
    tag_id: int
    stock: int
    price: int
    at_least: int = 0  # already required by the order list


@dataclass(frozen=True)
class Condition:
    type: Subject
    operator: Operator
    value: int
    material_id: int | None = None
    tag_id: int | None = None


class TooComplex(Exception):
    """The conditions need more work to check than the server allows."""


def holds(operator: Operator, actual: int, value: int) -> bool:
    return {"eq": actual == value, "gte": actual >= value, "lte": actual <= value}[operator]


def allowed_bits(conditions: Sequence[Condition], cap: int) -> int:
    """The amounts from 0 to `cap` that meet every one of the conditions, as bits."""
    bits = 0
    for amount in range(cap + 1):
        if all(holds(c.operator, amount, c.value) for c in conditions):
            bits |= 1 << amount
    return bits


def can_be_completed(
    products: Sequence[Product], conditions: Sequence[Condition], max_work: int
) -> bool:
    quantities = [c.value for c in conditions if c.type.endswith("quantity")]
    amounts = [c.value for c in conditions if c.type in ("category_subtotal", "total_amount")]
    # Anything above every threshold compares the same, so counts and amounts stop growing here.
    most_items = max([1, *quantities]) + 1
    cap = max([0, *amounts]) + 1 if amounts else 0
    full = (1 << (cap + 1)) - 1
    work = 0

    def shifted(bits: int, by: int) -> int:
        moved = bits << by
        return (moved & full) | (1 << cap if moved >> (cap + 1) else 0)

    def add(carts: Carts, items: int, bits: int) -> None:
        items = min(items, most_items)
        carts[items] = carts.get(items, 0) | bits

    def with_product(carts: Carts, product: Product) -> Carts:
        own = [c for c in conditions if c.material_id == product.material_id]
        result: Carts = {}
        for count in range(product.at_least, product.stock + 1):
            if all(holds(c.operator, count, c.value) for c in own):
                for items, bits in carts.items():
                    add(result, items + count, shifted(bits, count * product.price))
        return result

    def combined(carts: Carts, others: Carts) -> Carts:
        """Every cart of one together with every cart of the other."""
        nonlocal work
        result: Carts = {}
        for items, bits in carts.items():
            for more, extra in others.items():
                amount = 0
                while extra:
                    if extra & 1:
                        work += 1
                        if work > max_work:
                            raise TooComplex
                        add(result, items + more, shifted(bits, amount))
                    extra >>= 1
                    amount += 1
        return result

    carts: Carts = {0: 1}
    constrained = {c.tag_id for c in conditions if c.tag_id is not None}
    for product in products:
        if product.tag_id not in constrained:
            carts = with_product(carts, product)
    for tag_id in constrained:
        category: Carts = {0: 1}
        for product in products:
            if product.tag_id == tag_id:
                category = with_product(category, product)
        own = [c for c in conditions if c.tag_id == tag_id]
        counts = [c for c in own if c.type == "category_quantity"]
        subtotals = allowed_bits([c for c in own if c.type == "category_subtotal"], cap)
        category = {
            items: bits & subtotals
            for items, bits in category.items()
            if all(holds(c.operator, items, c.value) for c in counts)
        }
        carts = combined(carts, category)

    total_counts = [c for c in conditions if c.type == "total_quantity"]
    totals = allowed_bits([c for c in conditions if c.type == "total_amount"], cap)
    return any(
        items >= 1
        and bits & totals
        and all(holds(c.operator, items, c.value) for c in total_counts)
        for items, bits in carts.items()
    )
