import csv
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from app import db
from app.accounts import create_teachers, main, reset_password
from app.auth import password_matches


def count(engine: Engine) -> int:
    with Session(engine) as session:
        return session.scalar(select(func.count()).select_from(db.Teacher)) or 0


def test_random_mode_writes_100_passwords_once_and_stores_only_hashes(
    engine: Engine, tmp_path: Path
) -> None:
    out = tmp_path / "teachers.csv"

    main(["create", "--mode", "random", "--out", str(out)])

    rows = list(csv.DictReader(out.open(encoding="utf-8")))
    assert [row["username"] for row in rows] == [f"Teacher{n:03d}" for n in range(1, 101)]
    assert len({row["password"] for row in rows}) == 100
    with Session(engine) as session:
        teacher = session.scalars(select(db.Teacher).where(db.Teacher.username == "Teacher100"))
        stored = teacher.one().password_hash
    assert rows[99]["password"] not in stored
    assert password_matches(stored, rows[99]["password"])


def test_random_mode_refuses_to_overwrite_an_earlier_csv(engine: Engine, tmp_path: Path) -> None:
    out = tmp_path / "teachers.csv"
    out.write_text("keep")
    with pytest.raises(FileExistsError):
        main(["create", "--mode", "random", "--out", str(out)])
    assert out.read_text() == "keep"
    assert count(engine) == 0  # no account whose password nobody has


def test_random_mode_creates_nothing_when_the_csv_cannot_be_written(
    engine: Engine, tmp_path: Path
) -> None:
    with pytest.raises(FileNotFoundError):
        main(["create", "--mode", "random", "--out", str(tmp_path / "missing" / "teachers.csv")])
    assert count(engine) == 0


def test_random_mode_requires_an_output_file(engine: Engine) -> None:
    with pytest.raises(SystemExit):
        main(["create", "--mode", "random"])
    assert count(engine) == 0


def test_same_mode_uses_the_username_as_password(engine: Engine) -> None:
    main(["create", "--mode", "same"])
    with Session(engine) as session:
        teacher = session.scalars(select(db.Teacher).where(db.Teacher.username == "Teacher042"))
        assert password_matches(teacher.one().password_hash, "Teacher042")


def test_running_create_again_keeps_existing_accounts(engine: Engine) -> None:
    with Session(engine) as session:
        first = create_teachers(session, same_as_username=True)
        again = create_teachers(session, same_as_username=False)
    assert len(first) == 100
    assert again == []
    assert count(engine) == 100


def test_reset_gives_a_new_password_unlocks_and_ends_sessions(
    client: TestClient, engine: Engine, capsys: pytest.CaptureFixture[str]
) -> None:
    client.post("/api/auth/login", json={"username": "Teacher001", "password": "correct-password"})
    old_session = client.cookies["session"]
    client.cookies.clear()
    for _ in range(5):
        client.post("/api/auth/login", json={"username": "Teacher001", "password": "wrong"})

    main(["reset", "Teacher001"])
    new_password = capsys.readouterr().out.strip().split("：")[1]

    client.cookies.set("session", old_session)
    assert client.get("/api/auth/me").status_code == 401
    client.cookies.clear()
    old = client.post(
        "/api/auth/login", json={"username": "Teacher001", "password": "correct-password"}
    )
    assert old.status_code == 401
    new = client.post("/api/auth/login", json={"username": "Teacher001", "password": new_password})
    assert new.status_code == 200


def test_reset_of_an_unknown_account_fails(engine: Engine) -> None:
    with Session(engine) as session, pytest.raises(SystemExit):
        reset_password(session, "Teacher999")


def test_seed_does_nothing_unless_asked(engine: Engine) -> None:
    main(["seed"])
    assert count(engine) == 0


def test_seed_creates_the_accounts_once_and_never_touches_existing_ones(
    engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SEED_TEACHERS", "same")
    main(["seed"])
    assert count(engine) == 100
    with Session(engine) as session:
        teacher = session.scalar(select(db.Teacher).where(db.Teacher.username == "Teacher001"))
        assert teacher is not None
        assert password_matches(teacher.password_hash, "Teacher001")
        new_password = reset_password(session, "Teacher001")
        session.execute(delete(db.Teacher).where(db.Teacher.username == "Teacher100"))
        session.commit()

    main(["seed"])  # a redeploy

    assert count(engine) == 99
    with Session(engine) as session:
        teacher = session.scalar(select(db.Teacher).where(db.Teacher.username == "Teacher001"))
        assert teacher is not None
        assert password_matches(teacher.password_hash, new_password)
