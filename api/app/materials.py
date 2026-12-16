import hashlib
import logging
import uuid
from datetime import UTC
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Form, Query, Request, Response, UploadFile
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints, model_validator
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app import db
from app.auth import current_teacher
from app.config import CONFIG
from app.errors import ApiError
from app.idempotency import IdempotencyKey, run_once
from app.images import process
from app.storage import Storage

MAX_UPLOAD_BYTES: int = CONFIG["images"]["max_upload_bytes"]
NAME_MAX: int = CONFIG["limits"]["name_max_length"]

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/materials", tags=["materials"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
ReadDb = Annotated[Session, Depends(db.read_db)]
WriteDb = Annotated[Session, Depends(db.write_db)]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX)]


class MaterialPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name | None = None
    is_private: Literal[False] | None = None

    @model_validator(mode="after")
    def changes_something(self) -> "MaterialPatch":
        if self.name is None and self.is_private is None:
            raise ValueError("至少要有一個欄位")
        return self


def to_json(material: db.Material, creator: str) -> dict[str, Any]:
    return {
        "id": material.id,
        "tag_id": material.tag_id,
        "type": material.type,
        "name": material.name,
        "is_private": material.is_private,
        "created_by": creator,
        "content_type": material.content_type,
        "size_bytes": material.size_bytes,
        "created_at": material.created_at.replace(tzinfo=UTC).isoformat(),
    }


def visible_to(teacher: db.Teacher) -> Any:
    """Shared materials, plus the teacher's own private ones."""
    return or_(db.Material.is_private.is_(False), db.Material.created_by == teacher.id)


def visible_material(
    session: Session, teacher: db.Teacher, material_id: int
) -> tuple[db.Material, str]:
    """The material and its creator's username, or 404 when the teacher may not see it."""
    row = session.execute(
        select(db.Material, db.Teacher.username)
        .join(db.Teacher, db.Teacher.id == db.Material.created_by)
        .where(db.Material.id == material_id, visible_to(teacher))
    ).first()
    if row is None:
        raise ApiError(404, "not_found", "找不到這個素材")
    return row[0], row[1]


def own_material(session: Session, teacher: db.Teacher, material_id: int) -> db.Material:
    material, _ = visible_material(session, teacher, material_id)
    if material.created_by != teacher.id:
        raise ApiError(403, "forbidden", "只有建立者可以修改或刪除這個素材")
    return material


def delete_files(storage: Storage, *keys: str) -> None:
    """Best effort: a file that cannot be deleted is left for the orphan sweep."""
    for key in keys:
        try:
            storage.delete(key)
        except Exception:
            log.exception("Could not delete %s from storage", key)


