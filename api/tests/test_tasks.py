import asyncio
import json
import logging
import os
import sqlite3
import sys
import time
from contextlib import closing
from datetime import UTC, date, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine, delete, func, select
from sqlalchemy.orm import Session

from app import db, tasks
from app.storage import FolderStorage
from app.tasks import back_up, clean_up, restore, restore_requested, run, snapshot_key
from tests.conftest import Clock, make_client, one_event_loop
from tests.test_materials import png, upload
from tests.test_students import add as add_student

TODAY = date(2026, 12, 6)


def rows(engine: Engine, model: type[db.Base]) -> int:
    with Session(engine) as session:
        return session.scalar(select(func.count()).select_from(model)) or 0


def stored_files(storage: FolderStorage) -> set[str]:
    return {key for key, _ in storage.list("")}


def age(storage: FolderStorage, key: str, clock: Clock, **delta: float) -> None:
    """Make a stored file look as if it was written `delta` before the clock's now."""
    written = (clock() - timedelta(**delta)).replace(tzinfo=UTC).timestamp()
    os.utime(storage.root / key, (written, written))


@pytest.fixture
def backup(tmp_path: Path) -> FolderStorage:
    return FolderStorage(tmp_path / "backup")


def database() -> Path:
    return Path(os.environ["DATABASE_PATH"])


# Cleanup


def test_cleanup_removes_expired_sessions_and_old_operations(
    engine: Engine, teacher: TestClient, storage: FolderStorage, clock: Clock
) -> None:
    add_student(teacher)  # leaves one operation
    assert (rows(engine, db.LoginSession), rows(engine, db.Operation)) == (1, 1)

    clock.advance(hours=23)
    assert clean_up(engine, storage) == {
        "login_sessions": 0,
        "operations": 0,
        "orphan_files": 0,
        "generations": 0,
    }
    assert teacher.get("/api/auth/me").status_code == 200

    clock.advance(hours=2)  # the session lasted 24 hours
    assert clean_up(engine, storage)["login_sessions"] == 1
    assert rows(engine, db.LoginSession) == 0

    clock.advance(days=6, hours=-2)  # 6 days 23 hours after the operation
    assert clean_up(engine, storage)["operations"] == 0
    clock.advance(hours=2)
    assert clean_up(engine, storage)["operations"] == 1
    assert rows(engine, db.Operation) == 0


def test_cleanup_never_deletes_the_files_of_a_material(
    engine: Engine, teacher: TestClient, storage: FolderStorage, clock: Clock
) -> None:
    upload(teacher, png())
    material_files = stored_files(storage)
    for key in material_files:
        age(storage, key, clock, days=365)

    assert clean_up(engine, storage)["orphan_files"] == 0
    assert stored_files(storage) == material_files


def test_cleanup_deletes_unreferenced_files_only_after_the_grace_period(
    engine: Engine, teacher: TestClient, storage: FolderStorage, clock: Clock
) -> None:
    upload(teacher, png())
    material_files = stored_files(storage)
    storage.put("materials/orphan.png", b"x", "image/png")
    storage.put("thumbnails/orphan.png", b"x", "image/png")
    storage.put("other/keep.txt", b"x", "text/plain")  # not ours to judge
    for key in ("materials/orphan.png", "thumbnails/orphan.png"):
        age(storage, key, clock, minutes=59)
    age(storage, "other/keep.txt", clock, days=365)

    assert clean_up(engine, storage)["orphan_files"] == 0  # might still be an upload in progress

    clock.advance(minutes=2)
    assert clean_up(engine, storage)["orphan_files"] == 2
    assert stored_files(storage) == material_files | {"other/keep.txt"}


def test_cleanup_deletes_generated_files_that_no_generation_names(
    engine: Engine, teacher: TestClient, storage: FolderStorage, clock: Clock
) -> None:
    with Session(engine) as session:
        session.add(
            db.Generation(
                teacher_id=1,
                tag_id=1,
                prompt="紅蘋果",
                status="ready",
                object_key="generated/kept.glb",
                image_key="generated/kept.png",
                created_at=clock(),
                updated_at=clock(),
            )
        )
        session.commit()
    for key in ("generated/kept.glb", "generated/kept.png", "generated/orphan.glb"):
        storage.put(key, b"x", "application/octet-stream")
        age(storage, key, clock, minutes=59)

    assert clean_up(engine, storage)["orphan_files"] == 0  # its row may not be written yet

    clock.advance(minutes=2)
    assert clean_up(engine, storage)["orphan_files"] == 1
    assert stored_files(storage) == {"generated/kept.glb", "generated/kept.png"}


