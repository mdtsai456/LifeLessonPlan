"""A refused request says which limit it broke, in the message the teacher is shown."""

from typing import Any
from uuid import uuid4

from fastapi.testclient import TestClient

from tests.test_configurations import create, images
from tests.test_market_shopping import budget, condition, goods, slot  # noqa: F401 - fixtures
from tests.test_market_shopping import create as create_market
from tests.test_students import add as add_student


def message(response: Any) -> str:
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "validation_error"
    return str(response.json()["message"])


def test_a_field_over_its_limit_is_named_with_the_limit(teacher: TestClient) -> None:
    assert message(add_student(teacher, "字" * 51)) == (
        "請求內容不合規則：display_name 最多 50 個字"
    )
    assert message(add_student(teacher, "  ")) == "請求內容不合規則：display_name 至少 1 個字"
    missing = teacher.post("/api/students", json={}, headers={"Idempotency-Key": str(uuid4())})
    assert message(missing) == "請求內容不合規則：display_name 必填"


def test_a_setting_outside_its_range_is_named_with_the_range(
    teacher: TestClient,
    student: int,  # noqa: F811
) -> None:
    ids = images(teacher)

    assert message(create(teacher, student, ids, settings={"memory_seconds": 0})) == (
        "遊戲設定不合規則：settings.memory_seconds 要大於 0"
    )
    assert message(create(teacher, student, ids, settings={"pair_material_ids": ids[:2]})) == (
        "遊戲設定不合規則：settings.pair_material_ids 至少 4 項"
    )
    too_many_lines = create(
        teacher, student, ids, opening_dialogue=[{"speaker": "teacher", "text": "好"}] * 21
    )
    assert message(too_many_lines) == "請求內容不合規則：opening_dialogue 最多 20 項"
    no_lines = create(teacher, student, ids, ending_dialogue=[])
    assert message(no_lines) == "請求內容不合規則：ending_dialogue 至少 1 項"


def test_a_rule_across_fields_is_told_in_its_own_words(
    teacher: TestClient,
    student: int,  # noqa: F811
    goods: dict[str, int],  # noqa: F811
) -> None:
    apple = goods["apple"]
    twice = budget(goods, slots=[slot("shelf-1", apple), slot("shelf-1", apple)])
    assert message(create_market(teacher, student, twice)) == (
        "遊戲設定不合規則：同一個插槽不能設定兩次"
    )
    expensive = budget(goods, conditions=[condition("total_amount", "lte", 100001)])
    assert message(create_market(teacher, student, expensive)) == (
        "遊戲設定不合規則：settings.conditions.0.value 不能大於 100000"
    )
