"""The MarketShopping check: is there a cart that meets every condition?"""

import itertools
import random

import pytest

from app.shopping import Condition, Product, TooComplex, can_be_completed, holds

APPLE = Product(material_id=1, tag_id=10, price=20)
PORK = Product(material_id=2, tag_id=20, price=120)
MILK = Product(material_id=3, tag_id=30, price=45)
SHOP = [APPLE, PORK, MILK]


def possible(*conditions: Condition, products: list[Product] = SHOP) -> bool:
    return can_be_completed(products, conditions, max_work=100_000)


def test_with_no_conditions_any_one_product_is_enough() -> None:
    assert possible()
    assert not possible(products=[])


@pytest.mark.parametrize(
    ("condition", "expected"),
    [
        (Condition("category_subtotal", "lte", 120, tag_id=20), True),
        (Condition("category_subtotal", "eq", 600, tag_id=20), True),
        (Condition("category_subtotal", "eq", 100, tag_id=20), False),
        (Condition("category_subtotal", "gte", 99999, tag_id=20), True),
        (Condition("total_amount", "lte", 20), True),
        (Condition("total_amount", "lte", 19), False),
        (Condition("total_amount", "eq", 0), False),
        (Condition("total_amount", "eq", 65), True),
        (Condition("total_amount", "eq", 70), False),
        (Condition("total_amount", "eq", 1000), True),
        (Condition("total_amount", "gte", 100000), True),
    ],
)
def test_one_condition_at_its_edge(condition: Condition, expected: bool) -> None:
    assert possible(condition) is expected


def test_conditions_are_all_required_together() -> None:
    two_pork = Condition("category_subtotal", "gte", 240, tag_id=20)
    cheap = Condition("total_amount", "lte", 239)
    assert possible(two_pork) and possible(cheap)
    assert not possible(two_pork, cheap)
    assert possible(two_pork, Condition("total_amount", "lte", 240))


def test_a_category_nobody_sells_can_only_be_asked_for_nothing() -> None:
    assert possible(Condition("category_subtotal", "eq", 0, tag_id=99))
    assert not possible(Condition("category_subtotal", "gte", 1, tag_id=99))


def test_something_free_is_enough_of_a_cart() -> None:
    free = [Product(material_id=1, tag_id=10, price=0), PORK]
    assert possible(Condition("total_amount", "eq", 0), products=free)
    assert not possible(Condition("total_amount", "eq", 0), products=[PORK])


def test_the_order_list_counts_toward_the_conditions() -> None:
    ordered = [Product(1, 10, 20, at_least=2), PORK, MILK]
    assert not possible(Condition("total_amount", "lte", 39), products=ordered)
    assert possible(Condition("total_amount", "lte", 40), products=ordered)
    assert not possible(Condition("category_subtotal", "eq", 20, tag_id=10), products=ordered)


def test_too_much_work_is_reported_instead_of_running_on() -> None:
    many = [Product(n, 10, 7 + n) for n in range(1, 12)]
    conditions = [
        Condition("category_subtotal", "lte", 5000, tag_id=10),
        Condition("total_amount", "eq", 4999),
    ]
    with pytest.raises(TooComplex):
        can_be_completed(many, conditions, max_work=10)


MOST = 9  # enough of one product to pass every threshold the test below draws


def brute_force(products: list[Product], conditions: list[Condition]) -> bool:
    for counts in itertools.product(*(range(p.at_least, p.at_least + MOST + 1) for p in products)):
        if sum(counts) < 1:
            continue
        bought = list(zip(products, counts, strict=True))

        def actual(c: Condition) -> int:
            return sum(
                p.price * n
                for p, n in bought  # noqa: B023
                if c.tag_id is None or p.tag_id == c.tag_id
            )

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
                price=rng.choice([0, 5, 10, 15, 25]),
                at_least=rng.randint(0, 1),
            )
            for n in range(1, rng.randint(2, 4))
        ]
        conditions = []
        for _ in range(rng.randint(0, 4)):
            kind = rng.choice(["category_subtotal", "total_amount"])
            conditions.append(
                Condition(
                    type=kind,  # type: ignore[arg-type]
                    operator=rng.choice(["eq", "gte", "lte"]),
                    value=rng.randint(0, 40),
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
