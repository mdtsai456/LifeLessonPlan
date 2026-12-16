"""Hourly cleanup and daily backup, run inside the web process. There is no separate scheduler.

uv run python -m app.tasks backup               # 立刻備份一次
uv run python -m app.tasks restore 2026-12-06   # 還原該日的備份到一個還不存在的資料庫檔
uv run python -m app.tasks restore-requested    # 啟動時：設了 RESTORE_SNAPSHOT 才還原
"""

import argparse
import asyncio
import json
import logging
import os
import sqlite3
import tempfile
from collections.abc import Callable, Sequence
from contextlib import closing
from datetime import date, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import Engine, delete, select
from sqlalchemy.orm import Session

from app import db
from app.config import CONFIG
from app.generations import discard_old
from app.storage import Storage, make_backup_storage, make_storage

TASKS = CONFIG["tasks"]
TAIPEI = ZoneInfo("Asia/Taipei")
MATERIAL_PREFIXES = ("materials/", "thumbnails/")
# Results not confirmed yet. They are swept like the materials but not backed up.
GENERATED = "generated/"
SNAPSHOTS = "db/"

# uvicorn's logger, because it is the one already configured to print INFO lines.
log = logging.getLogger("uvicorn.error")


def clean_up(engine: Engine, storage: Storage) -> dict[str, int]:
    now = db.now()
    with db.write_session(engine) as session:
        sessions = session.execute(delete(db.LoginSession).where(db.LoginSession.expires_at < now))
        operations = session.execute(
            delete(db.Operation).where(
                db.Operation.created_at
                < now - timedelta(days=CONFIG["operations"]["retention_days"])
            )
        )
        session.commit()

    # Files are listed before the rows are read, so a file whose row is written in between is
    # still seen as referenced. The grace period covers uploads whose row is not written yet.
    old_enough = now - timedelta(minutes=TASKS["orphan_grace_minutes"])
    candidates = [
        key
        for prefix in (*MATERIAL_PREFIXES, GENERATED)
        for key, modified in storage.list(prefix)
        if modified < old_enough
    ]
    with Session(engine) as session:
        referenced = set(session.scalars(select(db.Material.object_key)))
        referenced.update(session.scalars(select(db.Material.thumbnail_key)))
        referenced.update(session.scalars(select(db.Generation.object_key)))
        referenced.update(session.scalars(select(db.Generation.image_key)))
    referenced.update(set_aside_files(Path(str(engine.url.database))))
    orphans = [key for key in candidates if key not in referenced]
    for key in orphans:
        storage.delete(key)
    return {
        "login_sessions": sessions.rowcount,  # type: ignore[attr-defined]
        "operations": operations.rowcount,  # type: ignore[attr-defined]
        "orphan_files": len(orphans),
        "generations": discard_old(engine, storage),
    }


def set_aside_files(database: Path) -> set[str]:
    """The files of the database a restore set aside, which undoing the restore needs back."""
    kept = database.with_name(f"{database.name}.before-restore")
    if not kept.exists():
        return set()
    with closing(sqlite3.connect(kept)) as connection:
        rows = connection.execute(
            "SELECT object_key, thumbnail_key FROM materials"
            " UNION ALL SELECT object_key, image_key FROM generations"
        )
        return {key for row in rows for key in row}


def restored_on(database: Path) -> date | None:
    """The Taipei day of the latest restore, from the marker files it leaves."""
    markers = database.parent.glob(f"{database.name}.restored-*")
    times = [marker.stat().st_mtime for marker in markers]
    return datetime.fromtimestamp(max(times), TAIPEI).date() if times else None


def snapshot_key(day: date) -> str:
    return f"{SNAPSHOTS}{day.isoformat()}.db"


def back_up(database: Path, storage: Storage, backup: Storage, today: date) -> dict[str, int]:
    """Copy a consistent database snapshot and any new material files to the backup Bucket."""
    with tempfile.TemporaryDirectory() as folder:
        snapshot = Path(folder) / "snapshot.db"
        source = sqlite3.connect(database)
        target = sqlite3.connect(snapshot)
        try:
            source.backup(target)  # consistent even while the server is writing
        finally:
            source.close()
            target.close()
        backup.put(snapshot_key(today), snapshot.read_bytes(), "application/vnd.sqlite3")

    # Materials never change after they are created, so only missing ones are copied.
    copied = 0
    for prefix in MATERIAL_PREFIXES:
        have = {key for key, _ in backup.list(prefix)}
        for key, _ in storage.list(prefix):
            if key not in have:
                backup.put(key, storage.get(key), "application/octet-stream")
                copied += 1

    oldest = snapshot_key(today - timedelta(days=TASKS["backup_retention_days"] - 1))
    expired = [key for key, _ in backup.list(SNAPSHOTS) if key < oldest]
    for key in expired:
        backup.delete(key)
    return {"materials_copied": copied, "snapshots_deleted": len(expired)}


