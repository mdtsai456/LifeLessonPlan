import json
import math
from collections.abc import Callable
from datetime import UTC
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    ValidationError,
    field_validator,
    model_validator,
)
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app import db, shopping
from app.auth import current_teacher
from app.config import CONFIG
from app.dialogue import loaded
from app.errors import ApiError, broken_rule, validation_details
from app.idempotency import IdempotencyKey, run_once
from app.materials import visible_to
from app.students import own_student

LIMITS = CONFIG["limits"]
PARKOUR = CONFIG["decision_parkour"]
ARENA = CONFIG["sort_arena"]
VACUUM = CONFIG["pair_vacuum"]
MARKET = CONFIG["market_shopping"]
# Every slot of the supermarket, with the name of the only tag its area takes, if any.
MARKET_SLOTS: dict[str, str | None] = {
    f"{area['id']}-{number}": area.get("tag")
    for area in MARKET["areas"]
    for number in range(1, area["slots"] + 1)
}
COPY_SUFFIX = "（副本）"

router = APIRouter(prefix="/api", tags=["configurations"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
ReadDb = Annotated[Session, Depends(db.read_db)]
WriteDb = Annotated[Session, Depends(db.write_db)]
Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=LIMITS["name_max_length"]),
]
Speaker = Literal["teacher", "student"]


class Line(BaseModel):
    model_config = ConfigDict(extra="forbid")

    speaker: Speaker
    text: Annotated[
        str,
        StringConstraints(
            strip_whitespace=True, min_length=1, max_length=LIMITS["dialogue_line_max_length"]
        ),
    ]


Dialogue = Annotated[list[Line], Field(min_length=1, max_length=LIMITS["dialogue_max_lines"])]
MaterialId = Annotated[int, Field(ge=1)]
FourMaterials = Annotated[list[MaterialId], Field(min_length=4, max_length=4)]
GameType = Literal[
    "memory_match", "decision_parkour", "sort_arena", "pair_vacuum", "market_shopping"
]


class Settings(BaseModel):
    """What every game's settings can tell the shared configuration code."""

    model_config = ConfigDict(extra="forbid")

    def material_ids(self) -> list[int]:
        """Every material the settings use, each one once."""
        raise NotImplementedError

    def material_type(self) -> str:
        raise NotImplementedError

    def check(self, session: Session, tag_of: dict[int, int]) -> None:
        """Rules that need the database. `tag_of` gives the tag of each material used."""


class MemoryMatchSettings(Settings):
    """The four correct pictures share one tag, and no distractor has that tag."""

    memory_seconds: Annotated[float, Field(gt=0)]
    pair_material_ids: FourMaterials
    distractor_material_ids: FourMaterials

    @field_validator("memory_seconds")
    @classmethod
    def finite(cls, value: float) -> float:
        if not math.isfinite(value):
            raise ValueError("必須是有限的數字")
        return value

    @model_validator(mode="after")
    def eight_different_materials(self) -> "MemoryMatchSettings":
        if len(set(self.material_ids())) != 8:
            raise ValueError("八個素材不能重複")
        return self

    def material_ids(self) -> list[int]:
        return self.pair_material_ids + self.distractor_material_ids

    def material_type(self) -> str:
        return "image"

    def check(self, session: Session, tag_of: dict[int, int]) -> None:
        correct = {tag_of[material_id] for material_id in self.pair_material_ids}
        if len(correct) != 1:
            raise ApiError(422, "validation_error", "四張正確圖片必須是同一個種類")
        if any(tag_of[material_id] in correct for material_id in self.distractor_material_ids):
            raise ApiError(422, "validation_error", "干擾圖片不能和正確圖片同一個種類")


class Question(BaseModel):
    model_config = ConfigDict(extra="forbid")

    correct_material_id: MaterialId
    distractor_material_ids: Annotated[list[MaterialId], Field(min_length=2, max_length=2)]

    @model_validator(mode="after")
    def three_different_materials(self) -> "Question":
        if len({self.correct_material_id, *self.distractor_material_ids}) != 3:
            raise ValueError("同一題的三個素材不能重複")
        return self


class DecisionParkourSettings(Settings):
    theme: Name
    speed: Annotated[float, Field(gt=0, allow_inf_nan=False)]
    questions: Annotated[
        list[Question],
        Field(min_length=PARKOUR["questions"], max_length=PARKOUR["questions"]),
    ]

    def material_ids(self) -> list[int]:
        # Different questions may share a material, so repeats are dropped.
        used = [
            material_id
            for question in self.questions
            for material_id in (question.correct_material_id, *question.distractor_material_ids)
        ]
        return list(dict.fromkeys(used))

    def material_type(self) -> str:
        return "model"


