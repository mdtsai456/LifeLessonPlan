import json
from collections import Counter
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field, StringConstraints
from sqlalchemy import delete, select, update
from sqlalchemy.orm import Session

from app import db
from app.auth import current_teacher
from app.config import CONFIG
from app.configurations import CopyTargets, copy_results, copy_to, needs_dialogue
from app.errors import ApiError
from app.idempotency import IdempotencyKey, run_once
from app.students import own_student

LIMITS = CONFIG["limits"]

router = APIRouter(prefix="/api", tags=["game-flow"])

Teacher = Annotated[db.Teacher, Depends(current_teacher)]
ReadDb = Annotated[Session, Depends(db.read_db)]
WriteDb = Annotated[Session, Depends(db.write_db)]
NodeId = Annotated[str, StringConstraints(min_length=1, max_length=LIMITS["node_id_max_length"])]
Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=LIMITS["name_max_length"]),
]
Prompt = Annotated[
    str, StringConstraints(strip_whitespace=True, max_length=LIMITS["dialogue_line_max_length"])
]


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid")


# Finite: JSON as Python reads it has NaN and Infinity, which a response cannot carry back.
Coordinate = Annotated[float, Field(allow_inf_nan=False)]


class Position(Strict):
    x: Coordinate
    y: Coordinate


class StartNode(Strict):
    id: NodeId
    type: Literal["start"]
    position: Position


class GameNode(Strict):
    id: NodeId
    type: Literal["game"]
    configuration_id: Annotated[int, Field(ge=1)]
    position: Position


class Option(Strict):
    id: NodeId
    label: Label


class ChoiceNode(Strict):
    id: NodeId
    type: Literal["choice"]
    prompt: Prompt = ""
    # Each option leads to a node of its own, so there are never more options than nodes.
    options: Annotated[list[Option], Field(min_length=2, max_length=LIMITS["game_flow_max_nodes"])]
    position: Position


class EndNode(Strict):
    id: NodeId
    type: Literal["end"]
    position: Position


Node = Annotated[StartNode | GameNode | ChoiceNode | EndNode, Field(discriminator="type")]


class Edge(Strict):
    source: NodeId
    target: NodeId
    option_id: NodeId | None = None


class SavedFlow(Strict):
    revision: Annotated[int, Field(ge=1)] | None
    nodes: list[Node]
    # A tree has fewer edges than nodes.
    edges: Annotated[list[Edge], Field(max_length=LIMITS["game_flow_max_nodes"])]


class FlowCopyTargets(CopyTargets):
    replace_existing: bool = False


def problems(
    flow: SavedFlow, own_configuration_ids: set[int], without_dialogue: set[int]
) -> list[dict[str, str]]:
    """Every structural rule the flow breaks. A flow with none is a tree whose paths all end."""
    found: list[dict[str, str]] = []

    def report(code: str, message: str, node_id: str | None = None) -> None:
        found.append({"code": code, "message": message} | ({"node_id": node_id} if node_id else {}))

    for node_id, count in Counter(node.id for node in flow.nodes).items():
        if count > 1:
            report("duplicate_node_id", "節點的 id 重複", node_id)
    if len(flow.nodes) > LIMITS["game_flow_max_nodes"]:
        report("too_many_nodes", f"節點不能超過 {LIMITS['game_flow_max_nodes']} 個")
        # The checks below compare every node with every edge; a flow this large is not walked.
        return found
    starts = [node for node in flow.nodes if isinstance(node, StartNode)]
    if len(starts) != 1:
        report("start_count", "必須恰好有一個開始節點")
    if not any(isinstance(node, GameNode) for node in flow.nodes):
        report("no_game_node", "至少要有一個遊戲節點")

    nodes = {node.id: node for node in flow.nodes}
    edges = []
    for edge in flow.edges:
        if edge.source in nodes and edge.target in nodes:
            edges.append(edge)
        else:
            missing = edge.target if edge.source in nodes else edge.source
            report("unknown_node", f"連線指向不存在的節點 {missing}")

    for node in flow.nodes:
        outgoing = [edge for edge in edges if edge.source == node.id]
        if isinstance(node, ChoiceNode):
            if len(set(option.id for option in node.options)) != len(node.options):
                report("duplicate_node_id", "選項的 id 重複", node.id)
            per_option = Counter(edge.option_id for edge in outgoing)
            wanted = {option.id: 1 for option in node.options}
            if per_option != wanted:
                report("wrong_out_degree", "每個選項都要接到恰好一個後續節點", node.id)
        elif isinstance(node, EndNode):
            if outgoing:
                report("wrong_out_degree", "結束節點不能有後續節點", node.id)
        elif len(outgoing) != 1:
            report("wrong_out_degree", "這個節點要接到恰好一個後續節點", node.id)

        incoming = sum(edge.target == node.id for edge in edges)
        if incoming != (0 if isinstance(node, StartNode) else 1):
            message = (
                "開始節點不能有連入的連線"
                if isinstance(node, StartNode)
                else "這個節點要有恰好一條連入的連線"
            )
            report("merge", message, node.id)

        if isinstance(node, GameNode) and node.configuration_id not in own_configuration_ids:
            report("configuration_not_owned", "這份配置不存在，或不屬於這位學生", node.id)
        if isinstance(node, GameNode) and node.configuration_id in without_dialogue:
            report(
                "configuration_needs_dialogue",
                "這份配置還缺開場或結束對話，補齊後才能用在流程",
                node.id,
            )

    if len(starts) == 1:
        reached = {starts[0].id}
        frontier = [starts[0].id]
        while frontier:
            current = frontier.pop()
            for edge in edges:
                if edge.source == current and edge.target not in reached:
                    reached.add(edge.target)
                    frontier.append(edge.target)
        for node_id in nodes:
            if node_id not in reached:
                report("unreachable", "從開始節點走不到這個節點", node_id)
    return found


