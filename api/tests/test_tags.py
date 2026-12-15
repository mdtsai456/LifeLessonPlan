from uuid import uuid4

from fastapi.testclient import TestClient
from httpx import Response

from tests.test_materials import png, upload

SYSTEM = ["蔬菜類", "水果類", "肉類", "牛奶類"]


def add_tag(client: TestClient, name: str, key: str | None = None) -> Response:
    response: Response = client.post(
        "/api/tags", json={"name": name}, headers={"Idempotency-Key": key or str(uuid4())}
    )
    return response


def test_a_new_database_has_the_four_system_tags(teacher: TestClient) -> None:
    items = teacher.get("/api/tags").json()["items"]
    assert [item["name"] for item in items] == SYSTEM
    assert all(item["is_system"] and item["created_by"] is None for item in items)


def test_tags_require_login(client: TestClient) -> None:
    assert client.get("/api/tags").status_code == 401


def test_a_new_tag_is_visible_to_every_teacher(teacher: TestClient, other: TestClient) -> None:
    created = add_tag(teacher, " 文具 ")

    assert created.status_code == 201
    assert created.json()["name"] == "文具"
    assert other.get("/api/tags").json()["items"][-1] == {
        "id": created.json()["id"],
        "name": "文具",
        "is_system": False,
        "created_by": "Teacher001",
        "material_count": 0,
    }


def test_tag_names_are_unique_including_system_names(
    teacher: TestClient, other: TestClient
) -> None:
    add_tag(teacher, "文具")
    for client, name in ((other, "文具"), (teacher, "水果類")):
        response = add_tag(client, name)
        assert response.status_code == 409
        assert response.json()["code"] == "tag_name_taken"


def test_resending_a_tag_with_the_same_key_creates_one(teacher: TestClient) -> None:
    key = str(uuid4())
    first = add_tag(teacher, "文具", key)
    again = add_tag(teacher, "文具", key)

    assert again.status_code == 201
    assert again.json() == first.json()
    assert len(teacher.get("/api/tags").json()["items"]) == 5


def rename(client: TestClient, tag_id: int, name: str) -> Response:
    response: Response = client.patch(f"/api/tags/{tag_id}", json={"name": name})
    return response


def test_the_creator_can_rename_a_tag_and_only_the_name_changes(
    teacher: TestClient, other: TestClient
) -> None:
    tag = add_tag(teacher, "文具").json()
    material = upload(other, png(), tag_id=tag["id"], is_private=True).json()

    renamed = rename(teacher, tag["id"], " 玩具 ")

    assert renamed.status_code == 200
    expected = {**tag, "name": "玩具", "material_count": 1}
    assert renamed.json() == expected
    assert other.get("/api/tags").json()["items"][-1] == expected
    inside = other.get("/api/materials", params={"tag_id": tag["id"]}).json()["items"]
    assert [item["id"] for item in inside] == [material["id"]]


def test_only_the_creator_can_rename_and_system_tags_never(
    teacher: TestClient, other: TestClient
) -> None:
    tag = add_tag(teacher, "文具").json()

    for client, tag_id in ((other, tag["id"]), (teacher, 1)):
        response = rename(client, tag_id, "玩具")
        assert response.status_code == 403
        assert response.json()["code"] == "forbidden"
    assert rename(teacher, 999, "玩具").status_code == 404
    assert [item["name"] for item in teacher.get("/api/tags").json()["items"]] == [*SYSTEM, "文具"]


def test_a_tag_cannot_be_renamed_to_a_name_that_is_taken_or_not_allowed(
    teacher: TestClient, other: TestClient
) -> None:
    tag = add_tag(teacher, "文具").json()
    add_tag(other, "玩具")

    for name in ("玩具", "水果類"):
        response = rename(teacher, tag["id"], name)
        assert response.status_code == 409
        assert response.json()["code"] == "tag_name_taken"
    for name in ("   ", "字" * 51):
        assert rename(teacher, tag["id"], name).status_code == 422
    more = teacher.patch(f"/api/tags/{tag['id']}", json={"name": "新名", "is_system": True})
    assert more.status_code == 422
    assert teacher.get("/api/tags").json()["items"][-2]["name"] == "文具"

    assert rename(teacher, tag["id"], "文具").status_code == 200
    assert rename(teacher, tag["id"], "字" * 50).status_code == 200


def test_the_creator_can_delete_an_empty_tag(teacher: TestClient) -> None:
    tag = add_tag(teacher, "文具").json()

    assert teacher.delete(f"/api/tags/{tag['id']}").status_code == 204
    assert [item["name"] for item in teacher.get("/api/tags").json()["items"]] == SYSTEM
    assert teacher.delete(f"/api/tags/{tag['id']}").status_code == 404


def test_another_teacher_cannot_delete_the_tag(teacher: TestClient, other: TestClient) -> None:
    tag = add_tag(teacher, "文具").json()

    response = other.delete(f"/api/tags/{tag['id']}")

    assert response.status_code == 403
    assert response.json()["code"] == "forbidden"
    assert len(teacher.get("/api/tags").json()["items"]) == 5


def test_system_tags_cannot_be_deleted(teacher: TestClient) -> None:
    response = teacher.delete("/api/tags/1")

    assert response.status_code == 403
    assert response.json()["code"] == "forbidden"


def test_a_tag_with_materials_cannot_be_deleted_even_when_they_are_private_to_someone_else(
    teacher: TestClient, other: TestClient
) -> None:
    tag = add_tag(teacher, "文具").json()
    material = upload(other, png(), tag_id=tag["id"], is_private=True).json()

    response = teacher.delete(f"/api/tags/{tag['id']}")
    assert response.status_code == 409
    assert response.json()["code"] == "tag_not_empty"
    assert teacher.get("/api/tags").json()["items"][-1]["material_count"] == 1

    other.delete(f"/api/materials/{material['id']}")
    assert teacher.delete(f"/api/tags/{tag['id']}").status_code == 204
