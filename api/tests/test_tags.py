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


def test_tags_cannot_be_renamed(teacher: TestClient) -> None:
    tag = add_tag(teacher, "文具").json()
    assert teacher.patch(f"/api/tags/{tag['id']}", json={"name": "玩具"}).status_code == 405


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
