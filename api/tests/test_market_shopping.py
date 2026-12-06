"""MarketShopping settings. The search for a possible cart is covered in test_shopping; what
every game shares is covered in test_configurations."""

from typing import Any

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import Engine

from tests.test_configurations import images, key, save
from tests.test_contracts import validator
from tests.test_decision_parkour import models
from tests.test_students import add as add_student
from tests.test_unity import KEY, configuration

VEGETABLE, FRUIT, MEAT, MILK = 1, 2, 3, 4  # the tags every database starts with


def slot(slot_id: str, material_id: int, stock: int = 3) -> dict[str, Any]:
    return {"slot_id": slot_id, "material_id": material_id, "stock": stock}


def condition(kind: str, operator: str, value: int, **subject: int) -> dict[str, Any]:
    return {
        "type": kind,
        "operator": operator,
        "value": value,
        "material_id": None,
        "tag_id": None,
        **subject,
    }


def create(client: TestClient, student_id: int, settings: dict[str, Any]) -> Response:
    body = {
        "game_type": "market_shopping",
        "name": "超市第一關",
        "opening_dialogue": [],
        "ending_dialogue": [],
        "settings": settings,
    }
    response: Response = client.post(
        f"/api/students/{student_id}/configurations", json=body, headers=key()
    )
    return response


@pytest.fixture(autouse=True)
def unity_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("UNITY_API_KEY", KEY)


@pytest.fixture
def student(teacher: TestClient) -> int:
    student_id: int = add_student(teacher).json()["id"]
    return student_id


@pytest.fixture
def goods(teacher: TestClient, engine: Engine) -> dict[str, int]:
    return {
        "cabbage": models(engine, 1, tag_id=VEGETABLE)[0],
        "apple": models(engine, 1, tag_id=FRUIT)[0],
        "pork": models(engine, 1, tag_id=MEAT)[0],
        "milk": models(engine, 1, tag_id=MILK)[0],
    }


def order_list(goods: dict[str, int], **changes: Any) -> dict[str, Any]:
    return {
        "mode": "order_list",
        "slots": [slot("shelf-1", goods["apple"]), slot("milk_fridge-1", goods["milk"])],
        "prices": [],
        "order_list": [goods["milk"], goods["apple"], goods["apple"]],
        "conditions": [],
        **changes,
    }


def budget(goods: dict[str, int], **changes: Any) -> dict[str, Any]:
    return {
        "mode": "budget",
        "slots": [slot("shelf-1", goods["apple"]), slot("meat_fridge-1", goods["pork"], 2)],
        "prices": [
            {"material_id": goods["apple"], "price": 20},
            {"material_id": goods["pork"], "price": 120},
        ],
        "order_list": [],
        "conditions": [condition("total_amount", "lte", 300)],
        **changes,
    }


def refused(response: Response, message: str) -> bool:
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "validation_error"
    return message in response.text