def test_cleanup_keeps_the_files_of_the_database_a_restore_set_aside(
    engine: Engine, teacher: TestClient, storage: FolderStorage, clock: Clock
) -> None:
    """Undoing a restore puts that database back, and it needs its files to still be there."""
    upload(teacher, png())
    with Session(engine) as session:  # a result that was waiting to be confirmed
        session.add(
            db.Generation(
                teacher_id=1,
                tag_id=1,
                prompt="紅蘋果",
                status="ready",
                object_key="generated/waiting.glb",
                created_at=clock(),
                updated_at=clock(),
            )
        )
        session.commit()
    storage.put("generated/waiting.glb", b"x", "model/gltf-binary")
    material_files = stored_files(storage)
    for key in material_files:
        age(storage, key, clock, days=1)
    kept = database().with_name("test.db.before-restore")
    with closing(sqlite3.connect(database())) as source, closing(sqlite3.connect(kept)) as target:
        source.backup(target)
    with Session(engine) as session:  # the restored snapshot is older than the upload
        session.execute(delete(db.Material))
        session.execute(delete(db.Generation))
        session.commit()

    assert clean_up(engine, storage)["orphan_files"] == 0
    assert stored_files(storage) == material_files

    kept.unlink()  # the restore is not going to be undone
    assert clean_up(engine, storage)["orphan_files"] == 3


# Backup and restore


def test_backup_then_restore_brings_back_the_database_and_the_files(
    engine: Engine,
    teacher: TestClient,
    storage: FolderStorage,
    backup: FolderStorage,
    tmp_path: Path,
) -> None:
    student = add_student(teacher, "小明").json()
    material = upload(teacher, png()).json()
    original = teacher.get(f"/api/materials/{material['id']}/file").content

    assert back_up(database(), storage, backup, TODAY) == {
        "materials_copied": 2,
        "snapshots_deleted": 0,
    }
    assert sqlite3.connect(tmp_path / "backup" / snapshot_key(TODAY)).execute(
        "PRAGMA integrity_check"
    ).fetchone() == ("ok",)

    # Disaster: the database and one of the files are gone.
    restored_path = tmp_path / "restored.db"
    (storage.root / material_key(engine)).unlink()

    assert restore(restored_path, storage, backup, TODAY) == {"materials_copied": 1}

    restored = db.make_engine(str(restored_path))
    with one_event_loop(make_client(restored, storage)) as client:
        client.post(
            "/api/auth/login", json={"username": "Teacher001", "password": "correct-password"}
        )
        assert [item["code"] for item in client.get("/api/students").json()["items"]] == [
            student["code"]
        ]
        assert client.get(f"/api/materials/{material['id']}/file").content == original
    restored.dispose()


def material_key(engine: Engine) -> str:
    with Session(engine) as session:
        key: str | None = session.scalar(select(db.Material.object_key))
    assert key is not None
    return key


def test_backup_copies_each_material_only_once(
    engine: Engine, teacher: TestClient, storage: FolderStorage, backup: FolderStorage
) -> None:
    upload(teacher, png())
    assert back_up(database(), storage, backup, TODAY)["materials_copied"] == 2

    upload(teacher, png((60, 60)), name="香蕉")
    assert back_up(database(), storage, backup, TODAY)["materials_copied"] == 2


def test_snapshots_are_kept_for_30_days(
    engine: Engine, storage: FolderStorage, backup: FolderStorage
) -> None:
    for days_ago in (29, 30, 31):
        backup.put(snapshot_key(TODAY - timedelta(days=days_ago)), b"old", "x")

    assert back_up(database(), storage, backup, TODAY)["snapshots_deleted"] == 2
    assert [key for key, _ in backup.list("db/")] == [
        snapshot_key(TODAY - timedelta(days=29)),
        snapshot_key(TODAY),
    ]


def test_restore_refuses_to_overwrite_a_database(
    engine: Engine, storage: FolderStorage, backup: FolderStorage
) -> None:
    back_up(database(), storage, backup, TODAY)
    with pytest.raises(SystemExit, match="已存在"):
        restore(database(), storage, backup, TODAY)


@pytest.mark.skipif(
    sys.platform == "win32",
    reason="測試讓資料庫連線保持開啟來留下 WAL 檔，Windows 不允許替開啟中的檔案改名",
)
def test_a_requested_restore_swaps_the_database_once_and_keeps_the_old_one(
    engine: Engine, teacher: TestClient, storage: FolderStorage, backup: FolderStorage
) -> None:
    add_student(teacher, "小明")
    back_up(database(), storage, backup, TODAY)
    add_student(teacher, "備份之後才加的")
    log = database().with_name("test.db-wal")
    assert log.exists()  # the server was not shut down cleanly

    assert restore_requested(database(), storage, backup, TODAY) == {
        "restored": 1,
        "materials_copied": 0,
    }
    assert not log.exists()

    def names(path: Path) -> list[str]:
        with sqlite3.connect(path) as connection:
            return [name for (name,) in connection.execute("SELECT display_name FROM students")]

    assert names(database()) == ["小明"]
    assert len(names(database().with_name("test.db.before-restore"))) == 2

    # The container restarts with the request still set: what was written since is kept.
    with sqlite3.connect(database()) as connection:
        connection.execute("UPDATE students SET display_name = '還原之後改的'")
    assert restore_requested(database(), storage, backup, TODAY) == {"restored": 0}
    assert names(database()) == ["還原之後改的"]


