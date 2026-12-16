"""The two stateless APIs the Unity game reads. They never write or return a student's name."""

import hmac
import json
import math
import os
import threading
from collections import Counter
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import db
from app.config import CONFIG
from app.dialogue import loaded
from app.errors import ApiError

UNITY = CONFIG["unity"]

router = APIRouter(prefix="/api/unity", tags=["unity"])


class RateLimited(ApiError):
    def __init__(self, retry_after: int) -> None:
        super().__init__(429, "rate_limited", "請求太頻繁，請稍後再試")
        self.retry_after = retry_after


class RateLimiter:
    """Counts requests per minute in memory; there is only one server process."""

    def __init__(self) -> None:
        self.minute = 0
        self.counts: Counter[str] = Counter()
        # Requests are counted from several worker threads.
        self.lock = threading.Lock()

    def count(self, key: str, limit: int) -> None:
        with self.lock:
            seconds = db.now().timestamp()
            minute = math.floor(seconds / 60)
            if minute != self.minute:
                self.minute = minute
                self.counts.clear()
            self.counts[key] += 1
            count = self.counts[key]
        if count > limit:
            raise RateLimited(math.ceil((minute + 1) * 60 - seconds) or 1)


def client_ip(request: Request) -> str:
    # Railway's edge gives the caller's address in X-Real-IP. On Railway the client host comes
    # from X-Forwarded-For, which may start with whatever the caller sent, so it is a fallback.
    return request.headers.get("X-Real-IP") or (request.client.host if request.client else "")


def student_id(request: Request, student_code: str) -> int:
    """Rate-limit, then check the credentials, then find the student, in that order."""
    ip = client_ip(request)
    limiter: RateLimiter = request.app.state.unity_limiter
    limiter.count(ip, UNITY["rate_per_ip_per_minute"])
    limiter.count(f"{ip} {student_code}", UNITY["rate_per_student_per_minute"])

    key = os.environ.get("UNITY_API_KEY", "")
    key_ok = hmac.compare_digest(request.headers.get("X-Unity-Key", "").encode(), key.encode())
    probe_ok = hmac.compare_digest(
        request.headers.get("X-Probe", "").encode(), UNITY["probe"].encode()
    )
    # Without a configured key nobody gets in. Neither failure says which header was wrong.
    if not (key and key_ok and probe_ok):
        raise ApiError(401, "invalid_credentials", "憑證錯誤")

    with Session(request.app.state.engine) as session:
        found = session.scalar(select(db.Student.id).where(db.Student.code == student_code))
    if found is None:
        raise ApiError(404, "student_not_found", "沒有這個學生代碼")
    return found


StudentId = Annotated[int, Depends(student_id)]
ReadDb = Annotated[Session, Depends(db.read_db)]


@router.get("/students/{student_code}/game-flow")
def get_game_flow(student: StudentId, session: ReadDb) -> dict[str, Any]:
    flow = session.scalar(select(db.GameFlow).where(db.GameFlow.student_id == student))
    if flow is None:
        raise ApiError(404, "game_flow_not_found", "這位學生還沒有遊戲流程")
    content = json.loads(flow.content)
    for node in content["nodes"]:
        del node["position"]
    used = {node["configuration_id"] for node in content["nodes"] if node["type"] == "game"}
    configurations = session.scalars(
        select(db.GameConfiguration)
        .where(db.GameConfiguration.id.in_(used))
        .order_by(db.GameConfiguration.id)
    )
    return {
        "revision": flow.revision,
        **content,
        "configurations": [
            {
                "configuration_id": configuration.id,
                "game_type": configuration.game_type,
                "revision": configuration.revision,
            }
            for configuration in configurations
        ],
    }


@router.get("/students/{student_code}/game-configurations/{configuration_id}")
def get_game_configuration(
    request: Request, configuration_id: str, student: StudentId, session: ReadDb
) -> dict[str, Any]:
    # Taken as text so that a malformed ID gets the same plain error as a missing one. So does
    # one too long for the database to hold as a number.
    configuration = (
        session.scalar(
            select(db.GameConfiguration).where(
                db.GameConfiguration.id == int(configuration_id),
                db.GameConfiguration.student_id == student,
            )
        )
        if configuration_id.isdecimal() and len(configuration_id) <= 18
        else None
    )
    if configuration is None:
        raise ApiError(404, "configuration_not_found", "沒有這份配置")
    materials = session.execute(
        select(db.Material, db.Tag.name)
        .join(db.ConfigurationMaterial, db.ConfigurationMaterial.material_id == db.Material.id)
        .join(db.Tag, db.Tag.id == db.Material.tag_id)
        .where(db.ConfigurationMaterial.configuration_id == configuration.id)
        .order_by(db.Material.id)
    ).all()
    return {
        "configuration_id": configuration.id,
        "game_type": configuration.game_type,
        "schema_version": configuration.schema_version,
        "revision": configuration.revision,
        **loaded(configuration.content),
        "materials": [
            {
                "material_id": material.id,
                "type": material.type,
                "name": material.name,
                "url": request.app.state.storage.url(
                    material.object_key, UNITY["presigned_url_seconds"]
                ),
                "size_bytes": material.size_bytes,
                "tag_id": material.tag_id,
                "tag_name": tag_name,
            }
            for material, tag_name in materials
        ],
    }
