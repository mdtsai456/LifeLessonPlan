import hashlib
import json
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

from fastapi import Header
from fastapi.responses import JSONResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import db
from app.errors import ApiError

IdempotencyKey = Annotated[UUID, Header(alias="Idempotency-Key")]


def run_once(
    session: Session,
    teacher_id: int,
    key: UUID,
    endpoint: str,
    request: Any,
    status: int,
    create: Callable[[], Any],
) -> JSONResponse:
    """Run `create` and commit, unless this key was already used.

    Must be called inside a write_db transaction. Because writers take turns,
    a resend that arrives while the first request is running waits for it and
    then finds its record here. A failed `create` records nothing, so the same
    key can be tried again.
    """
    request_hash = hashlib.sha256(json.dumps(request, sort_keys=True).encode()).hexdigest()
    earlier = session.scalar(
        select(db.Operation).where(
            db.Operation.teacher_id == teacher_id,
            db.Operation.idempotency_key == str(key),
        )
    )
    if earlier is not None:
        if earlier.endpoint != endpoint or earlier.request_hash != request_hash:
            raise ApiError(422, "idempotency_key_reused", "這個識別碼已用於另一個請求")
        return JSONResponse(json.loads(earlier.response_body), earlier.response_status)

    body = create()
    session.add(
        db.Operation(
            teacher_id=teacher_id,
            idempotency_key=str(key),
            endpoint=endpoint,
            request_hash=request_hash,
            response_status=status,
            response_body=json.dumps(body),
            created_at=db.now(),
        )
    )
    session.commit()
    return JSONResponse(body, status)
