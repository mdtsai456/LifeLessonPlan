"""建立老師帳號與重設密碼。

uv run python -m app.accounts create --mode random --out teachers.csv
uv run python -m app.accounts create --mode same      # 僅限上線前
uv run python -m app.accounts reset Teacher005
"""

import argparse
import csv
import secrets
import sys
from collections.abc import Sequence

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import db
from app.auth import hasher

TEACHER_COUNT = 100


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
    args = parser.parse_args(argv)

    with Session(db.make_engine()) as session:
        if args.command == "reset":
            print(f"{args.username} 的新密碼：{reset_password(session, args.username)}")
            return
        if args.mode == "random" and not args.out:
            parser.error("--mode random 需要 --out")
        created = create_teachers(session, same_as_username=args.mode == "same")
        if args.mode == "random":
            with open(args.out, "x", newline="", encoding="utf-8") as file:
                writer = csv.writer(file)
                writer.writerow(["username", "password"])
                writer.writerows(created)
        print(f"已建立 {len(created)} 個帳號", file=sys.stderr)


if __name__ == "__main__":
    main()