class Category(BaseModel):
    """One goal: the name the teacher gives it and the models that belong in it."""

    model_config = ConfigDict(extra="forbid")

    name: Name
    material_ids: Annotated[list[MaterialId], Field(min_length=1)]


class SortArenaSettings(Settings):
    categories: Annotated[
        list[Category], Field(min_length=ARENA["goals"], max_length=ARENA["goals"])
    ]

    @model_validator(mode="after")
    def rules_across_categories(self) -> "SortArenaSettings":
        names = [category.name for category in self.categories]
        if len(set(names)) != len(names):
            raise ValueError("分類名稱不能重複")
        ids = self.material_ids()
        if len(set(ids)) != len(ids):
            raise ValueError("同一份配置的模型不能重複")
        if len(ids) > ARENA["max_models"]:
            raise ValueError(f"{ARENA['goals']} 個球門最多 {ARENA['max_models']} 個模型")
        return self

    def material_ids(self) -> list[int]:
        return [
            material_id for category in self.categories for material_id in category.material_ids
        ]

    def material_type(self) -> str:
        return "model"


class PairVacuumSettings(Settings):
    """Each pair model appears twice in the game and each distractor once."""

    pair_material_ids: Annotated[
        list[MaterialId], Field(min_length=VACUUM["min_pairs"], max_length=VACUUM["max_pairs"])
    ]
    distractor_material_ids: Annotated[
        list[MaterialId],
        Field(min_length=VACUUM["min_distractors"], max_length=VACUUM["max_distractors"]),
    ]

    @model_validator(mode="after")
    def all_different_materials(self) -> "PairVacuumSettings":
        ids = self.material_ids()
        if len(set(ids)) != len(ids):
            raise ValueError("配對與干擾的模型都不能重複")
        return self

    def material_ids(self) -> list[int]:
        return self.pair_material_ids + self.distractor_material_ids

    def material_type(self) -> str:
        return "model"


class MarketSlot(BaseModel):
    model_config = ConfigDict(extra="forbid")

    slot_id: str
    material_id: MaterialId
    stock: Annotated[int, Field(ge=1, le=MARKET["max_stock_per_slot"])]


class MarketPrice(BaseModel):
    model_config = ConfigDict(extra="forbid")

    material_id: MaterialId
    price: Annotated[int, Field(ge=0, le=MARKET["max_price"])]


class MarketCondition(BaseModel):
    model_config = ConfigDict(extra="forbid")

    type: shopping.Subject
    operator: shopping.Operator
    value: Annotated[int, Field(ge=0, le=MARKET["max_condition_value"])]
    material_id: MaterialId | None = None
    tag_id: Annotated[int, Field(ge=1)] | None = None

    @model_validator(mode="after")
    def names_what_its_type_needs(self) -> "MarketCondition":
        needs_product = self.type == "product_quantity"
        needs_category = self.type.startswith("category")
        if needs_product != (self.material_id is not None):
            raise ValueError("只有商品數量條件要指定商品，而且一定要指定")
        if needs_category != (self.tag_id is not None):
            raise ValueError("只有分類條件要指定分類，而且一定要指定")
        return self


