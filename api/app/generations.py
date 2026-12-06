"""Generating 3D models from a library image, through the provider's queue.

A request is paid for once: its row is written before the provider is called, and nothing here
ever sends the same request again. A restart picks the unfinished rows up from the database.
"""

import asyncio
import json
import logging
import uuid
from datetime import UTC, timedelta
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from app import db
from app.auth import current_teacher
from app.config import CONFIG
from app.errors import ApiError
from app.fal import GenerationFailed, Generator, model_url
from app.glb import LIMITS, measure
from app.idempotency import IdempotencyKey, run_once
from app.materials import delete_files, visible_material
from app.materials import to_json as material_json
from app.storage import Storage

SETTINGS = CONFIG["generation"]
GLB = "model/gltf-binary"

log = logging.getLogger("uvicorn.error")
router = APIRouter(prefix="/api/generations", tags=["generations"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
ReadDb = Annotated[Session, Depends(db.read_db)]
WriteDb = Annotated[Session, Depends(db.write_db)]


class NewGeneration(BaseModel):
    model_config = ConfigDict(extra="forbid")

    source_material_id: int
    tag_id: int


class Confirmation(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=CONFIG["limits"]["name_max_length"]
        ),
    ]
    is_private: bool = False


def to_json(generation: db.Generation) -> dict[str, Any]:
    return {
        "id": generation.id,
        "tag_id": generation.tag_id,
        "source_material_id": generation.source_material_id,
        "status": generation.status,
        "error": generation.error,
        "size_bytes": generation.size_bytes,
        "triangles": generation.triangles,
        "created_at": generation.created_at.replace(tzinfo=UTC).isoformat(),
    }


def own_generation(session: Session, teacher: db.Teacher, generation_id: int) -> db.Generation:
    generation = session.scalar(
        select(db.Generation).where(
            db.Generation.id == generation_id, db.Generation.teacher_id == teacher.id
        )
    )
    if generation is None:
        raise ApiError(404, "not_found", "找不到這個生成結果")
    return generation


def fail(generation: db.Generation, message: str) -> None:
    generation.status = "failed"
    generation.error = message
    generation.updated_at = db.now()


def send(engine: Engine, storage: Storage, generator: Generator, generation_id: int) -> None:
    """Ask the provider for the generation's current tier and note where to follow it.

    Called once for each tier, right after the row for it is committed. The provider is called
    outside any transaction; if the process dies in between, the row is left without a status
    URL and fails later instead of being sent again.
    """
    with Session(engine) as session:
        generation = session.get_one(db.Generation, generation_id)
        tier = generation.tier
        source = session.get_one(db.Material, generation.source_material_id).object_key
    arguments = {
        "image_url": storage.url(source, SETTINGS["source_url_seconds"]),
        "texture_size": SETTINGS["texture_size"],
    }
    try:
        submitted = generator.submit(generator.models()[tier], arguments)
    except GenerationFailed as error:
        log.warning(json.dumps({"task": "generation", "id": generation_id, "error": str(error)}))
        submitted = None
    with db.write_session(engine) as session:
        current = session.get(db.Generation, generation_id)
        if current is None:
            return
        if submitted is None:
            fail(current, "生成服務沒有接受這個請求，請稍後再試")
        else:
            current.status_url = submitted.status_url
            current.response_url = submitted.response_url
            current.updated_at = db.now()
        session.commit()


@router.post("", status_code=201)
def start_generation(
    request: Request, body: NewGeneration, teacher: Teacher, session: WriteDb, key: IdempotencyKey
) -> JSONResponse:
    generator: Generator = request.app.state.generator
    if not generator.models():
        raise ApiError(503, "generation_unavailable", "尚未設定生成服務，請聯絡工程師")
    created: list[int] = []

    def create() -> dict[str, Any]:
        source, _ = visible_material(session, teacher, body.source_material_id)
        if source.type != "image":
            raise ApiError(422, "validation_error", "來源必須是圖片素材")
        if session.get(db.Tag, body.tag_id) is None:
            raise ApiError(404, "not_found", "找不到這個 Tag")
        now = db.now()
        generation = db.Generation(
            teacher_id=teacher.id,
            tag_id=body.tag_id,
            source_material_id=source.id,
            status="running",
            created_at=now,
            updated_at=now,
        )
        session.add(generation)
        session.flush()
        created.append(generation.id)
        return to_json(generation)

    response = run_once(
        session, teacher.id, key, "POST /api/generations", body.model_dump(), 201, create
    )
    # The row is committed before the provider is called, so a resend of this request finds
    # its record and never gets here a second time.
    for generation_id in created:
        send(request.app.state.engine, request.app.state.storage, generator, generation_id)
    return response


@router.get("")
def list_generations(teacher: Teacher, session: ReadDb) -> dict[str, Any]:
    rows = session.scalars(
        select(db.Generation)
        .where(db.Generation.teacher_id == teacher.id)
        .order_by(db.Generation.id.desc())
    )
    return {"items": [to_json(generation) for generation in rows]}


@router.get("/{generation_id}/file")
def generation_file(
    generation_id: int, request: Request, teacher: Teacher, session: ReadDb
) -> Response:
    generation = own_generation(session, teacher, generation_id)
    if generation.status != "ready":
        raise ApiError(409, "generation_not_ready", "這個生成結果還不能使用")
    return Response(request.app.state.storage.get(generation.object_key), media_type=GLB)


@router.post("/{generation_id}/confirm", status_code=201)
def confirm_generation(
    generation_id: int, body: Confirmation, request: Request, teacher: Teacher, session: WriteDb
) -> dict[str, Any]:
    generation = own_generation(session, teacher, generation_id)
    if generation.status != "ready":
        raise ApiError(409, "generation_not_ready", "這個生成結果還不能使用")
    source = session.get_one(db.Material, generation.source_material_id)
    storage: Storage = request.app.state.storage

    # Files first, as with uploads: a material row never points at a missing file.
    stem = uuid.uuid4().hex
    object_key = f"materials/{stem}.glb"
    thumbnail_key = f"thumbnails/{stem}.{source.thumbnail_key.rsplit('.', 1)[1]}"
    try:
        storage.put(object_key, storage.get(generation.object_key), GLB)
        # The picture the model was made from stands in for a rendering of the model.
        storage.put(thumbnail_key, storage.get(source.thumbnail_key), source.content_type)
        now = db.now()
        material = db.Material(
            tag_id=generation.tag_id,
            type="model",
            name=body.name,
            is_private=body.is_private,
            created_by=teacher.id,
            object_key=object_key,
            thumbnail_key=thumbnail_key,
            content_type=GLB,
            size_bytes=generation.size_bytes,
            created_at=now,
            updated_at=now,
        )
        session.add(material)
        temporary = generation.object_key
        session.delete(generation)
        session.flush()
        result = material_json(material, teacher.username)
        session.commit()
    except BaseException:
        delete_files(storage, object_key, thumbnail_key)
        raise
    delete_files(storage, temporary)
    return result


@router.delete("/{generation_id}", status_code=204)
def cancel_generation(
    generation_id: int, request: Request, teacher: Teacher, session: WriteDb
) -> None:
    generation = own_generation(session, teacher, generation_id)
    key = generation.object_key
    session.delete(generation)
    session.commit()
    if key:
        delete_files(request.app.state.storage, key)


def advance(engine: Engine, storage: Storage, generator: Generator, generation_id: int) -> None:
    """Move one running generation forward if the provider has finished it."""
    with Session(engine) as session:
        generation = session.get(db.Generation, generation_id)
        if generation is None or generation.status != "running":
            return
        status_url, response_url, tier = (
            generation.status_url,
            generation.response_url,
            generation.tier,
        )
        age = db.now() - generation.created_at
        unsent_for = db.now() - generation.updated_at

    # Everything that talks to the provider or to storage happens outside a transaction.
    outcome: dict[str, Any] = {"task": "generation", "id": generation_id, "tier": tier}
    key = ""
    retry = False
    try:
        if not status_url and unsent_for < timedelta(minutes=SETTINGS["unsent_minutes"]):
            return  # the request is being sent right now
        if not status_url or age > timedelta(minutes=SETTINGS["timeout_minutes"]):
            # Never accepted by the provider (a crash in between), or taking far too long.
            raise GenerationFailed("no result in time")
        if not generator.finished(status_url):
            return
        url = model_url(generator.result(response_url))
        # A little over the limit is still downloaded, so that the log can say how far over.
        data = generator.download(url, LIMITS["max_bytes"] * 4)
        try:
            measured = measure(data)
        except ValueError as error:
            raise GenerationFailed(str(error)) from None
        problems = measured.problems()
        outcome |= {
            "size_bytes": measured.size_bytes,
            "triangles": measured.triangles,
            "texture_long_edge": measured.texture_long_edge,
            "within_spec": not problems,
            "seconds": int(age.total_seconds()),
        }
        if problems:
            retry = tier + 1 < len(generator.models())
            message = "生成的模型不符合素材規格：" + "；".join(problems)
        else:
            key = f"generated/{uuid.uuid4().hex}.glb"
            storage.put(key, data, GLB)
            message = ""
    except GenerationFailed as error:
        outcome |= {"ok": False, "error": str(error)}
        message = "生成失敗，請再試一次"
    log.info(json.dumps(outcome, ensure_ascii=False))

    with db.write_session(engine) as session:
        generation = session.get(db.Generation, generation_id)
        if generation is None or generation.status != "running":
            # Cancelled while this was running.
            if key:
                delete_files(storage, key)
            return
        if key:
            generation.status = "ready"
            generation.object_key = key
            generation.size_bytes = outcome["size_bytes"]
            generation.triangles = outcome["triangles"]
            generation.updated_at = db.now()
        elif retry:
            generation.tier = tier + 1
            generation.status_url = generation.response_url = ""
            generation.updated_at = db.now()
        else:
            fail(generation, message)
        session.commit()
    if retry and not key:
        send(engine, storage, generator, generation_id)


def advance_all(engine: Engine, storage: Storage, generator: Generator) -> None:
    with Session(engine) as session:
        running = list(
            session.scalars(select(db.Generation.id).where(db.Generation.status == "running"))
        )
    for generation_id in running:
        try:
            advance(engine, storage, generator, generation_id)
        except Exception:
            log.exception(json.dumps({"task": "generation", "id": generation_id, "ok": False}))


def discard_old(engine: Engine, storage: Storage) -> int:
    """Delete generations nobody confirmed in time, with their files."""
    oldest = db.now() - timedelta(hours=SETTINGS["pending_hours"])
    with db.write_session(engine) as session:
        old = list(session.scalars(select(db.Generation).where(db.Generation.created_at < oldest)))
        keys = [generation.object_key for generation in old if generation.object_key]
        for generation in old:
            session.delete(generation)
        session.commit()
    delete_files(storage, *keys)
    return len(old)


async def loop(engine: Engine, storage: Storage, generator: Generator) -> None:
    while True:
        await asyncio.to_thread(advance_all, engine, storage, generator)
        await asyncio.sleep(SETTINGS["poll_seconds"])