def test_the_three_modes_can_be_created_and_read_back(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    mixed = budget(goods, mode="order_list_budget", order_list=[goods["pork"]])
    for settings in (order_list(goods), budget(goods), mixed):
        created = create(teacher, student, settings)
        assert created.status_code == 201, created.text
        read = teacher.get(f"/api/configurations/{created.json()['id']}").json()
        assert (read["game_type"], read["schema_version"]) == ("market_shopping", 1)
        assert read["settings"] == settings


def test_every_slot_of_the_supermarket_can_be_filled_to_the_brim(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    areas = {
        "shelf": (21, "apple"),
        "vegetable_fridge": (4, "cabbage"),
        "fruit_stand": (8, "apple"),
        "meat_fridge": (4, "pork"),
        "milk_fridge": (2, "milk"),
    }
    slots = [
        slot(f"{area}-{number}", goods[product], 10)
        for area, (count, product) in areas.items()
        for number in range(1, count + 1)
    ]
    assert len(slots) == 39

    response = create(teacher, student, order_list(goods, slots=slots))

    assert response.status_code == 201, response.text


@pytest.mark.parametrize(
    ("bad_slot", "message"),
    [
        (("shelf-22", "apple", 1), "沒有 shelf-22 這個插槽"),
        (("shelf-0", "apple", 1), "沒有 shelf-0 這個插槽"),
        (("freezer-1", "apple", 1), "沒有 freezer-1 這個插槽"),
        (("shelf-1", "milk", 1), "同一個插槽不能設定兩次"),
        (("vegetable_fridge-1", "apple", 1), "插槽 vegetable_fridge-1 只能放「蔬菜類」的商品"),
        (("fruit_stand-8", "pork", 1), "插槽 fruit_stand-8 只能放「水果類」的商品"),
        (("meat_fridge-4", "milk", 1), "插槽 meat_fridge-4 只能放「肉類」的商品"),
        (("milk_fridge-2", "cabbage", 1), "插槽 milk_fridge-2 只能放「牛奶類」的商品"),
    ],
)
def test_slots_must_exist_once_and_respect_their_area(
    teacher: TestClient,
    student: int,
    goods: dict[str, int],
    bad_slot: tuple[str, str, int],
    message: str,
) -> None:
    slot_id, product, stock = bad_slot
    slots = [*order_list(goods)["slots"], slot(slot_id, goods[product], stock)]
    assert refused(create(teacher, student, order_list(goods, slots=slots)), message)


def test_the_shelf_takes_any_category_and_a_product_may_fill_several_slots(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    slots = [
        slot("shelf-1", goods["pork"]),
        slot("shelf-21", goods["milk"]),
        slot("meat_fridge-1", goods["pork"]),
        slot("shelf-2", goods["apple"]),
    ]
    assert create(teacher, student, order_list(goods, slots=slots)).status_code == 201


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"slots": []}, "settings.slots"),
        ({"mode": "free"}, "settings.mode"),
        ({"cart": 1}, "settings.cart"),
        (
            {"conditions": [{"type": "total", "operator": "eq", "value": 1}]},
            "settings.conditions.0.type",
        ),
        (
            {"conditions": [{"type": "total_amount", "operator": "gt", "value": 1}]},
            "settings.conditions.0.operator",
        ),
        (
            {"conditions": [{"type": "total_amount", "operator": "eq", "value": -1}]},
            "settings.conditions.0.value",
        ),
        (
            {"conditions": [{"type": "total_amount", "operator": "eq", "value": 100001}]},
            "settings.conditions.0.value",
        ),
        (
            {"conditions": [{"type": "total_quantity", "operator": "gte", "value": 1}] * 11},
            "settings.conditions",
        ),
    ],
)
def test_each_shape_rule_names_the_field(
    teacher: TestClient, student: int, goods: dict[str, int], change: dict[str, Any], field: str
) -> None:
    response = create(teacher, student, budget(goods, **change))
    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]


@pytest.mark.parametrize(("stock", "status"), [(0, 422), (1, 201), (10, 201), (11, 422)])
def test_stock_is_from_one_to_the_most_a_slot_holds(
    teacher: TestClient, student: int, goods: dict[str, int], stock: int, status: int
) -> None:
    slots = [slot("shelf-1", goods["apple"], stock), slot("milk_fridge-1", goods["milk"])]
    settings = order_list(goods, slots=slots, order_list=[goods["apple"]])
    assert create(teacher, student, settings).status_code == status


@pytest.mark.parametrize(("price", "status"), [(-1, 422), (0, 201), (10000, 201), (10001, 422)])
def test_a_price_is_a_whole_number_from_zero(
    teacher: TestClient, student: int, goods: dict[str, int], price: int, status: int
) -> None:
    prices = [
        {"material_id": goods["apple"], "price": price},
        {"material_id": goods["pork"], "price": 120},
    ]
    settings = budget(goods, prices=prices, conditions=[condition("total_quantity", "gte", 1)])
    assert create(teacher, student, settings).status_code == status
    half = [{**prices[0], "price": 19.5}, prices[1]]
    assert create(teacher, student, budget(goods, prices=half)).status_code == 422


