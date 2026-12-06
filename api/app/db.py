import os
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

from fastapi import Request
from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Engine,
    ForeignKey,
    String,
    UniqueConstraint,
    create_engine,
    event,
    text,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, Session, mapped_column


def now() -> datetime:
    """Current UTC time without tzinfo, which is how SQLite stores it."""
    return datetime.now(UTC).replace(tzinfo=None)


class Base(DeclarativeBase):
    pass


class Teacher(Base):
    __tablename__ = "teachers"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String, unique=True)
    password_hash: Mapped[str] = mapped_column(String)
    failed_login_count: Mapped[int] = mapped_column(default=0, server_default="0")
    failed_login_window_start: Mapped[datetime | None] = mapped_column(DateTime)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime)
    last_student_sequence: Mapped[int] = mapped_column(default=0, server_default="0")
    created_at: Mapped[datetime] = mapped_column(DateTime, default=now)


class LoginSession(Base):
    __tablename__ = "login_sessions"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    token_hash: Mapped[str] = mapped_column(String, unique=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class Student(Base):
    __tablename__ = "students"
    __table_args__ = (UniqueConstraint("teacher_id", "sequence"), {"sqlite_autoincrement": True})

    id: Mapped[int] = mapped_column(primary_key=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"))
    sequence: Mapped[int]
    code: Mapped[str] = mapped_column(String, unique=True)
    display_name: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Operation(Base):
    """A request that created something, kept so a resend returns the same response."""

    __tablename__ = "operations"
    __table_args__ = (
        UniqueConstraint("teacher_id", "idempotency_key"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"))
    idempotency_key: Mapped[str] = mapped_column(String)
    endpoint: Mapped[str] = mapped_column(String)
    request_hash: Mapped[str] = mapped_column(String)
    response_status: Mapped[int]
    response_body: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime, index=True)


class Tag(Base):
    __tablename__ = "tags"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String, unique=True)
    is_system: Mapped[bool] = mapped_column(default=False, server_default="0")
    created_by: Mapped[int | None] = mapped_column(ForeignKey("teachers.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Material(Base):
    __tablename__ = "materials"
    __table_args__ = (
        CheckConstraint("type IN ('image', 'model')", name="material_type"),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    tag_id: Mapped[int] = mapped_column(ForeignKey("tags.id"), index=True)
    type: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    is_private: Mapped[bool] = mapped_column(default=False, server_default="0")
    created_by: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    object_key: Mapped[str] = mapped_column(String, unique=True)
    thumbnail_key: Mapped[str] = mapped_column(String, unique=True)
    content_type: Mapped[str] = mapped_column(String)
    size_bytes: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Generation(Base):
    """A model or picture being generated, or waiting for the teacher to confirm it."""

    __tablename__ = "generations"
    __table_args__ = (
        CheckConstraint(
            "status IN ('running', 'review', 'ready', 'failed')", name="generation_status"
        ),
        {"sqlite_autoincrement": True},
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    teacher_id: Mapped[int] = mapped_column(ForeignKey("teachers.id"), index=True)
    tag_id: Mapped[int] = mapped_column(ForeignKey("tags.id"))
    prompt: Mapped[str] = mapped_column(String)
    # The picture the model is made from: one from the library, or else one generated from
    # the prompt and kept under image_key once it exists.
    source_material_id: Mapped[int | None] = mapped_column(ForeignKey("materials.id"))
    image_key: Mapped[str] = mapped_column(String, default="", server_default="")
    # "model", or "image" when the picture itself is what the teacher wants.
    output: Mapped[str] = mapped_column(String, default="model", server_default="model")
    status: Mapped[str] = mapped_column(String)
    tier: Mapped[int] = mapped_column(default=0, server_default="0")
    # Empty until the provider has accepted the request.
    status_url: Mapped[str] = mapped_column(String, default="", server_default="")
    response_url: Mapped[str] = mapped_column(String, default="", server_default="")
    object_key: Mapped[str] = mapped_column(String, default="", server_default="")
    size_bytes: Mapped[int] = mapped_column(default=0, server_default="0")
    triangles: Mapped[int] = mapped_column(default=0, server_default="0")
    error: Mapped[str] = mapped_column(String, default="", server_default="")
    created_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class GameConfiguration(Base):
    __tablename__ = "game_configurations"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id"), index=True)
    game_type: Mapped[str] = mapped_column(String)
    name: Mapped[str] = mapped_column(String)
    schema_version: Mapped[int]
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    content: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class ConfigurationMaterial(Base):
    """Which materials each configuration uses; rebuilt on every save."""

    __tablename__ = "configuration_materials"

    configuration_id: Mapped[int] = mapped_column(
        ForeignKey("game_configurations.id", ondelete="CASCADE"), primary_key=True
    )
    material_id: Mapped[int] = mapped_column(
        ForeignKey("materials.id"), primary_key=True, index=True
    )


class GameFlow(Base):
    __tablename__ = "game_flows"
    __table_args__ = {"sqlite_autoincrement": True}

    id: Mapped[int] = mapped_column(primary_key=True)
    student_id: Mapped[int] = mapped_column(ForeignKey("students.id"), unique=True)
    revision: Mapped[int] = mapped_column(default=1, server_default="1")
    content: Mapped[str] = mapped_column(String)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class GameFlowConfiguration(Base):
    """Which configurations each flow uses; rebuilt on every save."""

    __tablename__ = "game_flow_configurations"

    game_flow_id: Mapped[int] = mapped_column(
        ForeignKey("game_flows.id", ondelete="CASCADE"), primary_key=True
    )
    configuration_id: Mapped[int] = mapped_column(
        ForeignKey("game_configurations.id"), primary_key=True, index=True
    )


def make_engine(path: str | None = None) -> Engine:
    engine = create_engine(f"sqlite:///{path or os.environ.get('DATABASE_PATH', 'app.db')}")

    @event.listens_for(engine, "connect")
    def configure(connection: Any, _: Any) -> None:
        # The driver never opens a transaction by itself: reads run without one,
        # and writes start theirs with BEGIN IMMEDIATE (see write_db).
        connection.isolation_level = None
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA journal_mode = WAL")
        connection.execute("PRAGMA busy_timeout = 5000")

    return engine


def read_db(request: Request) -> Iterator[Session]:
    with Session(request.app.state.engine) as session:
        yield session


@contextmanager
def write_session(engine: Engine) -> Iterator[Session]:
    """A session inside one BEGIN IMMEDIATE transaction; the caller commits."""
    with Session(engine) as session:
        session.execute(text("BEGIN IMMEDIATE"))
        yield session


def write_db(request: Request) -> Iterator[Session]:
    with write_session(request.app.state.engine) as session:
        yield session
