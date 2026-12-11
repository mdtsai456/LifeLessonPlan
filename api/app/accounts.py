"""建立老師帳號與重設密碼。

uv run python -m app.accounts create --mode random --out teachers.csv
uv run python -m app.accounts create --mode same      # 僅限上線前
uv run python -m app.accounts reset Teacher005
uv run python -m app.accounts seed                    # 部署啟動時執行，見 seed_teachers
"""

import argparse
import csv
import os
import secrets
import sys
from collections.abc import Sequence

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import db
from app.auth import hasher
from app.config import CONFIG

TEACHER_COUNT: int = CONFIG["auth"]["teacher_accounts"]


def create_teachers(session: Session, same_as_username: bool) -> list[tuple[str, str]]:
    """Create the accounts that do not exist yet and return their passwords."""
    existing = set(session.scalars(select(db.Teacher.username)))
    created = []
    for number in range(1, TEACHER_COUNT + 1):
        username = f"Teacher{number:03d}"
        if username in existing:
            continue
        password = username if same_as_username else secrets.token_urlsafe(12)
        session.add(db.Teacher(username=username, password_hash=hasher.hash(password)))
        created.append((username, password))
    session.commit()
    return created


def seed_teachers(session: Session) -> int:
    """Create the pre-launch accounts on a deployment whose database has none.

    Only when SEED_TEACHERS=same is set. Once any account exists this does nothing,
    so a redeploy never resets passwords.
    """
    if os.environ.get("SEED_TEACHERS") != "same" or session.scalar(select(db.Teacher.id)):
        return 0
    return len(create_teachers(session, same_as_username=True))


def reset_password(session: Session, username: str) -> str:
    """Set a new random password, lift any lockout and end the teacher's sessions."""
    teacher = session.scalar(select(db.Teacher).where(db.Teacher.username == username))
    if teacher is None:
        raise SystemExit(f"沒有這個帳號：{username}")
    password = secrets.token_urlsafe(12)
    teacher.password_hash = hasher.hash(password)
    teacher.failed_login_count = 0
    teacher.failed_login_window_start = None
    teacher.locked_until = None
    session.execute(delete(db.LoginSession).where(db.LoginSession.teacher_id == teacher.id))
    session.commit()
    return password


def main(argv: Sequence[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    commands = parser.add_subparsers(dest="command", required=True)
    create = commands.add_parser("create")
    create.add_argument("--mode", choices=["random", "same"], required=True)
    create.add_argument("--out", help="隨機密碼模式必填：只輸出這一次的 CSV 檔案路徑")
    reset = commands.add_parser("reset")
    reset.add_argument("username")
    commands.add_parser("seed")
    args = parser.parse_args(argv)

    with Session(db.make_engine()) as session:
        if args.command == "reset":
            print(f"{args.username} 的新密碼：{reset_password(session, args.username)}")
            return
        if args.command == "seed":
            print(f"已建立 {seed_teachers(session)} 個帳號", file=sys.stderr)
            return
        if args.mode == "same":
            created = create_teachers(session, same_as_username=True)
        elif not args.out:
            parser.error("--mode random 需要 --out")
        else:
            # Opened before any account exists, so no password is made that cannot be written.
            with open(args.out, "x", newline="", encoding="utf-8") as file:
                created = create_teachers(session, same_as_username=False)
                writer = csv.writer(file)
                writer.writerow(["username", "password"])
                writer.writerows(created)
        print(f"已建立 {len(created)} 個帳號", file=sys.stderr)


if __name__ == "__main__":
    main()
