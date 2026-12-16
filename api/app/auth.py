import hashlib
import secrets
from datetime import timedelta
from typing import Annotated

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import APIRouter, Cookie, Depends, Request, Response
from pydantic import BaseModel, ConfigDict
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app import db
from app.config import CONFIG
from app.errors import ApiError
from app.unity import RateLimiter, client_ip

COOKIE = "session"
AUTH = CONFIG["auth"]

hasher = PasswordHasher()
# Verified when the username does not exist, so both failures take the same time.
DUMMY_HASH = hasher.hash("dummy")

router = APIRouter(prefix="/api/auth", tags=["auth"])


class Credentials(BaseModel):
    model_config = ConfigDict(extra="forbid")

    username: str
    password: str


class TeacherOut(BaseModel):
    username: str


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def password_matches(password_hash: str, password: str) -> bool:
    try:
        return hasher.verify(password_hash, password)
    except VerifyMismatchError:
        return False


def current_teacher(
    request: Request,
    token: Annotated[str | None, Cookie(alias=COOKIE)] = None,
) -> db.Teacher:
    teacher = None
    if token:
        # Its own session, closed before the route runs. A request that kept this connection
        # while waiting for the route's would lock the pool up once enough arrived together.
        with Session(request.app.state.engine) as session:
            teacher = session.scalar(
                select(db.Teacher)
                .join(db.LoginSession)
                .where(
                    db.LoginSession.token_hash == hash_token(token),
                    db.LoginSession.expires_at > db.now(),
                )
            )
    if teacher is None:
        raise ApiError(401, "unauthenticated", "尚未登入，或登入已過期")
    return teacher


def record_failure(teacher: db.Teacher) -> None:
    now = db.now()
    window = timedelta(minutes=AUTH["lockout_window_minutes"])
    start = teacher.failed_login_window_start
    if start is None or now - start > window:
        teacher.failed_login_count = 1
        teacher.failed_login_window_start = now
    else:
        teacher.failed_login_count += 1
    if teacher.failed_login_count >= AUTH["lockout_failures"]:
        teacher.locked_until = now + timedelta(minutes=AUTH["lockout_minutes"])


@router.post("/login")
def login(credentials: Credentials, request: Request, response: Response) -> TeacherOut:
    # Counted before anything else: every attempt costs a slow hash, whoever it names.
    limiter: RateLimiter = request.app.state.login_limiter
    limiter.count(client_ip(request), AUTH["login_rate_per_ip_per_minute"])
    engine = request.app.state.engine
    # The password is checked before the write transaction begins. Hashing is slow on purpose,
    # and inside the transaction every other teacher's save would wait behind it.
    with Session(engine) as session:
        found = session.scalar(
            select(db.Teacher).where(db.Teacher.username == credentials.username)
        )
    if found is None:
        password_matches(DUMMY_HASH, credentials.password)
        raise ApiError(401, "invalid_credentials", "帳號或密碼錯誤")
    locked = ApiError(
        429, "account_locked", f"登入失敗次數過多，請 {AUTH['lockout_minutes']} 分鐘後再試"
    )
    if found.locked_until is not None and found.locked_until > db.now():
        raise locked
    matches = password_matches(found.password_hash, credentials.password)

    with db.write_session(engine) as session:
        teacher = session.get_one(db.Teacher, found.id)
        now = db.now()
        # Asked again: another attempt may have locked the account while this one was hashing.
        if teacher.locked_until is not None and teacher.locked_until > now:
            raise locked
        # The password was reset meanwhile: what was checked is no longer this account's.
        if teacher.password_hash != found.password_hash:
            raise ApiError(401, "invalid_credentials", "帳號或密碼錯誤")
        if not matches:
            record_failure(teacher)
            session.commit()
            raise ApiError(401, "invalid_credentials", "帳號或密碼錯誤")

        teacher.failed_login_count = 0
        teacher.failed_login_window_start = None
        teacher.locked_until = None
        token = secrets.token_urlsafe(32)
        lifetime = timedelta(hours=AUTH["session_hours"])
        session.add(
            db.LoginSession(
                token_hash=hash_token(token),
                teacher_id=teacher.id,
                created_at=now,
                expires_at=now + lifetime,
            )
        )
        username = teacher.username
        session.commit()
    response.set_cookie(
        COOKIE,
        token,
        max_age=int(lifetime.total_seconds()),
        httponly=True,
        secure=True,
        samesite="lax",
    )
    return TeacherOut(username=username)


@router.post("/logout", status_code=204)
def logout(
    response: Response,
    _: Annotated[db.Teacher, Depends(current_teacher)],
    session: Annotated[Session, Depends(db.write_db)],
    token: Annotated[str, Cookie(alias=COOKIE)],
) -> None:
    session.execute(delete(db.LoginSession).where(db.LoginSession.token_hash == hash_token(token)))
    session.commit()
    response.delete_cookie(COOKIE, httponly=True, secure=True, samesite="lax")


@router.get("/me")
def me(teacher: Annotated[db.Teacher, Depends(current_teacher)]) -> TeacherOut:
    return TeacherOut(username=teacher.username)
