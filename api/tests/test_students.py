from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import Engine, func, select, update
from sqlalchemy.orm import Session

from app import db
from app.main import create_app
from tests.conftest import API


def add(client: TestClient, name: str = "小明", key: str | None = None) -> Response:
    """POST a new student; returns the response."""
    response: Response = client.post(
        "/api/students",
        json={"display_name": name},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


@pytest.fixture
def teacher(client: TestClient) -> TestClient:
    """A client logged in as Teacher001."""
    client.post("/api/auth/login", json={"username": "Teacher001", "password": "correct-password"})
    return client


@pytest.fixture
def other(engine: Engine, teacher: TestClient, teacher_hash: str) -> TestClient:
    """A second client logged in as Teacher002."""
    with Session(engine) as session:
        session.add(db.Teacher(username="Teacher002", password_hash=teacher_hash))
        session.commit()
    client = TestClient(
        teacher.app, base_url="https://testserver", headers={"X-CSRF-Protection": "1"}
    )
    client.post("/api/auth/login", json={"username": "Teacher002", "password": "correct-password"})
    return client


def test_students_api_requires_login(client: TestClient) -> None:
    assert client.get("/api/students").status_code == 401
    assert add(client).status_code == 401


def test_new_students_get_the_next_code_in_order(teacher: TestClient) -> None:
    first = add(teacher, "小明")
    second = add(teacher, "小華")

    assert first.status_code == 201
    assert first.json()["code"] == "Teacher001Student001"
    assert second.json()["code"] == "Teacher001Student002"
    assert first.json()["created_at"].endswith("+00:00")
    listing = teacher.get("/api/students").json()
    assert [item["display_name"] for item in listing["items"]] == ["小明", "小華"]
    assert listing["max_students"] == 40


def test_name_is_trimmed_and_must_be_1_to_50_characters(teacher: TestClient) -> None:
    assert add(teacher, "  小明  ").json()["display_name"] == "小明"
    assert add(teacher, "字" * 50).status_code == 201
    for bad in ("", "   ", "字" * 51):
        response = add(teacher, bad)
        assert response.status_code == 422
        assert response.json()["code"] == "validation_error"
    assert len(teacher.get("/api/students").json()["items"]) == 2


def test_rename_changes_only_the_name(teacher: TestClient) -> None:
    student = add(teacher).json()

    response = teacher.patch(f"/api/students/{student['id']}", json={"display_name": "新名字"})

    assert response.status_code == 200
    renamed = response.json()
    assert renamed["display_name"] == "新名字"
    assert (renamed["id"], renamed["code"]) == (student["id"], student["code"])


def test_deleted_code_is_never_reused(teacher: TestClient) -> None:
    first = add(teacher).json()
    assert teacher.delete(f"/api/students/{first['id']}").status_code == 204

    second = add(teacher).json()

    assert second["code"] == "Teacher001Student002"
    assert second["id"] != first["id"]
    codes = [item["code"] for item in teacher.get("/api/students").json()["items"]]
    assert codes == ["Teacher001Student002"]


def test_teachers_cannot_see_or_change_each_others_students(
    teacher: TestClient, other: TestClient
) -> None:
    student = add(teacher).json()
    path = f"/api/students/{student['id']}"

    assert other.get("/api/students").json()["items"] == []
    for response in (other.patch(path, json={"display_name": "改掉"}), other.delete(path)):
        assert response.status_code == 404
        assert response.json()["code"] == "not_found"
    assert teacher.get("/api/students").json()["items"] == [student]
    assert add(other).json()["code"] == "Teacher002Student001"


def test_the_41st_student_is_rejected_and_deleting_one_frees_a_place(teacher: TestClient) -> None:
    ids = [add(teacher, f"學生{n}").json()["id"] for n in range(40)]

    response = add(teacher)
    assert response.status_code == 409
    assert response.json()["code"] == "student_limit_reached"

    teacher.delete(f"/api/students/{ids[0]}")
    assert add(teacher).json()["code"] == "Teacher001Student041"


def test_codes_stop_at_999(teacher: TestClient, engine: Engine) -> None:
    with Session(engine) as session:
        session.execute(update(db.Teacher).values(last_student_sequence=998))
        session.commit()

    assert add(teacher).json()["code"] == "Teacher001Student999"
    response = add(teacher)
    assert response.status_code == 409
    assert response.json()["code"] == "student_code_exhausted"
    assert "聯絡工程師" in response.json()["message"]


def test_resending_with_the_same_key_creates_one_student(teacher: TestClient) -> None:
    key = str(uuid4())

    first = add(teacher, "小明", key)
    again = add(teacher, "小明", key)

    assert again.status_code == 201
    assert again.json() == first.json()
    assert len(teacher.get("/api/students").json()["items"]) == 1


def test_same_key_with_different_content_is_rejected(teacher: TestClient) -> None:
    key = str(uuid4())
    add(teacher, "小明", key)

    response = add(teacher, "小華", key)

    assert response.status_code == 422
    assert response.json()["code"] == "idempotency_key_reused"


def test_a_failed_request_can_be_retried_with_the_same_key(teacher: TestClient) -> None:
    ids = [add(teacher, f"學生{n}").json()["id"] for n in range(40)]
    key = str(uuid4())
    assert add(teacher, "小明", key).status_code == 409

    teacher.delete(f"/api/students/{ids[0]}")

    assert add(teacher, "小明", key).status_code == 201


def test_two_teachers_may_use_the_same_key(teacher: TestClient, other: TestClient) -> None:
    key = str(uuid4())
    assert add(teacher, "小明", key).json()["code"] == "Teacher001Student001"
    assert add(other, "小明", key).json()["code"] == "Teacher002Student001"


def test_create_needs_a_uuid_idempotency_key(teacher: TestClient) -> None:
    missing = teacher.post("/api/students", json={"display_name": "小明"})
    malformed = add(teacher, "小明", "not-a-uuid")

    assert missing.status_code == malformed.status_code == 422
    assert teacher.get("/api/students").json()["items"] == []


def test_concurrent_creates_respect_the_limit_and_never_share_a_code(
    teacher: TestClient, engine: Engine
) -> None:
    cookie = teacher.cookies["session"]

    def create(number: int) -> tuple[int, str | None]:
        client = TestClient(
            create_app(API / "no-dist", engine),
            base_url="https://testserver",
            headers={"X-CSRF-Protection": "1"},
            cookies={"session": cookie},
        )
        response = add(client, f"學生{number}")
        return response.status_code, response.json().get("code")

    with ThreadPoolExecutor(max_workers=16) as pool:
        results = list(pool.map(create, range(50)))

    created = [code for status, code in results if status == 201]
    assert len(created) == 40
    assert len(set(created)) == 40
    assert sorted(status for status, _ in results if status != 201) == [409] * 10
    with Session(engine) as session:
        assert session.scalar(select(func.count()).select_from(db.Student)) == 40


def test_concurrent_resends_of_one_request_create_one_student(
    teacher: TestClient, engine: Engine
) -> None:
    cookie = teacher.cookies["session"]
    key = str(uuid4())

    def create(_: int) -> tuple[int, str]:
        client = TestClient(
            create_app(API / "no-dist", engine),
            base_url="https://testserver",
            headers={"X-CSRF-Protection": "1"},
            cookies={"session": cookie},
        )
        response = add(client, "小明", key)
        return response.status_code, response.json()["code"]

    with ThreadPoolExecutor(max_workers=8) as pool:
        results = set(pool.map(create, range(8)))

    assert results == {(201, "Teacher001Student001")}
