from typing import cast

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app import auth, db
from tests.conftest import Clock, add_teacher
from tests.test_generations import writes_are_free

GOOD = {"username": "Teacher001", "password": "correct-password"}
BAD = {"username": "Teacher001", "password": "wrong"}


def login(client: TestClient, body: dict[str, str] = GOOD) -> int:
    status: int = client.post("/api/auth/login", json=body).status_code
    return status


def test_login_sets_a_protected_cookie_and_identifies_the_teacher(client: TestClient) -> None:
    response = client.post("/api/auth/login", json=GOOD)

    assert response.status_code == 200
    assert response.json() == {"username": "Teacher001"}
    cookie = response.headers["set-cookie"].lower()
    assert "httponly" in cookie and "secure" in cookie and "samesite=lax" in cookie
    assert "max-age=86400" in cookie
    assert client.get("/api/auth/me").json() == {"username": "Teacher001"}


def test_only_the_hash_of_the_cookie_is_stored(client: TestClient, engine: Engine) -> None:
    login(client)
    with Session(engine) as session:
        stored = session.scalar(select(db.LoginSession.token_hash))
    assert stored != client.cookies["session"]


def test_wrong_password_and_unknown_user_get_the_same_error(client: TestClient) -> None:
    wrong = client.post("/api/auth/login", json=BAD)
    unknown = client.post("/api/auth/login", json={"username": "Nobody", "password": "x"})

    assert wrong.status_code == unknown.status_code == 401
    assert wrong.json() == unknown.json()
    assert wrong.json()["code"] == "invalid_credentials"
    assert "session" not in client.cookies


def test_malformed_login_body_is_a_validation_error(client: TestClient) -> None:
    response = client.post("/api/auth/login", json={"username": "Teacher001"})

    assert response.status_code == 422
    assert response.json()["code"] == "validation_error"
    assert response.json()["details"][0]["field"] == "password"


def test_without_login_me_and_logout_are_rejected(client: TestClient) -> None:
    for response in (client.get("/api/auth/me"), client.post("/api/auth/logout")):
        assert response.status_code == 401
        assert response.json()["code"] == "unauthenticated"


def test_unknown_cookie_is_rejected(client: TestClient) -> None:
    client.cookies.set("session", "made-up")
    assert client.get("/api/auth/me").status_code == 401


def test_logout_ends_the_session_on_the_server(client: TestClient) -> None:
    login(client)
    token = client.cookies["session"]

    assert client.post("/api/auth/logout").status_code == 204
    assert "session" not in client.cookies

    client.cookies.set("session", token)
    assert client.get("/api/auth/me").status_code == 401


def test_session_expires_exactly_at_24_hours(client: TestClient, clock: Clock) -> None:
    login(client)

    clock.advance(hours=23, minutes=59, seconds=59)
    assert client.get("/api/auth/me").status_code == 200

    clock.advance(seconds=1)
    assert client.get("/api/auth/me").status_code == 401


def test_using_the_session_does_not_extend_it(client: TestClient, clock: Clock) -> None:
    login(client)
    clock.advance(hours=23)
    client.get("/api/auth/me")
    clock.advance(hours=1)
    assert client.get("/api/auth/me").status_code == 401


def test_five_failures_lock_that_address_out_even_for_the_right_password(
    client: TestClient,
) -> None:
    assert [login(client, BAD) for _ in range(5)] == [401] * 5

    response = client.post("/api/auth/login", json=GOOD)
    assert response.status_code == 429
    assert response.json()["code"] == "account_locked"


def test_failures_from_elsewhere_do_not_keep_the_teacher_out(client: TestClient) -> None:
    """Otherwise anyone could keep every teacher out without knowing a password."""
    outsider = {"X-Real-IP": "203.0.113.7"}
    for _ in range(6):
        client.post("/api/auth/login", json=BAD, headers=outsider)

    school = {"X-Real-IP": "198.51.100.4"}
    assert client.post("/api/auth/login", json=GOOD, headers=school).status_code == 200
    assert client.post("/api/auth/login", json=GOOD, headers=outsider).status_code == 429


def test_a_lock_is_for_one_account_only(
    client: TestClient, engine: Engine, teacher_hash: str
) -> None:
    add_teacher(engine, "Teacher002", teacher_hash)
    for _ in range(5):
        login(client, BAD)

    assert login(client, {"username": "Teacher002", "password": "correct-password"}) == 200