def to_json(flow: db.GameFlow) -> dict[str, Any]:
    return {"revision": flow.revision, **json.loads(flow.content)}


def flow_of(session: Session, student_id: int) -> db.GameFlow | None:
    return session.scalar(select(db.GameFlow).where(db.GameFlow.student_id == student_id))


def existing_flow(session: Session, student_id: int) -> db.GameFlow:
    flow = flow_of(session, student_id)
    if flow is None:
        raise ApiError(404, "game_flow_not_found", "這位學生還沒有遊戲流程")
    return flow


@router.get("/students/{student_id}/game-flow")
def get_game_flow(student_id: int, teacher: Teacher, session: ReadDb) -> dict[str, Any]:
    own_student(session, teacher, student_id)
    return to_json(existing_flow(session, student_id))


@router.put("/students/{student_id}/game-flow")
def save_game_flow(
    student_id: int, body: SavedFlow, teacher: Teacher, session: WriteDb
) -> dict[str, Any]:
    own_student(session, teacher, student_id)
    own = session.execute(
        select(db.GameConfiguration.id, db.GameConfiguration.content).where(
            db.GameConfiguration.student_id == student_id
        )
    ).all()
    without_dialogue = {each.id for each in own if needs_dialogue(each.content)}
    found = problems(body, {each.id for each in own}, without_dialogue)
    if found:
        raise ApiError(422, "invalid_game_flow", "遊戲流程不合規則", found)

    content = json.dumps(
        body.model_dump(include={"nodes", "edges"}, exclude_none=True), ensure_ascii=False
    )
    conflict = ApiError(409, "revision_conflict", "這份流程已被更新，你看到的不是最新版")
    flow = flow_of(session, student_id)
    now = db.now()
    if body.revision is None:
        if flow is not None:
            raise conflict
        flow = db.GameFlow(
            student_id=student_id, revision=1, content=content, created_at=now, updated_at=now
        )
        session.add(flow)
        session.flush()
    else:
        updated = session.execute(
            update(db.GameFlow)
            .where(db.GameFlow.student_id == student_id, db.GameFlow.revision == body.revision)
            .values(content=content, revision=db.GameFlow.revision + 1, updated_at=now)
        )
        if flow is None or updated.rowcount == 0:  # type: ignore[attr-defined]
            raise conflict
        session.refresh(flow)

    used = {node.configuration_id for node in body.nodes if isinstance(node, GameNode)}
    link_configurations(session, flow.id, used)
    result = to_json(flow)
    session.commit()
    return result


@router.delete("/students/{student_id}/game-flow", status_code=204)
def delete_game_flow(student_id: int, teacher: Teacher, session: WriteDb) -> None:
    own_student(session, teacher, student_id)
    delete_flow_of(session, existing_flow(session, student_id))
    session.commit()


def link_configurations(session: Session, flow_id: int, configuration_ids: set[int]) -> None:
    session.execute(
        delete(db.GameFlowConfiguration).where(db.GameFlowConfiguration.game_flow_id == flow_id)
    )
    session.add_all(
        db.GameFlowConfiguration(game_flow_id=flow_id, configuration_id=configuration_id)
        for configuration_id in configuration_ids
    )


@router.post("/students/{student_id}/game-flow/copy")
def copy_game_flow(
    student_id: int,
    body: FlowCopyTargets,
    teacher: Teacher,
    session: WriteDb,
    key: IdempotencyKey,
) -> JSONResponse:
    def create() -> dict[str, Any]:
        own_student(session, teacher, student_id)
        source = existing_flow(session, student_id)

        def copy(target_id: int) -> None:
            if target_id == student_id:
                raise ApiError(422, "same_student", "不能把流程複製給同一位學生")
            flow = flow_of(session, target_id)
            if flow is not None and not body.replace_existing:
                raise ApiError(409, "game_flow_exists", "這位學生已有遊戲流程")

            # The target gets its own copy of every configuration the flow uses.
            content = json.loads(source.content)
            copies: dict[int, int] = {}
            for node in content["nodes"]:
                if node["type"] == "game":
                    original = node["configuration_id"]
                    if original not in copies:
                        configuration = session.get_one(db.GameConfiguration, original)
                        copies[original] = copy_to(
                            session, configuration, target_id, configuration.name
                        ).id
                    node["configuration_id"] = copies[original]

            now = db.now()
            stored = json.dumps(content, ensure_ascii=False)
            if flow is None:
                flow = db.GameFlow(
                    student_id=target_id, revision=1, content=stored, created_at=now, updated_at=now
                )
                session.add(flow)
                session.flush()
            else:
                # The configurations the replaced flow used stay with the student.
                flow.content = stored
                flow.revision += 1
                flow.updated_at = now
            link_configurations(session, flow.id, set(copies.values()))

        return copy_results(session, teacher, body.target_student_ids, copy)

    endpoint = f"POST /api/students/{student_id}/game-flow/copy"
    return run_once(session, teacher.id, key, endpoint, body.model_dump(), 200, create)


def delete_flow_of(session: Session, flow: db.GameFlow) -> None:
    session.execute(
        delete(db.GameFlowConfiguration).where(db.GameFlowConfiguration.game_flow_id == flow.id)
    )
    session.delete(flow)