class MarketShoppingSettings(Settings):
    """Only the slots that hold something are listed; the rest of the supermarket is empty."""

    mode: Literal["order_list", "budget", "order_list_budget"]
    slots: Annotated[list[MarketSlot], Field(min_length=1, max_length=len(MARKET_SLOTS))]
    prices: list[MarketPrice]
    order_list: list[MaterialId]
    conditions: Annotated[list[MarketCondition], Field(max_length=MARKET["max_conditions"])]

    def stock(self) -> dict[int, int]:
        """How many of each product the whole supermarket holds."""
        totals: dict[int, int] = {}
        for slot in self.slots:
            totals[slot.material_id] = totals.get(slot.material_id, 0) + slot.stock
        return totals

    @model_validator(mode="after")
    def rules_across_the_parts(self) -> "MarketShoppingSettings":
        slot_ids = [slot.slot_id for slot in self.slots]
        unknown = [slot_id for slot_id in slot_ids if slot_id not in MARKET_SLOTS]
        if unknown:
            raise ValueError(f"沒有 {unknown[0]} 這個插槽")
        if len(set(slot_ids)) != len(slot_ids):
            raise ValueError("同一個插槽不能設定兩次")

        stock = self.stock()
        priced = [price.material_id for price in self.prices]
        if len(set(priced)) != len(priced):
            raise ValueError("同一個商品只能有一個價格")
        mentioned = [
            *priced,
            *self.order_list,
            *(c.material_id for c in self.conditions if c.material_id is not None),
        ]
        missing = [material_id for material_id in mentioned if material_id not in stock]
        if missing:
            raise ValueError(f"素材 {missing[0]} 沒有放在任何插槽")

        ordered = self.mode != "budget"
        budgeted = self.mode != "order_list"
        if ordered != bool(self.order_list):
            raise ValueError("購物清單在有清單的模式至少一項，在「自由購買」必須是空的")
        if budgeted != bool(self.conditions):
            raise ValueError("條件在有預算的模式至少一個，在「照清單買」必須是空的")
        if budgeted and set(priced) != set(stock):
            raise ValueError("有預算的模式中，每個商品都要設定價格")
        for material_id in stock:
            if self.order_list.count(material_id) > stock[material_id]:
                raise ValueError(f"購物清單要買的素材 {material_id} 比庫存還多")
        return self

    def material_ids(self) -> list[int]:
        return list(self.stock())

    def material_type(self) -> str:
        return "model"

    def check(self, session: Session, tag_of: dict[int, int]) -> None:
        tag_names = dict(session.execute(select(db.Tag.id, db.Tag.name)).all())
        for slot in self.slots:
            only = MARKET_SLOTS[slot.slot_id]
            if only is not None and tag_names[tag_of[slot.material_id]] != only:
                raise ApiError(
                    422, "validation_error", f"插槽 {slot.slot_id} 只能放「{only}」的商品"
                )
        on_display = {tag_of[slot.material_id] for slot in self.slots}
        for condition in self.conditions:
            if condition.tag_id is not None and condition.tag_id not in tag_names:
                raise ApiError(422, "validation_error", f"沒有種類 {condition.tag_id}")
            if condition.tag_id is not None and condition.tag_id not in on_display:
                raise ApiError(
                    422,
                    "validation_error",
                    f"分類條件只能選用已上架商品的分類，沒有商品屬於「{tag_names[condition.tag_id]}」",
                )

        prices = {price.material_id: price.price for price in self.prices}
        products = [
            shopping.Product(
                material_id=material_id,
                tag_id=tag_of[material_id],
                stock=stock,
                price=prices.get(material_id, 0),
                at_least=self.order_list.count(material_id),
            )
            for material_id, stock in self.stock().items()
        ]
        conditions = [shopping.Condition(**c.model_dump()) for c in self.conditions]
        try:
            possible = shopping.can_be_completed(
                products, conditions, MARKET["max_feasibility_work"]
            )
        except shopping.TooComplex:
            raise ApiError(
                422,
                "validation_error",
                "條件太複雜，無法確認這份配置能過關。請減少分類條件或降低金額",
            ) from None
        if not possible:
            raise ApiError(422, "validation_error", "沒有任何一種買法能滿足全部條件，學生無法過關")


# One entry per game: its schema version and its settings.
# Memory match version 1 had three correct pictures and three distractors, of any tag.
GAMES: dict[str, tuple[int, type[Settings]]] = {
    "memory_match": (2, MemoryMatchSettings),
    "decision_parkour": (1, DecisionParkourSettings),
    "sort_arena": (1, SortArenaSettings),
    "pair_vacuum": (1, PairVacuumSettings),
    "market_shopping": (1, MarketShoppingSettings),
}


