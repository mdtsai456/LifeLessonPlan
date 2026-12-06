from datetime import UTC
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

MAX_STUDENTS: int = CONFIG["students"]["max_per_teacher"]
MAX_SEQUENCE: int = CONFIG["students"]["max_sequence"]

router = APIRouter(prefix="/api/students", tags=["students"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
WriteDb = Annotated[Session, Depends(db.write_db)]


class StudentInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    display_name: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=CONFIG["limits"]["name_max_length"]
        ),
    ]


def to_json(student: db.Student) -> dict[str, Any]:
    return {
        "id": student.id,
        "code": student.code,
        "display_name": student.display_name,
        "created_at": student.created_at.replace(tzinfo=UTC).isoformat(),
        "updated_at": student.updated_at.replace(tzinfo=UTC).isoformat(),
    }


def own_student(session: Session, teacher: db.Teacher, student_id: int) -> db.Student:
    """The student, or 404 when it does not exist or belongs to another teacher."""
    student = session.scalar(
        select(db.Student).where(db.Student.id == student_id, db.Student.teacher_id == teacher.id)
    )
    if student is None:
        raise ApiError(404, "not_found", "找不到這位學生")
    return student


@router.get("")
def list_students(
    teacher: Teacher, session: Annotated[Session, Depends(db.read_db)]
) -> dict[str, Any]:
    students = session.scalars(
        select(db.Student).where(db.Student.teacher_id == teacher.id).order_by(db.Student.sequence)
    )
    return {"items": [to_json(student) for student in students], "max_students": MAX_STUDENTS}


@router.post("", status_code=201)
def create_student(
    body: StudentInput, teacher: Teacher, session: WriteDb, key: IdempotencyKey
) -> JSONResponse:
    def create() -> dict[str, Any]:
        owner = session.get_one(db.Teacher, teacher.id)
        count = session.scalar(
            select(func.count()).select_from(db.Student).where(db.Student.teacher_id == owner.id)
        )
        if count is not None and count >= MAX_STUDENTS:
            raise ApiError(409, "student_limit_reached", f"每位老師最多 {MAX_STUDENTS} 位學生")
        if owner.last_student_sequence >= MAX_SEQUENCE:
            raise ApiError(409, "student_code_exhausted", "學生代碼已用完，請聯絡工程師")
        owner.last_student_sequence += 1
        now = db.now()
        student = db.Student(
            teacher_id=owner.id,
            sequence=owner.last_student_sequence,
            code=f"{owner.username}Student{owner.last_student_sequence:03d}",
            display_name=body.display_name,
            created_at=now,
            updated_at=now,
        )
        session.add(student)
        session.flush()
        return to_json(student)

    return run_once(session, teacher.id, key, "POST /api/students", body.model_dump(), 201, create)


@router.patch("/{student_id}")
def rename_student(
    student_id: int, body: StudentInput, teacher: Teacher, session: WriteDb
) -> dict[str, Any]:
    student = own_student(session, teacher, student_id)
    student.display_name = body.display_name
    student.updated_at = db.now()
    result = to_json(student)
    session.commit()
    return result


@router.delete("/{student_id}", status_code=204)
def delete_student(student_id: int, teacher: Teacher, session: WriteDb) -> None:
    student = own_student(session, teacher, student_id)
    # Imported here because these modules import this one.
    from app.configurations import delete_configurations_of
    from app.game_flows import delete_flow_of, flow_of

    flow = flow_of(session, student.id)
    if flow is not None:
        delete_flow_of(session, flow)
        session.flush()
    delete_configurations_of(session, student.id)
    session.delete(student)
    session.commit()
