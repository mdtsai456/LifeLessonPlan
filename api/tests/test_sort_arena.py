"""SortArena settings. What every game shares is covered in test_configurations."""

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


def categories(ids: list[int], sizes: list[int]) -> list[dict[str, Any]]:
    """One category per size, taking that many of the IDs in turn."""
    result, start = [], 0
    for number, size in enumerate(sizes, 1):
        result.append({"name": f"分類{number}", "material_ids": ids[start : start + size]})
        start += size
    return result


def create(client: TestClient, student_id: int, settings: dict[str, Any]) -> Response:
    body = {
        "game_type": "sort_arena",
        "name": "分類第一關",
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
def ids(teacher: TestClient, engine: Engine) -> list[int]:
    return models(engine, 16)


def test_create_and_read(teacher: TestClient, student: int, ids: list[int]) -> None:
    settings = {"categories": categories(ids, [2, 1, 3])}

    created = create(teacher, student, settings)

    assert created.status_code == 201
    read = teacher.get(f"/api/configurations/{created.json()['id']}").json()
    assert (read["game_type"], read["schema_version"]) == ("sort_arena", 1)
    assert read["settings"] == settings
    listed = teacher.get(
        f"/api/students/{student}/configurations", params={"game_type": "sort_arena"}
    ).json()["items"]
    assert [item["id"] for item in listed] == [created.json()["id"]]


@pytest.mark.parametrize(
    "sizes",
    [[1, 1, 1], [3, 3, 3], [1, 1, 1, 1], [3, 3, 3, 3], [1, 1, 1, 1, 1], [3, 3, 3, 3, 3], [7, 1, 1]],
)
def test_the_fewest_and_the_most_models_for_each_number_of_goals_are_accepted(
    teacher: TestClient, student: int, ids: list[int], sizes: list[int]
) -> None:
    assert create(teacher, student, {"categories": categories(ids, sizes)}).status_code == 201


@pytest.mark.parametrize(
    ("sizes", "message"),
    [
        ([4, 3, 3], "3 個球門最多 9 個模型"),
        ([4, 3, 3, 3], "4 個球門最多 12 個模型"),
        ([4, 3, 3, 3, 3], "5 個球門最多 15 個模型"),
    ],
)
def test_more_models_than_three_per_goal_are_refused(
    teacher: TestClient, student: int, ids: list[int], sizes: list[int], message: str
) -> None:
    response = create(teacher, student, {"categories": categories(ids, sizes)})
    assert response.status_code == 422
    assert message in response.text


@pytest.mark.parametrize(
    ("sizes", "field"),
    [
        ([1, 1], "settings.categories"),
        ([1, 1, 1, 1, 1, 1], "settings.categories"),
        ([1, 0, 1], "settings.categories.1.material_ids"),
    ],
)
def test_the_number_of_goals_and_an_empty_category_are_refused(
    teacher: TestClient, student: int, ids: list[int], sizes: list[int], field: str
) -> None:
    response = create(teacher, student, {"categories": categories(ids, sizes)})

    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]
    assert teacher.get(f"/api/students/{student}/configurations").json()["items"] == []


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"name": ""}, "settings.categories.0.name"),
        ({"name": "字" * 51}, "settings.categories.0.name"),
        ({"material_ids": [0]}, "settings.categories.0.material_ids.0"),
        ({"color": "red"}, "settings.categories.0.color"),
    ],
)
def test_each_rule_of_a_category_names_the_field(
    teacher: TestClient, student: int, ids: list[int], change: dict[str, Any], field: str
) -> None:
    settings = {"categories": categories(ids, [1, 1, 1])}
    settings["categories"][0].update(change)

    response = create(teacher, student, settings)

    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]


def test_the_longest_category_name_is_accepted(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    settings = {"categories": categories(ids, [1, 1, 1])}
    settings["categories"][0]["name"] = "字" * 50
    assert create(teacher, student, settings).status_code == 201


def test_a_model_cannot_appear_twice_in_one_configuration(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    within = {"categories": categories(ids, [1, 1, 1])}
    within["categories"][0]["material_ids"] = [ids[0], ids[0]]
    across = {"categories": categories(ids, [1, 1, 1])}
    across["categories"][2]["material_ids"] = [ids[0]]
    for settings in (within, across):
        response = create(teacher, student, settings)
        assert response.status_code == 422
        assert "同一份配置的模型不能重複" in response.text


def test_two_categories_cannot_share_a_name(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    settings = {"categories": categories(ids, [1, 1, 1])}
    settings["categories"][1]["name"] = " 分類1 "

    response = create(teacher, student, settings)

    assert response.status_code == 422
    assert "分類名稱不能重複" in response.text


def test_materials_must_be_models_that_exist(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    image = images(teacher, 1)[0]
    for bad in (image, 9999):
        response = create(teacher, student, {"categories": categories([bad, *ids], [1, 1, 1])})
        assert response.status_code == 422
        assert response.json()["details"] == [
            {"code": "material_unusable", "message": f"素材 {bad} 無法使用"}
        ]


def test_another_teachers_private_model_is_rejected_but_a_shared_one_is_fine(
    teacher: TestClient, other: TestClient, student: int, ids: list[int], engine: Engine
) -> None:
    # `other` is the second teacher, so its ID is 2.
    private = models(engine, 1, created_by=2, is_private=True)[0]
    shared = models(engine, 1, created_by=2)[0]

    refused = create(teacher, student, {"categories": categories([private, *ids], [1, 1, 1])})
    accepted = create(teacher, student, {"categories": categories([shared, *ids], [1, 1, 1])})

    assert refused.status_code == 422
    assert f"素材 {private} 無法使用" in refused.text
    assert accepted.status_code == 201


def test_a_model_in_a_category_cannot_be_deleted_until_it_is_released(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, {"categories": categories(ids, [1, 1, 1])}).json()

    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 409

    released = save(teacher, created, settings={"categories": categories(ids[3:], [1, 1, 1])})
    assert released.status_code == 200
    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 204


def test_unity_reads_what_the_schema_describes_and_no_student_name(
    teacher: TestClient, client: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, {"categories": categories(ids, [2, 1, 3])}).json()

    read = configuration(client, created["id"])

    assert read.status_code == 200
    body = read.json()
    validator("sort-arena").validate(body["settings"])
    assert (body["game_type"], body["schema_version"]) == ("sort_arena", 1)
    assert [material["material_id"] for material in body["materials"]] == ids[:6]
    assert {material["type"] for material in body["materials"]} == {"model"}
    assert "display_name" not in read.text