class Content(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: Name
    opening_dialogue: Dialogue
    ending_dialogue: Dialogue
    settings: dict[str, Any]


class NewConfiguration(Content):
    game_type: GameType


class UpdatedConfiguration(Content):
    revision: Annotated[int, Field(ge=1)]


class CopyTargets(BaseModel):
    target_student_ids: Annotated[
        list[int], Field(min_length=1, max_length=CONFIG["students"]["max_per_teacher"])
    ]

    @field_validator("target_student_ids")
    @classmethod
    def no_repeats(cls, value: list[int]) -> list[int]:
        if len(set(value)) != len(value):
            raise ValueError("目標學生不能重複")
        return value


def needs_dialogue(content: str) -> bool:
    """Whether a configuration saved before dialogue was required still lacks some."""
    stored = json.loads(content)
    return not (stored["opening_dialogue"] and stored["ending_dialogue"])


def summary(configuration: db.GameConfiguration, in_game_flow: bool) -> dict[str, Any]:
    return {
        "id": configuration.id,
        "game_type": configuration.game_type,
        "name": configuration.name,
        "revision": configuration.revision,
        "in_game_flow": in_game_flow,
        "needs_dialogue": needs_dialogue(configuration.content),
        "updated_at": configuration.updated_at.replace(tzinfo=UTC).isoformat(),
    }


def to_json(configuration: db.GameConfiguration) -> dict[str, Any]:
    return {
        "id": configuration.id,
        "student_id": configuration.student_id,
        "game_type": configuration.game_type,
        "schema_version": configuration.schema_version,
        "revision": configuration.revision,
        "name": configuration.name,
        **loaded(configuration.content),
        "created_at": configuration.created_at.replace(tzinfo=UTC).isoformat(),
        "updated_at": configuration.updated_at.replace(tzinfo=UTC).isoformat(),
    }


def own_configuration(
    session: Session, teacher: db.Teacher, configuration_id: int
) -> db.GameConfiguration:
    """The configuration, or 404 when it is missing or its student is another teacher's."""
    configuration = session.scalar(
        select(db.GameConfiguration)
        .join(db.Student, db.Student.id == db.GameConfiguration.student_id)
        .where(db.GameConfiguration.id == configuration_id, db.Student.teacher_id == teacher.id)
    )
    if configuration is None:
        raise ApiError(404, "not_found", "找不到這份配置")
    return configuration


def checked_settings(
    session: Session, teacher: db.Teacher, game_type: str, raw: dict[str, Any]
) -> Settings:
    """Validate the game's settings and that every material may be used by this teacher."""
    try:
        settings = GAMES[game_type][1].model_validate(raw)
    except ValidationError as error:
        details = validation_details(error.errors())
        for detail in details:
            detail["field"] = f"settings.{detail['field']}".rstrip(".")
        message = f"遊戲設定不合規則：{broken_rule(error.errors(), prefix='settings.')}"
        raise ApiError(422, "validation_error", message, details) from None

    ids = settings.material_ids()
    usable = dict(
        session.execute(
            select(db.Material.id, db.Material.tag_id).where(
                db.Material.id.in_(ids),
                db.Material.type == settings.material_type(),
                visible_to(teacher),
            )
        ).all()
    )
    unusable = [material_id for material_id in ids if material_id not in usable]
    if unusable:
        raise ApiError(
            422,
            "validation_error",
            "有素材不存在、類型不符，或是其他老師的私有素材",
            [
                {"code": "material_unusable", "message": f"素材 {material_id} 無法使用"}
                for material_id in unusable
            ],
        )
    settings.check(session, usable)
    return settings


def stored_content(body: Content, settings: Settings) -> str:
    return json.dumps(
        {
            "opening_dialogue": [line.model_dump() for line in body.opening_dialogue],
            "ending_dialogue": [line.model_dump() for line in body.ending_dialogue],
            "settings": settings.model_dump(),
        },
        ensure_ascii=False,
    )


def link_materials(session: Session, configuration_id: int, material_ids: list[int]) -> None:
    session.execute(
        delete(db.ConfigurationMaterial).where(
            db.ConfigurationMaterial.configuration_id == configuration_id
        )
    )
    session.add_all(
        db.ConfigurationMaterial(configuration_id=configuration_id, material_id=material_id)
        for material_id in material_ids
    )


def delete_configurations_of(session: Session, student_id: int) -> None:
    """Used when a student is deleted."""
    ids = select(db.GameConfiguration.id).where(db.GameConfiguration.student_id == student_id)
    session.execute(
        delete(db.ConfigurationMaterial).where(db.ConfigurationMaterial.configuration_id.in_(ids))
    )
    session.execute(
        delete(db.GameConfiguration).where(db.GameConfiguration.student_id == student_id)
    )


@router.get("/students/{student_id}/configurations")
def list_configurations(
    student_id: int,
    teacher: Teacher,
    session: ReadDb,
    game_type: GameType | None = None,
) -> dict[str, Any]:
    own_student(session, teacher, student_id)
    query = select(db.GameConfiguration).where(db.GameConfiguration.student_id == student_id)
    if game_type is not None:
        query = query.where(db.GameConfiguration.game_type == game_type)
    rows = session.scalars(query.order_by(db.GameConfiguration.id))
    in_flow = set(
        session.scalars(
            select(db.GameFlowConfiguration.configuration_id)
            .join(db.GameFlow, db.GameFlow.id == db.GameFlowConfiguration.game_flow_id)
            .where(db.GameFlow.student_id == student_id)
        )
    )
    return {
        "items": [summary(configuration, configuration.id in in_flow) for configuration in rows]
    }


@router.post("/students/{student_id}/configurations", status_code=201)
def create_configuration(
    student_id: int, body: NewConfiguration, teacher: Teacher, session: WriteDb, key: IdempotencyKey
) -> JSONResponse:
    def create() -> dict[str, Any]:
        own_student(session, teacher, student_id)
        settings = checked_settings(session, teacher, body.game_type, body.settings)
        now = db.now()
        configuration = db.GameConfiguration(
            student_id=student_id,
            game_type=body.game_type,
            name=body.name,
            schema_version=GAMES[body.game_type][0],
            revision=1,
            content=stored_content(body, settings),
            created_at=now,
            updated_at=now,
        )
        session.add(configuration)
        session.flush()
        link_materials(session, configuration.id, settings.material_ids())
        return to_json(configuration)

    endpoint = f"POST /api/students/{student_id}/configurations"
    return run_once(session, teacher.id, key, endpoint, body.model_dump(), 201, create)


@router.get("/configurations/{configuration_id}")
def get_configuration(configuration_id: int, teacher: Teacher, session: ReadDb) -> dict[str, Any]:
    return to_json(own_configuration(session, teacher, configuration_id))


@router.put("/configurations/{configuration_id}")
def update_configuration(
    configuration_id: int, body: UpdatedConfiguration, teacher: Teacher, session: WriteDb
) -> dict[str, Any]:
    configuration = own_configuration(session, teacher, configuration_id)
    settings = checked_settings(session, teacher, configuration.game_type, body.settings)
    updated = session.execute(
        update(db.GameConfiguration)
        .where(
            db.GameConfiguration.id == configuration_id,
            db.GameConfiguration.revision == body.revision,
        )
        .values(
            name=body.name,
            content=stored_content(body, settings),
            schema_version=GAMES[configuration.game_type][0],
            revision=db.GameConfiguration.revision + 1,
            updated_at=db.now(),
        )
    )
    if updated.rowcount == 0:  # type: ignore[attr-defined]
        raise ApiError(409, "revision_conflict", "這份配置已被更新，你看到的不是最新版")
    link_materials(session, configuration_id, settings.material_ids())
    session.refresh(configuration)
    result = to_json(configuration)
    session.commit()
    return result


@router.delete("/configurations/{configuration_id}", status_code=204)
def delete_configuration(configuration_id: int, teacher: Teacher, session: WriteDb) -> None:
    configuration = own_configuration(session, teacher, configuration_id)
    in_use = session.scalar(
        select(db.GameFlowConfiguration.game_flow_id).where(
            db.GameFlowConfiguration.configuration_id == configuration.id
        )
    )
    if in_use is not None:
        raise ApiError(409, "configuration_in_use", "這份配置正被遊戲流程使用，不能刪除")
    link_materials(session, configuration.id, [])
    session.delete(configuration)
    session.commit()


def copy_to(
    session: Session, source: db.GameConfiguration, student_id: int, name: str
) -> db.GameConfiguration:
    """An independent copy of the configuration for the student."""
    now = db.now()
    copy = db.GameConfiguration(
        student_id=student_id,
        game_type=source.game_type,
        name=name,
        schema_version=source.schema_version,
        revision=1,
        content=source.content,
        created_at=now,
        updated_at=now,
    )
    session.add(copy)
    session.flush()
    material_ids = session.scalars(
        select(db.ConfigurationMaterial.material_id).where(
            db.ConfigurationMaterial.configuration_id == source.id
        )
    )
    link_materials(session, copy.id, list(material_ids))
    return copy


def copy_results(
    session: Session, teacher: db.Teacher, target_ids: list[int], copy: Callable[[int], object]
) -> dict[str, Any]:
    """Run `copy` for each target student of this teacher.

    Each target is all or nothing and does not affect the others.
    """
    results: list[dict[str, Any]] = []
    for target_id in target_ids:
        try:
            with session.begin_nested():
                own_student(session, teacher, target_id)
                copy(target_id)
            results.append({"student_id": target_id, "ok": True})
        except ApiError as error:
            failure = {"code": error.code, "message": error.message}
            results.append({"student_id": target_id, "ok": False, "error": failure})
    return {"results": results}


@router.post("/configurations/{configuration_id}/copy")
def copy_configuration(
    configuration_id: int,
    body: CopyTargets,
    teacher: Teacher,
    session: WriteDb,
    key: IdempotencyKey,
) -> JSONResponse:
    def create() -> dict[str, Any]:
        source = own_configuration(session, teacher, configuration_id)
        room = LIMITS["name_max_length"] - len(COPY_SUFFIX)
        name = source.name[:room] + COPY_SUFFIX
        return copy_results(
            session,
            teacher,
            body.target_student_ids,
            lambda target_id: copy_to(session, source, target_id, name),
        )

    endpoint = f"POST /api/configurations/{configuration_id}/copy"
    return run_once(session, teacher.id, key, endpoint, body.model_dump(), 200, create)
