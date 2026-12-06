from collections.abc import Iterator
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config
from fastapi.testclient import TestClient
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app import db
from app.main import create_app

API = Path(__file__).resolve().parents[1]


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
def client(engine: Engine, clock: Clock, teacher_hash: str) -> TestClient:
    """A client with Teacher001 / correct-password, sending the CSRF header."""
    with Session(engine) as session:
        session.add(db.Teacher(username="Teacher001", password_hash=teacher_hash))
        session.commit()
    return TestClient(
        create_app(API / "no-dist", engine),
        base_url="https://testserver",
        headers={"X-CSRF-Protection": "1"},
    )
