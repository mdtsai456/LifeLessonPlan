"""No request body is read past its limit, whoever sends it."""

import anyio
import pytest
from fastapi.testclient import TestClient
from starlette.types import Message

from app import main
from app.config import CONFIG
from tests.test_materials import png, upload


def test_a_body_that_says_it_is_too_large_is_refused_before_anyone_logs_in(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "REQUEST_MAX_BYTES", 100)

    response = client.post("/api/auth/login", content=b"x" * 101)

    assert response.status_code == 413
    assert response.json() == {"code": "request_too_large", "message": "請求內容太大"}


def test_a_body_at_the_limit_is_read(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    body = b'{"username": "Teacher001", "password": "correct-password"}'
    monkeypatch.setattr(main, "REQUEST_MAX_BYTES", len(body))

    response = client.post(
        "/api/auth/login", content=body, headers={"Content-Type": "application/json"}
    )

    assert response.status_code == 200


def test_an_upload_may_be_larger_than_other_requests(
    teacher: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(main, "REQUEST_MAX_BYTES", 100)
    assert upload(teacher, png()).status_code == 201

    monkeypatch.setattr(main, "UPLOAD_REQUEST_MAX_BYTES", 100)
    too_large = upload(teacher, png())
    assert (too_large.status_code, too_large.json()["code"]) == (413, "request_too_large")


def test_a_body_that_does_not_say_its_size_is_cut_off_at_the_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Counted as it arrives: the rest is never asked for, so it is never held in memory."""
    monkeypatch.setattr(main, "REQUEST_MAX_BYTES", 100)
    asked = 0
    sent: list[Message] = []

    async def receive() -> Message:
        nonlocal asked
        asked += 1
        return {"type": "http.request", "body": b"x" * 30, "more_body": True}

    async def send(message: Message) -> None:
        sent.append(message)

    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "https",
        "path": "/api/auth/login",
        "raw_path": b"/api/auth/login",
        "query_string": b"",
        "root_path": "",
        "server": ("testserver", 443),
        "client": ("203.0.113.7", 50000),
        "headers": [
            (b"content-type", b"application/json"),
            (b"transfer-encoding", b"chunked"),
            (b"x-csrf-protection", b"1"),
        ],
    }

    async def request() -> None:
        with anyio.fail_after(5):
            await client.app(scope, receive, send)

    anyio.run(request)

    assert asked == 4  # 120 bytes: the first chunk that goes past 100
    assert [message["status"] for message in sent if message["type"] == "http.response.start"] == [
        413
    ]


def test_the_upload_limit_leaves_room_for_the_largest_file() -> None:
    limits = CONFIG["limits"]
    room = limits["upload_request_max_bytes"] - CONFIG["images"]["max_upload_bytes"]
    assert room >= limits["request_max_bytes"]
    assert limits["request_max_bytes"] == 1024 * 1024
