from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path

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


def add_teacher(engine: Engine, username: str, password_hash: str) -> None:
    with Session(engine) as session:
        session.add(db.Teacher(username=username, password_hash=password_hash))
        session.commit()


@pytest.fixture
def client(engine: Engine, clock: Clock, storage: FolderStorage, teacher_hash: str) -> TestClient:
    """Not logged in. Teacher001 / correct-password exists."""
    add_teacher(engine, "Teacher001", teacher_hash)
    return make_client(engine, storage)


@pytest.fixture
def teacher(client: TestClient) -> TestClient:
    """A client logged in as Teacher001."""
    client.post("/api/auth/login", json={"username": "Teacher001", "password": "correct-password"})
    return client


@pytest.fixture
def other(
    engine: Engine, teacher: TestClient, storage: FolderStorage, teacher_hash: str
) -> TestClient:
    """A second client logged in as Teacher002."""
    add_teacher(engine, "Teacher002", teacher_hash)
    client = make_client(engine, storage)
    client.post("/api/auth/login", json={"username": "Teacher002", "password": "correct-password"})
    return client
