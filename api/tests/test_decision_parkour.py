"""DecisionParkour settings. What every game shares is covered in test_configurations."""

from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from jsonschema import Draft202012Validator
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app import db
from tests.test_configurations import images, key, save
from tests.test_contracts import validator
from tests.test_students import add as add_student
from tests.test_unity import CODE, KEY, configuration


def models(engine: Engine, count: int = 4, **options: Any) -> list[int]:
    """Model materials, written directly because a model can only come from a generation."""
    with Session(engine) as session:
        rows = [
            db.Material(
                **{
                    "tag_id": 1,
                    "type": "model",
                    "name": f"模型{n}",
                    "created_by": 1,
                    "object_key": f"materials/{uuid4().hex}.glb",
                    "thumbnail_key": f"thumbnails/{uuid4().hex}.png",
                    "content_type": "model/gltf-binary",
                    "size_bytes": 1,
                    "created_at": db.now(),
                    "updated_at": db.now(),
                    **options,
                }
            )
            for n in range(count)
        ]
        session.add_all(rows)
        session.commit()
        return [row.id for row in rows]


def question(ids: list[int]) -> dict[str, Any]:
    return {"correct_material_id": ids[0], "distractor_material_ids": ids[1:3]}


def body(ids: list[int], **settings: Any) -> dict[str, Any]:
    return {
        "game_type": "decision_parkour",
        "name": "跑酷第一關",
        "opening_dialogue": [],
        "ending_dialogue": ["你跑完了"],
        "settings": {
            "theme": "哪一個是水果？",
            "speed": 3,
            "questions": [question(ids)] * 3,
            **settings,
        },
    }


def create(client: TestClient, student_id: int, ids: list[int], **settings: Any) -> Response:
    response: Response = client.post(
        f"/api/students/{student_id}/configurations", json=body(ids, **settings), headers=key()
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
    return models(engine)


def test_create_and_read_keeps_the_questions_in_the_teachers_order(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    questions = [question(ids), question(ids[1:]), question([ids[3], ids[0], ids[1]])]

    created = create(teacher, student, ids, questions=questions)

    assert created.status_code == 201
    configuration_id = created.json()["id"]
    read = teacher.get(f"/api/configurations/{configuration_id}").json()
    assert (read["game_type"], read["schema_version"], read["revision"]) == (
        "decision_parkour",
        1,
        1,
    )
    assert read["settings"] == {"theme": "哪一個是水果？", "speed": 3.0, "questions": questions}
    listed = teacher.get(
        f"/api/students/{student}/configurations", params={"game_type": "decision_parkour"}
    ).json()["items"]
    assert [item["id"] for item in listed] == [configuration_id]
    other_game = teacher.get(
        f"/api/students/{student}/configurations", params={"game_type": "memory_match"}
    )
    assert other_game.json()["items"] == []


@pytest.mark.parametrize("count", [3, 9])
def test_three_to_nine_questions_are_accepted(
    teacher: TestClient, student: int, ids: list[int], count: int
) -> None:
    response = create(teacher, student, ids, questions=[question(ids)] * count, speed=0.1)
    assert response.status_code == 201
    assert len(response.json()["settings"]["questions"]) == count


def test_the_longest_theme_is_accepted(teacher: TestClient, student: int, ids: list[int]) -> None:
    assert create(teacher, student, ids, theme="字" * 50).status_code == 201


@pytest.mark.parametrize(
    ("settings", "field"),
    [
        (
            {"questions": [{"correct_material_id": 1, "distractor_material_ids": [2, 3]}] * 2},
            "settings.questions",
        ),
        (
            {"questions": [{"correct_material_id": 1, "distractor_material_ids": [2, 3]}] * 10},
            "settings.questions",
        ),
        ({"questions": []}, "settings.questions"),
        ({"speed": 0}, "settings.speed"),
        ({"speed": -1}, "settings.speed"),
        ({"speed": "fast"}, "settings.speed"),
        ({"theme": ""}, "settings.theme"),
        ({"theme": "   "}, "settings.theme"),
        ({"theme": "字" * 51}, "settings.theme"),
        ({"lanes": 3}, "settings.lanes"),
    ],
)
def test_each_rule_is_enforced_and_names_the_field(
    teacher: TestClient, student: int, ids: list[int], settings: dict[str, Any], field: str
) -> None:
    response = create(teacher, student, ids, **settings)

    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
    assert field in [detail["field"] for detail in response.json()["details"]]
    assert teacher.get(f"/api/students/{student}/configurations").json()["items"] == []


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"distractor_material_ids": [2]}, "settings.questions.1.distractor_material_ids"),
        ({"distractor_material_ids": [2, 3, 4]}, "settings.questions.1.distractor_material_ids"),
        ({"correct_material_id": 0}, "settings.questions.1.correct_material_id"),
        ({"correct_material_id": None}, "settings.questions.1.correct_material_id"),
        ({"hint": "左邊"}, "settings.questions.1.hint"),
    ],
)
def test_each_rule_of_a_question_names_the_question(
    teacher: TestClient, student: int, ids: list[int], changes: dict[str, Any], field: str
) -> None:
    questions = [question(ids), {**question(ids), **changes}, question(ids)]

    response = create(teacher, student, ids, questions=questions)

    assert response.status_code == 422
    assert field in [detail["field"] for detail in response.json()["details"]]