def test_what_each_mode_must_and_must_not_have(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    a_condition = [condition("total_quantity", "gte", 1)]
    list_message = "購物清單在有清單的模式至少一項，在 BudgetMode 必須是空的"
    condition_message = "條件在有預算的模式至少一個，在 OrderList 模式必須是空的"
    price_message = "有預算的模式中，每個商品都要設定價格"
    mixed = budget(goods, mode="order_list_budget", order_list=[goods["apple"]])

    cases = [
        (order_list(goods, order_list=[]), list_message),
        (order_list(goods, conditions=a_condition), condition_message),
        (budget(goods, order_list=[goods["apple"]]), list_message),
        (budget(goods, conditions=[]), condition_message),
        (budget(goods, prices=budget(goods)["prices"][:1]), price_message),
        ({**mixed, "order_list": []}, list_message),
        ({**mixed, "conditions": []}, condition_message),
        ({**mixed, "prices": []}, price_message),
    ]
    for settings, message in cases:
        assert refused(create(teacher, student, settings), message)

    # Prices are optional when there is only a list.
    priced = order_list(goods, prices=[{"material_id": goods["apple"], "price": 20}])
    assert create(teacher, student, priced).status_code == 201


def test_prices_lists_and_conditions_only_name_products_on_the_shelves(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    absent = goods["cabbage"]
    message = f"素材 {absent} 沒有放在任何插槽"
    cases = [
        order_list(goods, order_list=[absent]),
        order_list(goods, prices=[{"material_id": absent, "price": 5}]),
        budget(goods, conditions=[condition("product_quantity", "gte", 1, material_id=absent)]),
    ]
    for settings in cases:
        assert refused(create(teacher, student, settings), message)

    twice = [{"material_id": goods["apple"], "price": 20}] * 2
    assert refused(
        create(teacher, student, order_list(goods, prices=twice)), "同一個商品只能有一個價格"
    )


def test_a_condition_names_a_product_or_a_category_only_when_its_type_needs_one(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    apple = goods["apple"]
    product_message = "只有商品數量條件要指定商品，而且一定要指定"
    category_message = "只有分類條件要指定分類，而且一定要指定"
    cases = [
        (condition("product_quantity", "gte", 1), product_message),
        (condition("total_amount", "lte", 100, material_id=apple), product_message),
        (condition("category_quantity", "gte", 1), category_message),
        (condition("category_subtotal", "lte", 100), category_message),
        (condition("total_quantity", "gte", 1, tag_id=FRUIT), category_message),
        (
            condition("product_quantity", "gte", 1, material_id=apple, tag_id=FRUIT),
            category_message,
        ),
    ]
    for bad, message in cases:
        assert refused(create(teacher, student, budget(goods, conditions=[bad])), message)

    unknown_tag = [condition("category_quantity", "eq", 0, tag_id=9999)]
    assert refused(create(teacher, student, budget(goods, conditions=unknown_tag)), "沒有 Tag 9999")


def test_a_category_condition_needs_a_product_of_that_category_on_display(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    only_apples = {
        "slots": [slot("shelf-1", goods["apple"])],
        "prices": [{"material_id": goods["apple"], "price": 20}],
    }
    meat = [condition("category_quantity", "eq", 0, tag_id=MEAT)]
    fruit = [condition("category_quantity", "gte", 1, tag_id=FRUIT)]

    assert refused(
        create(teacher, student, budget(goods, **only_apples, conditions=meat)),
        "分類條件只能選用已上架商品的分類，沒有商品屬於「肉類」",
    )
    milk = [condition("category_quantity", "gte", 1, tag_id=MILK)]  # apples and pork on display
    assert refused(
        create(teacher, student, budget(goods, conditions=milk)),
        "分類條件只能選用已上架商品的分類，沒有商品屬於「牛奶類」",
    )
    assert (
        create(teacher, student, budget(goods, **only_apples, conditions=fruit)).status_code == 201
    )


def test_the_list_cannot_ask_for_more_than_the_stock_of_all_its_slots(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    apple = goods["apple"]
    slots = [slot("shelf-1", apple, 2), slot("fruit_stand-1", apple, 1)]

    exactly = create(teacher, student, order_list(goods, slots=slots, order_list=[apple] * 3))
    one_more = create(teacher, student, order_list(goods, slots=slots, order_list=[apple] * 4))

    assert exactly.status_code == 201
    assert refused(one_more, f"購物清單要買的素材 {apple} 比庫存還多")


def test_a_task_nobody_could_finish_cannot_be_saved(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    impossible = "沒有任何一種買法能滿足全部條件，學生無法過關"
    apple = goods["apple"]  # the shop has 3 apples at 20 and 2 pork at 120

    cases = [
        [condition("product_quantity", "gte", 4, material_id=apple)],
        [condition("category_quantity", "eq", 3, tag_id=MEAT)],
        [condition("total_amount", "lte", 19)],
        [condition("total_quantity", "gte", 6)],
        [
            condition("category_quantity", "eq", 2, tag_id=MEAT),
            condition("total_amount", "lte", 239),
        ],
    ]
    for conditions in cases:
        assert refused(create(teacher, student, budget(goods, conditions=conditions)), impossible)
    assert teacher.get(f"/api/students/{student}/configurations").json()["items"] == []

    possible = [
        [condition("product_quantity", "gte", 3, material_id=apple)],
        [condition("category_quantity", "eq", 2, tag_id=MEAT)],
        [condition("category_subtotal", "lte", 60, tag_id=FRUIT)],
        [condition("total_amount", "lte", 20)],
        [condition("total_quantity", "gte", 5)],
        [
            condition("category_quantity", "eq", 2, tag_id=MEAT),
            condition("total_amount", "lte", 240),
        ],
    ]
    for conditions in possible:
        assert create(teacher, student, budget(goods, conditions=conditions)).status_code == 201


def test_in_the_mixed_mode_the_list_counts_toward_the_conditions(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    mixed = budget(goods, mode="order_list_budget", order_list=[goods["pork"], goods["apple"]])

    too_tight = create(
        teacher, student, {**mixed, "conditions": [condition("total_amount", "lte", 139)]}
    )
    just_enough = create(
        teacher, student, {**mixed, "conditions": [condition("total_amount", "lte", 140)]}
    )

    assert refused(too_tight, "沒有任何一種買法能滿足全部條件")
    assert just_enough.status_code == 201


def test_materials_must_be_models_this_teacher_may_use(
    teacher: TestClient, other: TestClient, student: int, goods: dict[str, int], engine: Engine
) -> None:
    image = images(teacher, 1)[0]
    # `other` is the second teacher, so its ID is 2.
    private = models(engine, 1, created_by=2, is_private=True)[0]
    shared = models(engine, 1, created_by=2)[0]

    for bad in (image, 9999, private):
        slots = [slot("shelf-1", bad)]
        response = create(teacher, student, order_list(goods, slots=slots, order_list=[bad]))
        assert refused(response, f"素材 {bad} 無法使用")
    slots = [slot("shelf-1", shared)]
    accepted = create(teacher, student, order_list(goods, slots=slots, order_list=[shared]))
    assert accepted.status_code == 201


def test_a_product_on_a_shelf_cannot_be_deleted_until_it_is_taken_off(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    created = create(teacher, student, order_list(goods)).json()
    apple, milk = goods["apple"], goods["milk"]

    assert teacher.delete(f"/api/materials/{apple}").status_code == 409

    only_milk = order_list(goods, slots=[slot("milk_fridge-1", milk)], order_list=[milk])
    assert save(teacher, created, settings=only_milk).status_code == 200
    assert teacher.delete(f"/api/materials/{apple}").status_code == 204


def test_an_update_is_checked_like_a_new_configuration(
    teacher: TestClient, student: int, goods: dict[str, int]
) -> None:
    created = create(teacher, student, budget(goods)).json()

    response = save(
        teacher, created, settings=budget(goods, conditions=[condition("total_amount", "lte", 19)])
    )

    assert refused(response, "沒有任何一種買法能滿足全部條件")
    assert teacher.get(f"/api/configurations/{created['id']}").json()["revision"] == 1


def test_unity_reads_the_settings_and_each_products_category_but_no_student_name(
    teacher: TestClient, client: TestClient, student: int, goods: dict[str, int]
) -> None:
    conditions = [
        condition("category_quantity", "gte", 1, tag_id=MEAT),
        condition("total_amount", "lte", 300),
    ]
    created = create(teacher, student, budget(goods, conditions=conditions)).json()

    read = configuration(client, created["id"])

    assert read.status_code == 200
    body = read.json()
    validator("market-shopping").validate(body["settings"])
    assert (body["game_type"], body["schema_version"]) == ("market_shopping", 1)
    categories = {m["material_id"]: (m["tag_id"], m["tag_name"]) for m in body["materials"]}
    assert categories == {goods["apple"]: (FRUIT, "水果類"), goods["pork"]: (MEAT, "肉類")}
    assert "display_name" not in read.text