def test_failures_are_forgotten_once_their_window_is_over(client: TestClient, clock: Clock) -> None:
    for n in range(3):
        client.post("/api/auth/login", json=BAD, headers={"X-Real-IP": f"203.0.113.{n}"})
    lockouts: auth.Lockouts = cast(FastAPI, client.app).state.lockouts
    assert len(lockouts.failures) == 3

    clock.advance(minutes=15, seconds=1)
    login(client, BAD)

    assert len(lockouts.failures) == 1


def test_four_failures_do_not_lock(client: TestClient) -> None:
    for _ in range(4):
        login(client, BAD)
    assert login(client) == 200


def test_lock_lifts_after_15_minutes(client: TestClient, clock: Clock) -> None:
    for _ in range(5):
        login(client, BAD)

    clock.advance(minutes=14, seconds=59)
    assert login(client) == 429

    clock.advance(seconds=1)
    assert login(client) == 200


def test_failures_outside_the_15_minute_window_do_not_add_up(
    client: TestClient, clock: Clock
) -> None:
    for _ in range(4):
        login(client, BAD)
    clock.advance(minutes=15, seconds=1)
    login(client, BAD)

    assert login(client) == 200


def test_successful_login_clears_the_failure_count(client: TestClient) -> None:
    for _ in range(4):
        login(client, BAD)
    login(client)
    for _ in range(4):
        login(client, BAD)

    assert login(client) == 200


def test_write_requests_without_the_csrf_header_are_rejected(
    client: TestClient, engine: Engine
) -> None:
    del client.headers["X-CSRF-Protection"]

    response = client.post("/api/auth/login", json=GOOD)

    assert response.status_code == 403
    assert response.json()["code"] == "csrf_header_missing"
    with Session(engine) as session:
        assert session.scalar(select(func.count()).select_from(db.LoginSession)) == 0


def test_read_requests_do_not_need_the_csrf_header(client: TestClient) -> None:
    login(client)
    del client.headers["X-CSRF-Protection"]
    assert client.get("/api/auth/me").status_code == 200


def test_the_password_is_checked_while_others_can_still_write(
    client: TestClient, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    free = []
    check = auth.password_matches

    def watched(password_hash: str, password: str) -> bool:
        free.append(writes_are_free(engine))
        return check(password_hash, password)

    monkeypatch.setattr(auth, "password_matches", watched)

    assert login(client) == 200
    assert login(client, BAD) == 401
    assert login(client, {"username": "Nobody", "password": "wrong"}) == 401
    assert free == [True, True, True]


def test_a_password_reset_while_it_was_being_checked_does_not_log_in(
    client: TestClient, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    check = auth.password_matches

    def reset_meanwhile(password_hash: str, password: str) -> bool:
        with Session(engine) as session:
            session.get_one(db.Teacher, 1).password_hash = auth.hasher.hash("new-password")
            session.commit()
        return check(password_hash, password)

    monkeypatch.setattr(auth, "password_matches", reset_meanwhile)

    assert login(client) == 401
    with Session(engine) as session:
        assert session.scalar(select(func.count()).select_from(db.LoginSession)) == 0


def test_each_ip_may_try_to_log_in_only_so_often_a_minute(
    client: TestClient, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    """It bounds how much hashing one address can cause; it does not stop it."""
    monkeypatch.setitem(auth.AUTH, "login_rate_per_ip_per_minute", 3)
    here = {"X-Real-IP": "203.0.113.7"}
    for n in range(3):
        unknown = {"username": f"Nobody{n}", "password": "x"}
        assert client.post("/api/auth/login", json=unknown, headers=here).status_code == 401

    limited = client.post("/api/auth/login", json=GOOD, headers=here)
    assert (limited.status_code, limited.json()["code"]) == (429, "rate_limited")
    assert 1 <= int(limited.headers["Retry-After"]) <= 60
    elsewhere = {"X-Real-IP": "203.0.113.8"}
    assert client.post("/api/auth/login", json=GOOD, headers=elsewhere).status_code == 200

    clock.advance(seconds=60)
    assert client.post("/api/auth/login", json=GOOD, headers=here).status_code == 200


def test_the_login_limit_is_the_agreed_one() -> None:
    assert auth.AUTH["login_rate_per_ip_per_minute"] == 20
