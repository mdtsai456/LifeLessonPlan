"""PairVacuum settings. What every game shares is covered in test_configurations."""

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


def settings(ids: list[int], pairs: int = 3, distractors: int = 3) -> dict[str, Any]:
    return {
        "pair_material_ids": ids[:pairs],
        "distractor_material_ids": ids[pairs : pairs + distractors],
    }


def create(client: TestClient, student_id: int, content: dict[str, Any]) -> Response:
    body = {
        "game_type": "pair_vacuum",
        "name": "吸塵第一關",
        "opening_dialogue": [],
        "ending_dialogue": [],
        "settings": content,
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
    return models(engine, 20)


def test_create_and_read(teacher: TestClient, student: int, ids: list[int]) -> None:
    created = create(teacher, student, settings(ids, 4, 5))

    assert created.status_code == 201
    read = teacher.get(f"/api/configurations/{created.json()['id']}").json()
    assert (read["game_type"], read["schema_version"]) == ("pair_vacuum", 1)
    assert read["settings"] == settings(ids, 4, 5)


@pytest.mark.parametrize(("pairs", "distractors"), [(3, 3), (9, 9), (3, 9), (9, 3)])
def test_three_to_nine_of_each_are_accepted_independently(
    teacher: TestClient, student: int, ids: list[int], pairs: int, distractors: int
) -> None:
    assert create(teacher, student, settings(ids, pairs, distractors)).status_code == 201


@pytest.mark.parametrize(
    ("pairs", "distractors", "field"),
    [
        (2, 3, "settings.pair_material_ids"),
        (10, 3, "settings.pair_material_ids"),
        (3, 2, "settings.distractor_material_ids"),
        (3, 10, "settings.distractor_material_ids"),
        (0, 3, "settings.pair_material_ids"),
    ],
)
def test_fewer_than_three_or_more_than_nine_are_refused(
    teacher: TestClient, student: int, ids: list[int], pairs: int, distractors: int, field: str
) -> None:
    response = create(teacher, student, settings(ids, pairs, distractors))

    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]
    assert teacher.get(f"/api/students/{student}/configurations").json()["items"] == []


@pytest.mark.parametrize(
    ("change", "field"),
    [
        ({"pair_material_ids": [1, 2, 0]}, "settings.pair_material_ids.2"),
        ({"distractor_material_ids": None}, "settings.distractor_material_ids"),
        ({"suction": 5}, "settings.suction"),
    ],
)
def test_each_other_rule_names_the_field(
    teacher: TestClient, student: int, ids: list[int], change: dict[str, Any], field: str
) -> None:
    response = create(teacher, student, {**settings(ids), **change})
    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]


def test_no_model_may_appear_twice(teacher: TestClient, student: int, ids: list[int]) -> None:
    within_pairs = {**settings(ids), "pair_material_ids": [ids[0], ids[0], ids[1]]}
    within_distractors = {**settings(ids), "distractor_material_ids": [ids[3], ids[3], ids[4]]}
    across = {**settings(ids), "distractor_material_ids": [ids[0], ids[4], ids[5]]}
    for content in (within_pairs, within_distractors, across):
        response = create(teacher, student, content)
        assert response.status_code == 422
        assert "配對與干擾的模型都不能重複" in response.text


def test_materials_must_be_models_that_exist(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    image = images(teacher, 1)[0]
    for bad in (image, 9999):
        response = create(teacher, student, settings([bad, *ids]))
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

    refused = create(teacher, student, settings([private, *ids]))
    accepted = create(teacher, student, settings([shared, *ids]))

    assert refused.status_code == 422
    assert f"素材 {private} 無法使用" in refused.text
    assert accepted.status_code == 201


def test_a_model_in_use_cannot_be_deleted_until_it_is_released(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, settings(ids)).json()

    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 409
    assert teacher.delete(f"/api/materials/{ids[5]}").status_code == 409

    assert save(teacher, created, settings=settings(ids[6:])).status_code == 200
    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 204
    assert teacher.delete(f"/api/materials/{ids[5]}").status_code == 204


def test_unity_reads_what_the_schema_describes_and_no_student_name(
    teacher: TestClient, client: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, settings(ids, 9, 9)).json()

    read = configuration(client, created["id"])

    assert read.status_code == 200
    body = read.json()
    validator("pair-vacuum").validate(body["settings"])
    assert (body["game_type"], body["schema_version"]) == ("pair_vacuum", 1)
    assert [material["material_id"] for material in body["materials"]] == ids[:18]
    assert {material["type"] for material in body["materials"]} == {"model"}
    assert "display_name" not in read.text
