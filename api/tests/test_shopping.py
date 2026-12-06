"""The MarketShopping check: is there a cart that meets every condition?"""

import itertools
import random

import pytest

from app.shopping import Condition, Product, TooComplex, can_be_completed, holds

APPLE = Product(material_id=1, tag_id=10, stock=3, price=20)
PORK = Product(material_id=2, tag_id=20, stock=2, price=120)
MILK = Product(material_id=3, tag_id=30, stock=1, price=45)
SHOP = [APPLE, PORK, MILK]


def possible(*conditions: Condition, products: list[Product] = SHOP) -> bool:
    return can_be_completed(products, conditions, max_work=100_000)


def test_with_no_conditions_any_one_product_is_enough() -> None:
    assert possible()
    assert not possible(products=[])
    assert not possible(products=[Product(material_id=1, tag_id=10, stock=0, price=20)])


@pytest.mark.parametrize(
    ("condition", "expected"),
    [
        (Condition("product_quantity", "gte", 3, material_id=1), True),
        (Condition("product_quantity", "gte", 4, material_id=1), False),
        (Condition("product_quantity", "eq", 0, material_id=1), True),
        (Condition("category_quantity", "eq", 2, tag_id=20), True),
        (Condition("category_quantity", "eq", 3, tag_id=20), False),
        (Condition("category_subtotal", "lte", 100, tag_id=20), True),
        (Condition("category_subtotal", "eq", 240, tag_id=20), True),
        (Condition("category_subtotal", "eq", 100, tag_id=20), False),
        (Condition("total_quantity", "gte", 6, None), True),
        (Condition("total_quantity", "gte", 7, None), False),
        (Condition("total_quantity", "lte", 0, None), False),
        (Condition("total_amount", "lte", 20, None), True),
        (Condition("total_amount", "lte", 19, None), False),
        (Condition("total_amount", "eq", 345, None), True),
        (Condition("total_amount", "eq", 346, None), False),
        (Condition("total_amount", "gte", 345, None), True),
        (Condition("total_amount", "gte", 346, None), False),
    ],
)
def test_one_condition_at_its_edge(condition: Condition, expected: bool) -> None:
    assert possible(condition) is expected


def test_conditions_are_all_required_together() -> None:
    two_pork = Condition("category_quantity", "eq", 2, tag_id=20)
    cheap = Condition("total_amount", "lte", 239, None)
    assert possible(two_pork) and possible(cheap)
    assert not possible(two_pork, cheap)
    assert possible(two_pork, Condition("total_amount", "lte", 240, None))


def test_a_category_nobody_stocks_can_only_be_asked_for_zero() -> None:
    assert possible(Condition("category_quantity", "eq", 0, tag_id=99))
    assert not possible(Condition("category_quantity", "gte", 1, tag_id=99))


def test_the_order_list_counts_toward_the_conditions() -> None:
    ordered = [Product(1, 10, 3, 20, at_least=2), PORK, MILK]
    assert not possible(Condition("total_amount", "lte", 39, None), products=ordered)
    assert possible(Condition("total_amount", "lte", 40, None), products=ordered)
    assert not possible(Condition("product_quantity", "lte", 1, material_id=1), products=ordered)


def test_too_much_work_is_reported_instead_of_running_on() -> None:
    many = [Product(n, 10, 10, 7 + n) for n in range(1, 12)]
    conditions = [
        Condition("category_subtotal", "lte", 5000, tag_id=10),
        Condition("total_amount", "eq", 4999, None),
    ]
    with pytest.raises(TooComplex):
        can_be_completed(many, conditions, max_work=10)


def brute_force(products: list[Product], conditions: list[Condition]) -> bool:
    for counts in itertools.product(*(range(p.at_least, p.stock + 1) for p in products)):
        if sum(counts) < 1:
            continue
        bought = list(zip(products, counts, strict=True))

        def actual(c: Condition) -> int:
            chosen = [
                (p, n)
                for p, n in bought  # noqa: B023
                if (c.material_id is None or p.material_id == c.material_id)
                and (c.tag_id is None or p.tag_id == c.tag_id)
            ]
            if c.type.endswith("quantity"):
                return sum(n for _, n in chosen)
            return sum(p.price * n for p, n in chosen)

        if all(holds(c.operator, actual(c), c.value) for c in conditions):
            return True
    return False


def test_it_agrees_with_trying_every_cart() -> None:
    rng = random.Random(20261206)
    answers = set()
    for _ in range(400):
        products = [
            Product(
                material_id=n,
                tag_id=rng.choice([10, 20, 30]),
                stock=rng.randint(0, 3),
                price=rng.choice([0, 5, 10, 15, 25]),
                at_least=0,
            )
            for n in range(1, rng.randint(2, 5))
        ]
        products = [
            Product(p.material_id, p.tag_id, p.stock, p.price, rng.randint(0, min(1, p.stock)))
            for p in products
        ]
        conditions = []
        for _ in range(rng.randint(0, 4)):
            kind = rng.choice(
                [
                    "product_quantity",
                    "category_quantity",
                    "category_subtotal",
                    "total_quantity",
                    "total_amount",
                ]
            )
            conditions.append(
                Condition(
                    type=kind,  # type: ignore[arg-type]
                    operator=rng.choice(["eq", "gte", "lte"]),
                    value=rng.randint(0, 6) if kind.endswith("quantity") else rng.randint(0, 80),
                    material_id=rng.choice(products).material_id
                    if kind == "product_quantity"
                    else None,
                    tag_id=rng.choice([10, 20, 30, 40]) if kind.startswith("category") else None,
                )
            )
        expected = brute_force(products, conditions)
        assert can_be_completed(products, conditions, max_work=1_000_000) is expected, (
            products,
            conditions,
        )
        answers.add(expected)
    assert answers == {True, False}