@router.get("")
def list_materials(
    teacher: Teacher,
    session: ReadDb,
    tag_id: int | None = None,
    exclude_tag_id: int | None = None,
    type: Literal["image", "model"] | None = None,
    q: str | None = None,
    mine: bool = False,
    page: Annotated[int, Query(ge=1)] = 1,
    page_size: Annotated[int, Query(ge=1, le=CONFIG["limits"]["materials_max_page_size"])] = CONFIG[
        "limits"
    ]["materials_page_size"],
) -> dict[str, Any]:
    conditions = [visible_to(teacher)]
    if tag_id is not None:
        conditions.append(db.Material.tag_id == tag_id)
    if exclude_tag_id is not None:
        conditions.append(db.Material.tag_id != exclude_tag_id)
    if type is not None:
        conditions.append(db.Material.type == type)
    if q:
        conditions.append(db.Material.name.contains(q, autoescape=True))
    if mine:
        conditions.append(db.Material.created_by == teacher.id)
    total = session.scalar(select(func.count()).select_from(db.Material).where(*conditions))
    rows = session.execute(
        select(db.Material, db.Teacher.username)
        .join(db.Teacher, db.Teacher.id == db.Material.created_by)
        .where(*conditions)
        .order_by(db.Material.id.desc())
        .limit(page_size)
        .offset((page - 1) * page_size)
    )
    return {
        "items": [to_json(material, creator) for material, creator in rows],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.post("", status_code=201)
def upload_material(
    request: Request,
    teacher: Teacher,
    key: IdempotencyKey,
    file: UploadFile,
    tag_id: Annotated[int, Form()],
    name: Annotated[Name, Form()],
    is_private: Annotated[bool, Form()] = False,
) -> JSONResponse:
    upload = file.file.read(MAX_UPLOAD_BYTES + 1)
    if len(upload) > MAX_UPLOAD_BYTES:
        raise ApiError(
            413, "file_too_large", f"檔案超過 {MAX_UPLOAD_BYTES // 1024 // 1024} MB 的上限"
        )
    image = process(upload)

    # The files go to storage first, outside any transaction, so a row never
    # points at a missing file. If the row is not written, the files are removed.
    storage: Storage = request.app.state.storage
    stem = uuid.uuid4().hex
    object_key = f"materials/{stem}.{image.extension}"
    thumbnail_key = f"thumbnails/{stem}.{image.extension}"
    created = False
    try:
        storage.put(object_key, image.data, image.content_type)
        storage.put(thumbnail_key, image.thumbnail, image.content_type)

        with db.write_session(request.app.state.engine) as session:

            def create() -> dict[str, Any]:
                nonlocal created
                if session.get(db.Tag, tag_id) is None:
                    raise ApiError(404, "not_found", "找不到這個種類")
                now = db.now()
                material = db.Material(
                    tag_id=tag_id,
                    type="image",
                    name=name,
                    is_private=is_private,
                    created_by=teacher.id,
                    object_key=object_key,
                    thumbnail_key=thumbnail_key,
                    content_type=image.content_type,
                    size_bytes=len(image.data),
                    created_at=now,
                    updated_at=now,
                )
                session.add(material)
                session.flush()
                created = True
                return to_json(material, teacher.username)

            fingerprint = {
                "file": hashlib.sha256(upload).hexdigest(),
                "tag_id": tag_id,
                "name": name,
                "is_private": is_private,
            }
            response = run_once(
                session, teacher.id, key, "POST /api/materials", fingerprint, 201, create
            )
    except BaseException:
        created = False
        raise
    finally:
        # Not created also covers a resend that got the earlier response back.
        if not created:
            delete_files(storage, object_key, thumbnail_key)
    return response


@router.get("/{material_id}")
def get_material(material_id: int, teacher: Teacher, session: ReadDb) -> dict[str, Any]:
    return to_json(*visible_material(session, teacher, material_id))


@router.patch("/{material_id}")
def update_material(
    material_id: int, body: MaterialPatch, teacher: Teacher, session: WriteDb
) -> dict[str, Any]:
    material = own_material(session, teacher, material_id)
    if body.name is not None:
        material.name = body.name
    if body.is_private is not None:
        material.is_private = False
    material.updated_at = db.now()
    result = to_json(material, teacher.username)
    session.commit()
    return result


@router.delete("/{material_id}", status_code=204)
def delete_material(material_id: int, request: Request, teacher: Teacher, session: WriteDb) -> None:
    material = own_material(session, teacher, material_id)
    in_use = session.scalar(
        select(func.count())
        .select_from(db.ConfigurationMaterial)
        .where(db.ConfigurationMaterial.material_id == material.id)
    )
    if in_use:
        raise ApiError(409, "material_in_use", f"還有 {in_use} 份配置使用這個素材，不能刪除")
    generating = session.scalar(
        select(func.count())
        .select_from(db.Generation)
        .where(db.Generation.source_material_id == material.id)
    )
    if generating:
        message = f"還有 {generating} 個生成結果使用這個素材，不能刪除"
        raise ApiError(409, "material_in_use", message)
    keys = (material.object_key, material.thumbnail_key)
    session.delete(material)
    session.commit()
    delete_files(request.app.state.storage, *keys)


def serve(request: Request, key: str, content_type: str) -> Response:
    data = request.app.state.storage.get(key)
    # A material's file never changes, so the browser may keep it for a while.
    return Response(
        data, media_type=content_type, headers={"Cache-Control": "private, max-age=3600"}
    )


@router.get("/{material_id}/file")
def material_file(
    material_id: int, request: Request, teacher: Teacher, session: ReadDb
) -> Response:
    material, _ = visible_material(session, teacher, material_id)
    return serve(request, material.object_key, material.content_type)


@router.get("/{material_id}/thumbnail")
def material_thumbnail(
    material_id: int, request: Request, teacher: Teacher, session: ReadDb
) -> Response:
    material, _ = visible_material(session, teacher, material_id)
    # A model's thumbnail is a picture, so its type comes from the file and not the material.
    is_png = material.thumbnail_key.endswith(".png")
    return serve(request, material.thumbnail_key, "image/png" if is_png else "image/jpeg")