def restore(database: Path, storage: Storage, backup: Storage, day: date) -> dict[str, int]:
    """Put back the snapshot of `day` and every backed-up material file that is missing."""
    if database.exists():
        raise SystemExit(f"{database} 已存在。請先停止服務並移走這個檔案，再執行還原。")
    database.write_bytes(backup.get(snapshot_key(day)))
    copied = 0
    for prefix in MATERIAL_PREFIXES:
        have = {key for key, _ in storage.list(prefix)}
        for key, _ in backup.list(prefix):
            if key not in have:
                storage.put(key, backup.get(key), content_type_of(key))
                copied += 1
    return {"materials_copied": copied}


def restore_requested(
    database: Path, storage: Storage, backup: Storage, day: date
) -> dict[str, int]:
    """Swap the database for the snapshot of `day`, once, keeping the one that was there.

    Runs before the server starts, so nothing else has the file open. A marker file records
    that it was done: a container that restarts with the request still set must not throw
    away what was written since."""
    done = database.with_name(f"{database.name}.restored-{day.isoformat()}")
    if done.exists():
        return {"restored": 0}
    # The snapshot is fetched to the side first, so a missing one fails before anything moves.
    incoming = database.with_name(f"{database.name}.restoring")
    incoming.unlink(missing_ok=True)
    result = restore(incoming, storage, backup, day)
    # The write-ahead log goes with the old database: it holds its latest writes, and left
    # behind it would be replayed into the snapshot.
    for suffix in ("", "-wal", "-shm"):
        old = database.with_name(database.name + suffix)
        kept = database.with_name(f"{database.name}.before-restore{suffix}")
        kept.unlink(missing_ok=True)
        if old.exists():
            old.replace(kept)
    incoming.replace(database)
    done.touch()
    return {"restored": 1, **result}


def content_type_of(key: str) -> str:
    extension = key.rsplit(".", 1)[-1]
    return {"png": "image/png", "glb": "model/gltf-binary"}.get(extension, "image/jpeg")


def run(name: str, task: Callable[[], dict[str, int]]) -> bool:
    """Run one task and log its outcome as one JSON line. A failure never propagates."""
    try:
        result: dict[str, Any] = {"task": name, "ok": True, **task()}
    except Exception as error:
        log.exception(json.dumps({"task": name, "ok": False, "error": repr(error)}))
        return False
    log.info(json.dumps(result))
    return True


def database_path() -> Path:
    return Path(os.environ.get("DATABASE_PATH", "app.db"))


async def loop(engine: Engine, storage: Storage, backup: Storage | None) -> None:
    """Wakes every minute. Cleanup runs at start-up and then on its interval; the backup runs
    once on each Taipei calendar day, at the configured hour or as soon after it as possible.

    Not on the day of a restore: that day's snapshot holds the data from before the restore,
    and backing up again would put the older restored data in its place."""
    next_cleanup = db.now()
    backed_up = restored_on(database_path())
    while True:
        now = db.now()
        if now >= next_cleanup:
            await asyncio.to_thread(run, "cleanup", partial(clean_up, engine, storage))
            next_cleanup = now + timedelta(minutes=TASKS["cleanup_interval_minutes"])
        taipei = datetime.now(TAIPEI)
        today = taipei.date()
        if backup and backed_up != today and taipei.hour >= TASKS["backup_hour_taipei"]:
            task = partial(back_up, database_path(), storage, backup, today)
            if await asyncio.to_thread(run, "backup", task):
                backed_up = today
        await asyncio.sleep(60)


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("backup")
    commands.add_parser("restore").add_argument("day", type=date.fromisoformat)
    commands.add_parser("restore-requested")
    args = parser.parse_args(argv)

    requested = os.environ.get("RESTORE_SNAPSHOT")
    if args.command == "restore-requested" and not requested:
        return
    backup = make_backup_storage()
    if backup is None:
        raise SystemExit("沒有設定備份 Bucket（BACKUP_BUCKET_*）")
    if args.command == "backup":
        print(back_up(database_path(), make_storage(), backup, datetime.now(TAIPEI).date()))
    elif requested and args.command == "restore-requested":
        day = date.fromisoformat(requested)
        result = restore_requested(database_path(), make_storage(), backup, day)
        print(json.dumps({"task": "restore", "snapshot": requested, **result}))
    else:
        print(restore(database_path(), make_storage(), backup, args.day))


if __name__ == "__main__":
    main()