def test_the_three_materials_of_one_question_must_differ(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    same_as_correct = {"correct_material_id": ids[0], "distractor_material_ids": [ids[0], ids[1]]}
    same_distractors = {"correct_material_id": ids[0], "distractor_material_ids": [ids[1], ids[1]]}
    for bad in (same_as_correct, same_distractors):
        response = create(teacher, student, ids, questions=[question(ids), question(ids), bad])
        assert response.status_code == 422
        assert "同一題的三個素材不能重複" in response.text


def test_different_questions_may_reuse_a_material(
    teacher: TestClient, client: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, ids).json()

    read = configuration(client, created["id"])

    assert read.status_code == 200
    assert [material["material_id"] for material in read.json()["materials"]] == ids[:3]


def test_materials_must_be_models(teacher: TestClient, student: int, ids: list[int]) -> None:
    image = images(teacher, 1)[0]

    response = create(teacher, student, ids, questions=[question([image, *ids])] * 3)

    assert response.status_code == 422
    assert response.json()["details"] == [
        {"code": "material_unusable", "message": f"素材 {image} 無法使用"}
    ]


def test_materials_must_exist(teacher: TestClient, student: int, ids: list[int]) -> None:
    response = create(teacher, student, ids, questions=[question([9999, *ids])] * 3)
    assert response.status_code == 422
    assert "素材 9999 無法使用" in response.text


def test_another_teachers_private_model_is_rejected_but_a_shared_one_is_fine(
    teacher: TestClient, other: TestClient, student: int, ids: list[int], engine: Engine
) -> None:
    # `other` is the second teacher, so its ID is 2.
    private = models(engine, 1, created_by=2, is_private=True)[0]
    shared = models(engine, 1, created_by=2)[0]

    refused = create(teacher, student, ids, questions=[question([private, *ids])] * 3)
    accepted = create(teacher, student, ids, questions=[question([shared, *ids])] * 3)

    assert refused.status_code == 422
    assert f"素材 {private} 無法使用" in refused.text
    assert accepted.status_code == 201


def test_a_model_used_by_a_question_cannot_be_deleted_until_it_is_released(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    # The questions use the first three models; the fourth is in none of them.
    created = create(teacher, student, ids).json()

    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 409

    released = save(
        teacher, created, settings={**created["settings"], "questions": [question(ids[1:])] * 3}
    )
    assert released.status_code == 200
    assert teacher.delete(f"/api/materials/{ids[0]}").status_code == 204


def test_an_update_cannot_turn_it_into_another_game(
    teacher: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, ids).json()
    picture_ids = images(teacher)
    memory_match = {
        "memory_seconds": 5,
        "pair_material_ids": picture_ids[:3],
        "distractor_material_ids": picture_ids[3:],
    }

    response = save(teacher, created, settings=memory_match)

    assert response.status_code == 422
    assert teacher.get(f"/api/configurations/{created['id']}").json()["revision"] == 1


def test_unity_reads_what_the_schema_describes_and_no_student_name(
    teacher: TestClient, client: TestClient, student: int, ids: list[int]
) -> None:
    created = create(teacher, student, ids).json()

    read = configuration(client, created["id"], CODE)

    assert read.status_code == 200
    body = read.json()
    schema: Draft202012Validator = validator("decision-parkour")
    schema.validate(body["settings"])
    assert (body["game_type"], body["schema_version"]) == ("decision_parkour", 1)
    assert {material["type"] for material in body["materials"]} == {"model"}
    assert "display_name" not in read.text
