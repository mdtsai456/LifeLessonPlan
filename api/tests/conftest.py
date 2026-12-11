from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timedelta
from pathlib import Path
from uuid import uuid4

import anyio.from_thread
import pytest
from alembic import command
from alembic.config import Config
from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app import accounts, auth, db
from app.main import create_app
from app.storage import FolderStorage, Storage

API = Path(__file__).resolve().parents[1]
UNITY_KEY = "test-unity-key"

# Hashing at production cost takes most of the suite's time; tests only need it to work.
auth.hasher = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1)
setattr(accounts, "hasher", auth.hasher)  # noqa: B010 - accounts imported the name


class Clock:
    """Stands in for db.now so tests can move time forward."""

    def __init__(self) -> None:
        self.time = datetime(2026, 1, 1, 8, 0, 0)

    def __call__(self) -> datetime:
        return self.time

    def advance(self, **delta: float) -> None:
        self.time += timedelta(**delta)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(db, "now", clock)
    return clock


@pytest.fixture
def engine(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Engine]:
    """A fresh database built by the real migrations."""
    monkeypatch.setenv("DATABASE_PATH", str(tmp_path / "test.db"))
    config = Config(API / "alembic.ini")
    config.set_main_option("script_location", str(API / "migrations"))
    command.upgrade(config, "head")
    engine = db.make_engine()
    yield engine
    engine.dispose()


@pytest.fixture(scope="session")
def teacher_hash() -> str:
    from app.auth import hasher

    return hasher.hash("correct-password")


@pytest.fixture
def storage(tmp_path: Path) -> FolderStorage:
    return FolderStorage(tmp_path / "storage")


def make_client(engine: Engine, storage: Storage) -> TestClient:
    """A client that sends the CSRF header, on its own app instance."""
    return TestClient(
        create_app(API / "no-dist", engine, storage),
        base_url="https://testserver",
        headers={"X-CSRF-Protection": "1"},
    )


@contextmanager
def one_event_loop(client: TestClient) -> Iterator[TestClient]:
    """Gives the client one event loop for all its requests, instead of one per request.

    On Windows every new event loop opens a pair of local sockets, whose ports stay taken for
    a while after it closes; a loop per request can use up the machine's ports. Entering the
    client itself would also keep one loop, but it would start the app's background tasks.
    """
    with anyio.from_thread.start_blocking_portal(**client.async_backend) as portal:
        client.portal = portal
        try:
            yield client
        finally:
            client.portal = None


def add_teacher(engine: Engine, username: str, password_hash: str) -> None:
    with Session(engine) as session:
        session.add(db.Teacher(username=username, password_hash=password_hash))
        session.commit()


@pytest.fixture
def client(
    engine: Engine, clock: Clock, storage: FolderStorage, teacher_hash: str
) -> Iterator[TestClient]:
    """Not logged in. Teacher001 / correct-password exists."""
    add_teacher(engine, "Teacher001", teacher_hash)
    with one_event_loop(make_client(engine, storage)) as client:
        yield client


@pytest.fixture
def teacher(client: TestClient) -> TestClient:
    """A client logged in as Teacher001."""
    client.post("/api/auth/login", json={"username": "Teacher001", "password": "correct-password"})
    return client


@pytest.fixture
def other(
    engine: Engine, teacher: TestClient, storage: FolderStorage, teacher_hash: str
) -> Iterator[TestClient]:
    """A second client logged in as Teacher002."""
    add_teacher(engine, "Teacher002", teacher_hash)
    with one_event_loop(make_client(engine, storage)) as client:
        client.post(
            "/api/auth/login", json={"username": "Teacher002", "password": "correct-password"}
        )
        yield client


@pytest.fixture
def student(teacher: TestClient) -> int:
    """The ID of a student of Teacher001."""
    response = teacher.post(
        "/api/students", json={"display_name": "小明"}, headers={"Idempotency-Key": str(uuid4())}
    )
    student_id: int = response.json()["id"]
    return student_id


@pytest.fixture
def unity_key(monkeypatch: pytest.MonkeyPatch) -> None:
    """Sets the key the Unity API accepts. A test module asks for it with `pytestmark`."""
    monkeypatch.setenv("UNITY_API_KEY", UNITY_KEY)
