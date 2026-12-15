from typing import Annotated, Any

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, StringConstraints
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app import db
from app.auth import current_teacher
from app.config import CONFIG
from app.errors import ApiError
from app.idempotency import IdempotencyKey, run_once

router = APIRouter(prefix="/api/tags", tags=["tags"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
WriteDb = Annotated[Session, Depends(db.write_db)]
Name = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=CONFIG["limits"]["name_max_length"]
    ),
]


class TagInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name


def to_json(tag: db.Tag, creator: str | None, material_count: int) -> dict[str, Any]:
    return {
        "id": tag.id,
        "name": tag.name,
        "is_system": tag.is_system,
        "created_by": creator,
        "material_count": material_count,
    }


@router.get("")
def list_tags(_: Teacher, session: Annotated[Session, Depends(db.read_db)]) -> dict[str, Any]:
    rows = session.execute(
        select(db.Tag, db.Teacher.username, func.count(db.Material.id))
        .outerjoin(db.Teacher, db.Teacher.id == db.Tag.created_by)
        .outerjoin(db.Material, db.Material.tag_id == db.Tag.id)
        .group_by(db.Tag.id)
        .order_by(db.Tag.id)
    )
    return {"items": [to_json(tag, creator, count) for tag, creator, count in rows]}


@router.post("", status_code=201)
def create_tag(
    body: TagInput, teacher: Teacher, session: WriteDb, key: IdempotencyKey
) -> JSONResponse:
    def create() -> dict[str, Any]:
        if session.scalar(select(db.Tag).where(db.Tag.name == body.name)) is not None:
            raise ApiError(409, "tag_name_taken", f"已經有名為「{body.name}」的種類")
        tag = db.Tag(name=body.name, created_by=teacher.id, created_at=db.now())
        session.add(tag)
        session.flush()
        return to_json(tag, teacher.username, 0)

    return run_once(session, teacher.id, key, "POST /api/tags", body.model_dump(), 201, create)


@router.patch("/{tag_id}")
def rename_tag(tag_id: int, body: TagInput, teacher: Teacher, session: WriteDb) -> dict[str, Any]:
    tag = session.get(db.Tag, tag_id)
    if tag is None:
        raise ApiError(404, "not_found", "找不到這個種類")
    if tag.is_system:
        raise ApiError(403, "forbidden", "系統種類不能重新命名")
    if tag.created_by != teacher.id:
        raise ApiError(403, "forbidden", "只有建立者可以重新命名這個種類")
    taken = select(db.Tag).where(db.Tag.name == body.name, db.Tag.id != tag.id)
    if session.scalar(taken) is not None:
        raise ApiError(409, "tag_name_taken", f"已經有名為「{body.name}」的種類")
    tag.name = body.name
    materials = session.scalar(
        select(func.count()).select_from(db.Material).where(db.Material.tag_id == tag.id)
    )
    renamed = to_json(tag, teacher.username, materials or 0)
    session.commit()
    return renamed


@router.delete("/{tag_id}", status_code=204)
def delete_tag(tag_id: int, teacher: Teacher, session: WriteDb) -> None:
    tag = session.get(db.Tag, tag_id)
    if tag is None:
        raise ApiError(404, "not_found", "找不到這個種類")
    if tag.is_system:
        raise ApiError(403, "forbidden", "系統種類不能刪除")
    if tag.created_by != teacher.id:
        raise ApiError(403, "forbidden", "只有建立者可以刪除這個種類")
    in_use = session.scalar(
        select(func.count()).select_from(db.Material).where(db.Material.tag_id == tag.id)
    )
    if in_use:
        raise ApiError(409, "tag_not_empty", f"這個種類底下還有 {in_use} 個素材，不能刪除")
    generating = session.scalar(
        select(func.count()).select_from(db.Generation).where(db.Generation.tag_id == tag.id)
    )
    if generating:
        message = f"還有 {generating} 個生成結果要放進這個種類，不能刪除"
        raise ApiError(409, "tag_not_empty", message)
    session.delete(tag)
    session.commit()