def test_a_requested_restore_without_its_snapshot_leaves_the_database_alone(
    engine: Engine, teacher: TestClient, storage: FolderStorage, backup: FolderStorage
) -> None:
    add_student(teacher, "小明")
    engine.dispose()
    before = database().read_bytes()

    with pytest.raises(FileNotFoundError):
        restore_requested(database(), storage, backup, TODAY)

    assert database().read_bytes() == before


def test_start_up_restores_only_when_asked(
    engine: Engine, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    tasks.main(["restore-requested"])  # nothing asked: no backup Bucket needed, nothing printed
    assert capsys.readouterr().out == ""

    monkeypatch.setenv("RESTORE_SNAPSHOT", TODAY.isoformat())
    with pytest.raises(SystemExit, match="沒有設定備份 Bucket"):
        tasks.main(["restore-requested"])


def test_command_line_needs_a_backup_bucket(engine: Engine) -> None:
    with pytest.raises(SystemExit, match="沒有設定備份 Bucket"):
        tasks.main(["backup"])


# Running


def test_a_failing_task_is_logged_and_does_not_raise(caplog: pytest.LogCaptureFixture) -> None:
    def broken() -> dict[str, int]:
        raise RuntimeError("bucket unreachable")

    with caplog.at_level(logging.INFO, logger="uvicorn.error"):
        assert run("backup", broken) is False
        assert run("cleanup", lambda: {"orphan_files": 3}) is True

    failed, succeeded = (json.loads(record.message) for record in caplog.records)
    assert failed == {"task": "backup", "ok": False, "error": "RuntimeError('bucket unreachable')"}
    assert succeeded == {"task": "cleanup", "ok": True, "orphan_files": 3}


def test_the_loop_cleans_up_at_start_and_backs_up_once_a_day(
    engine: Engine,
    storage: FolderStorage,
    backup: FolderStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ran: list[str] = []

    def record(name: str, task: object) -> bool:
        ran.append(name)
        return True

    monkeypatch.setattr(tasks, "run", record)
    monkeypatch.setitem(tasks.TASKS, "backup_hour_taipei", 0)  # due at any time of day
    ticks = 0

    async def sleep(_: float) -> None:
        nonlocal ticks
        ticks += 1
        if ticks == 3:
            raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(tasks.loop(engine, storage, backup))

    assert ran == ["cleanup", "backup"]  # three ticks, each task once


def test_the_loop_does_not_back_up_again_on_the_day_of_a_restore(
    engine: Engine,
    storage: FolderStorage,
    backup: FolderStorage,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """That day's snapshot holds what was there before; another backup would put older data in
    its place."""
    ran: list[str] = []

    def record(name: str, task: object) -> bool:
        ran.append(name)
        return True

    async def sleep(_: float) -> None:
        raise asyncio.CancelledError

    monkeypatch.setattr(tasks, "run", record)
    monkeypatch.setitem(tasks.TASKS, "backup_hour_taipei", 0)
    monkeypatch.setattr(asyncio, "sleep", sleep)
    marker = database().with_name(f"test.db.restored-{TODAY.isoformat()}")
    marker.touch()

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(tasks.loop(engine, storage, backup))
    assert ran == ["cleanup"]

    yesterday = time.time() - 24 * 60 * 60
    os.utime(marker, (yesterday, yesterday))
    with pytest.raises(asyncio.CancelledError):
        asyncio.run(tasks.loop(engine, storage, backup))
    assert ran == ["cleanup", "cleanup", "backup"]


def test_the_loop_skips_the_backup_without_a_backup_bucket(
    engine: Engine, storage: FolderStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    ran: list[str] = []

    def record(name: str, task: object) -> bool:
        ran.append(name)
        return True

    monkeypatch.setattr(tasks, "run", record)
    monkeypatch.setitem(tasks.TASKS, "backup_hour_taipei", 0)

    async def sleep(_: float) -> None:
        raise asyncio.CancelledError

    monkeypatch.setattr(asyncio, "sleep", sleep)

    with pytest.raises(asyncio.CancelledError):
        asyncio.run(tasks.loop(engine, storage, None))

    assert ran == ["cleanup"]


def test_the_server_starts_and_stops_the_loop(engine: Engine, storage: FolderStorage) -> None:
    with make_client(engine, storage) as client:
        assert client.get("/api/health").status_code == 200
