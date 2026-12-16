import copy
import json
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import Engine

from tests.test_configurations import create, empty_opening, images
from tests.test_contracts import validator
from tests.test_students import add as add_student

Flow = dict[str, Any]


def node(node_id: str, node_type: str, **extra: Any) -> dict[str, Any]:
    return {"id": node_id, "type": node_type, "position": {"x": 0, "y": 0}, **extra}


def choice(node_id: str = "c1") -> dict[str, Any]:
    options = [{"id": "a", "label": "再玩一次"}, {"id": "b", "label": "結束"}]
    return node(node_id, "choice", prompt="接下來呢？", options=options)


def tree(first: int, second: int) -> Flow:
    """start → g1 → c1 → (a) g2 → end2, (b) end1"""
    return {
        "revision": None,
        "nodes": [
            node("start", "start"),
            node("g1", "game", configuration_id=first),
            choice(),
            node("g2", "game", configuration_id=second),
            node("end1", "end"),
            node("end2", "end"),
        ],
        "edges": [
            {"source": "start", "target": "g1"},
            {"source": "g1", "target": "c1"},
            {"source": "c1", "option_id": "a", "target": "g2"},
            {"source": "c1", "option_id": "b", "target": "end1"},
            {"source": "g2", "target": "end2"},
        ],
    }


def put(client: TestClient, student_id: int, flow: Flow) -> Response:
    response: Response = client.put(f"/api/students/{student_id}/game-flow", json=flow)
    return response


def codes(response: Response) -> set[tuple[str, str | None]]:
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "invalid_game_flow"
    return {(detail["code"], detail.get("node_id")) for detail in response.json()["details"]}


@pytest.fixture
def configurations(teacher: TestClient, student: int) -> list[int]:
    ids = images(teacher)
    return [create(teacher, student, ids, name=f"配置{n}").json()["id"] for n in range(2)]


@pytest.fixture
def flow(configurations: list[int]) -> Flow:
    return tree(*configurations)


def test_requires_login(client: TestClient) -> None:
    assert client.get("/api/students/1/game-flow").status_code == 401


def test_a_student_starts_without_a_flow(teacher: TestClient, student: int) -> None:
    response = teacher.get(f"/api/students/{student}/game-flow")
    assert (response.status_code, response.json()["code"]) == (404, "game_flow_not_found")
    assert teacher.delete(f"/api/students/{student}/game-flow").status_code == 404


def test_save_read_and_delete(teacher: TestClient, student: int, flow: Flow) -> None:
    saved = put(teacher, student, flow)

    assert saved.status_code == 200, saved.text
    assert saved.json() == {**flow, "revision": 1}
    validator("game-flow").validate(saved.json())
    assert teacher.get(f"/api/students/{student}/game-flow").json() == saved.json()

    assert teacher.delete(f"/api/students/{student}/game-flow").status_code == 204
    assert teacher.get(f"/api/students/{student}/game-flow").status_code == 404


def test_the_same_configuration_may_appear_twice(
    teacher: TestClient, student: int, configurations: list[int]
) -> None:
    assert put(teacher, student, tree(configurations[0], configurations[0])).status_code == 200


def test_each_save_needs_the_current_revision(
    teacher: TestClient, student: int, flow: Flow
) -> None:
    put(teacher, student, flow)

    again = put(teacher, student, flow)  # still says "no flow yet"
    assert (again.status_code, again.json()["code"]) == (409, "revision_conflict")

    second = put(teacher, student, {**flow, "revision": 1})
    assert second.json()["revision"] == 2

    stale = put(teacher, student, {**flow, "revision": 1})
    assert (stale.status_code, stale.json()["code"]) == (409, "revision_conflict")
    assert teacher.get(f"/api/students/{student}/game-flow").json()["revision"] == 2


def test_a_revision_for_a_flow_that_is_gone_conflicts(
    teacher: TestClient, student: int, flow: Flow
) -> None:
    assert put(teacher, student, {**flow, "revision": 1}).status_code == 409


def test_other_teachers_cannot_reach_the_flow(
    teacher: TestClient, other: TestClient, student: int, flow: Flow
) -> None:
    put(teacher, student, flow)

    assert other.get(f"/api/students/{student}/game-flow").status_code == 404
    assert put(other, student, flow).status_code == 404
    assert other.delete(f"/api/students/{student}/game-flow").status_code == 404


def test_shape_errors_are_validation_errors(teacher: TestClient, student: int, flow: Flow) -> None:
    one_option = copy.deepcopy(flow)
    one_option["nodes"][2]["options"].pop()
    long_label = copy.deepcopy(flow)
    long_label["nodes"][2]["options"][0]["label"] = "字" * 51
    long_prompt = copy.deepcopy(flow)
    long_prompt["nodes"][2]["prompt"] = "字" * 201
    no_position = copy.deepcopy(flow)
    del no_position["nodes"][0]["position"]

    for broken in (one_option, long_label, long_prompt, no_position):
        response = put(teacher, student, broken)
        assert (response.status_code, response.json()["code"]) == (422, "validation_error")


def test_prompt_is_optional(teacher: TestClient, student: int, flow: Flow) -> None:
    del flow["nodes"][2]["prompt"]
    assert put(teacher, student, flow).json()["nodes"][2]["prompt"] == ""


# Each structural rule has one rejected case here; test_save_read_and_delete is the passing one.


def test_duplicate_node_id(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["nodes"].append(node("end1", "end"))
    assert ("duplicate_node_id", "end1") in codes(put(teacher, student, flow))


def test_duplicate_option_id(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["nodes"][2]["options"][1]["id"] = "a"
    assert ("duplicate_node_id", "c1") in codes(put(teacher, student, flow))


def test_too_many_nodes(teacher: TestClient, student: int, configurations: list[int]) -> None:
    games = [node(f"g{n}", "game", configuration_id=configurations[0]) for n in range(49)]
    chain = [node("start", "start"), *games, node("end", "end")]
    edges = [{"source": a["id"], "target": b["id"]} for a, b in zip(chain, chain[1:], strict=False)]

    response = put(teacher, student, {"revision": None, "nodes": chain, "edges": edges})
    assert codes(response) == {("too_many_nodes", None)}

    chain.pop(1)
    edges = [{"source": a["id"], "target": b["id"]} for a, b in zip(chain, chain[1:], strict=False)]
    assert (
        put(teacher, student, {"revision": None, "nodes": chain, "edges": edges}).status_code == 200
    )


def test_a_flow_too_large_to_be_a_tree_is_refused_without_being_walked(
    teacher: TestClient, student: int, flow: Flow
) -> None:
    ends = [node(f"end{n}", "end") for n in range(51)]
    crowded = put(teacher, student, {"revision": None, "nodes": ends, "edges": []})
    assert codes(crowded) == {("too_many_nodes", None)}

    many_edges = copy.deepcopy(flow)
    many_edges["edges"] = [{"source": "start", "target": "g1"}] * 51
    many_options = copy.deepcopy(flow)
    many_options["nodes"][2]["options"] = [{"id": f"o{n}", "label": "選項"} for n in range(51)]
    for too_large, field in ((many_edges, "edges"), (many_options, "nodes.2.choice.options")):
        response = put(teacher, student, too_large)
        assert response.status_code == 422
        assert field in [detail["field"] for detail in response.json()["details"]]


def test_start_count(teacher: TestClient, student: int, flow: Flow) -> None:
    two = copy.deepcopy(flow)
    two["nodes"].append(node("start2", "start"))
    assert ("start_count", None) in codes(put(teacher, student, two))

    flow["nodes"] = flow["nodes"][1:]
    flow["edges"] = flow["edges"][1:]
    assert ("start_count", None) in codes(put(teacher, student, flow))


def test_no_game_node(teacher: TestClient, student: int) -> None:
    flow = {
        "revision": None,
        "nodes": [node("start", "start"), node("end", "end")],
        "edges": [{"source": "start", "target": "end"}],
    }
    assert codes(put(teacher, student, flow)) == {("no_game_node", None)}


def test_unknown_node(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["edges"].append({"source": "ghost", "target": "end1"})
    flow["edges"].append({"source": "end1", "target": "nowhere"})
    assert codes(put(teacher, student, flow)) == {("unknown_node", None)}


def test_wrong_out_degree(teacher: TestClient, student: int, flow: Flow) -> None:
    dangling = copy.deepcopy(flow)
    dangling["edges"].pop()  # g2 leads nowhere, end2 is left alone
    assert ("wrong_out_degree", "g2") in codes(put(teacher, student, dangling))

    after_end = copy.deepcopy(flow)
    after_end["nodes"].append(node("end3", "end"))
    after_end["edges"].append({"source": "end1", "target": "end3"})
    assert codes(put(teacher, student, after_end)) == {("wrong_out_degree", "end1")}

    option = copy.deepcopy(flow)
    del option["edges"][3]["option_id"]
    assert codes(put(teacher, student, option)) == {("wrong_out_degree", "c1")}


def test_merge(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["nodes"].pop()  # end2
    flow["edges"][-1]["target"] = "end1"  # both branches end in end1
    assert codes(put(teacher, student, flow)) == {("merge", "end1")}


def test_edge_into_start(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["edges"][-1]["target"] = "start"
    assert ("merge", "start") in codes(put(teacher, student, flow))


def test_unreachable_cycle(teacher: TestClient, student: int, flow: Flow) -> None:
    game = flow["nodes"][1]["configuration_id"]
    flow["nodes"] += [
        node("x", "game", configuration_id=game),
        node("y", "game", configuration_id=game),
    ]
    flow["edges"] += [{"source": "x", "target": "y"}, {"source": "y", "target": "x"}]
    assert codes(put(teacher, student, flow)) == {("unreachable", "x"), ("unreachable", "y")}


def test_isolated_node(teacher: TestClient, student: int, flow: Flow) -> None:
    flow["nodes"].append(node("alone", "end"))
    assert codes(put(teacher, student, flow)) == {("merge", "alone"), ("unreachable", "alone")}


def test_configuration_not_owned(
    teacher: TestClient, student: int, flow: Flow, configurations: list[int]
) -> None:
    sibling = add_student(teacher, "小華").json()["id"]
    put(teacher, sibling, tree(*configurations))
    assert codes(put(teacher, sibling, tree(*configurations))) == {
        ("configuration_not_owned", "g1"),
        ("configuration_not_owned", "g2"),
    }
    flow["nodes"][1]["configuration_id"] = 9999
    assert codes(put(teacher, student, flow)) == {("configuration_not_owned", "g1")}


def test_a_configuration_without_dialogue_cannot_be_used_until_it_has_some(
    teacher: TestClient, student: int, flow: Flow, configurations: list[int], engine: Engine
) -> None:
    assert put(teacher, student, flow).status_code == 200
    empty_opening(engine, configurations[1])

    assert codes(put(teacher, student, {**flow, "revision": 1})) == {
        ("configuration_needs_dialogue", "g2")
    }

    old = teacher.get(f"/api/configurations/{configurations[1]}").json()
    content = {name: old[name] for name in ("name", "ending_dialogue", "settings", "revision")}
    saved = teacher.put(
        f"/api/configurations/{configurations[1]}",
        json={**content, "opening_dialogue": [{"speaker": "teacher", "text": "你好"}]},
    )
    assert saved.status_code == 200, saved.text
    assert put(teacher, student, {**flow, "revision": 1}).status_code == 200


def test_a_configuration_in_the_flow_cannot_be_deleted(
    teacher: TestClient, student: int, flow: Flow, configurations: list[int]
) -> None:
    first, second = configurations
    put(teacher, student, flow)

    listed = teacher.get(f"/api/students/{student}/configurations").json()["items"]
    assert [item["in_game_flow"] for item in listed] == [True, True]
    blocked = teacher.delete(f"/api/configurations/{second}")
    assert (blocked.status_code, blocked.json()["code"]) == (409, "configuration_in_use")

    # After the flow stops using it, it can go.
    put(teacher, student, {**tree(first, first), "revision": 1})
    listed = teacher.get(f"/api/students/{student}/configurations").json()["items"]
    assert [item["in_game_flow"] for item in listed] == [True, False]
    assert teacher.delete(f"/api/configurations/{second}").status_code == 204

    # And after the flow itself is deleted, so can the other.
    assert teacher.delete(f"/api/configurations/{first}").status_code == 409
    teacher.delete(f"/api/students/{student}/game-flow")
    assert teacher.delete(f"/api/configurations/{first}").status_code == 204


def test_deleting_a_student_removes_the_flow_and_its_configurations(
    teacher: TestClient, student: int, flow: Flow
) -> None:
    put(teacher, student, flow)

    assert teacher.delete(f"/api/students/{student}").status_code == 204
    assert teacher.get(f"/api/students/{student}/game-flow").status_code == 404


# Copy the whole set


def copy_flow(
    client: TestClient, student_id: int, targets: list[int], key: str | None = None, **extra: Any
) -> Response:
    response: Response = client.post(
        f"/api/students/{student_id}/game-flow/copy",
        json={"target_student_ids": targets, **extra},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


def listed(client: TestClient, student_id: int) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = client.get(f"/api/students/{student_id}/configurations").json()[
        "items"
    ]
    return items


def game_ids(flow: Flow) -> list[int]:
    return [item["configuration_id"] for item in flow["nodes"] if item["type"] == "game"]


@pytest.fixture
def source(teacher: TestClient, student: int) -> Flow:
    """A saved flow whose two game nodes use the same configuration, plus one unused."""
    ids = images(teacher)
    used = create(teacher, student, ids, name="用到的").json()["id"]
    create(teacher, student, ids, name="沒用到的")
    saved: Flow = put(teacher, student, tree(used, used)).json()
    return saved


def test_the_whole_set_goes_to_every_target_with_its_own_configurations(
    teacher: TestClient, student: int, source: Flow
) -> None:
    targets = [add_student(teacher, name).json()["id"] for name in ("小華", "小美")]

    response = copy_flow(teacher, student, targets)

    assert response.status_code == 200
    assert response.json() == {
        "results": [{"student_id": target, "ok": True} for target in targets]
    }
    for target in targets:
        own = listed(teacher, target)
        assert [(item["name"], item["in_game_flow"]) for item in own] == [("用到的", True)]
        copied = teacher.get(f"/api/students/{target}/game-flow").json()
        assert copied["revision"] == 1
        assert game_ids(copied) == [own[0]["id"]] * 2
        assert copied["edges"] == source["edges"]
        # The copy is a flow of its own: it can be saved again as it is.
        assert put(teacher, target, copied).status_code == 200
    assert teacher.get(f"/api/students/{student}/game-flow").json() == source
    assert len(listed(teacher, student)) == 2


def test_an_existing_flow_is_kept_unless_replacing_is_confirmed(
    teacher: TestClient, student: int, source: Flow
) -> None:
    target = add_student(teacher, "小華").json()["id"]
    old = create(teacher, target, images(teacher), name="舊配置").json()["id"]
    before = put(teacher, target, tree(old, old)).json()
    fresh = add_student(teacher, "小美").json()["id"]

    response = copy_flow(teacher, student, [target, fresh])

    refused, done = response.json()["results"]
    assert refused["ok"] is False and refused["error"]["code"] == "game_flow_exists"
    assert done == {"student_id": fresh, "ok": True}
    assert teacher.get(f"/api/students/{target}/game-flow").json() == before
    assert [item["name"] for item in listed(teacher, target)] == ["舊配置"]

    response = copy_flow(teacher, student, [target], replace_existing=True)

    assert response.json() == {"results": [{"student_id": target, "ok": True}]}
    own = listed(teacher, target)
    assert [(item["name"], item["in_game_flow"]) for item in own] == [
        ("舊配置", False),
        ("用到的", True),
    ]
    replaced = teacher.get(f"/api/students/{target}/game-flow").json()
    assert replaced["revision"] == before["revision"] + 1
    assert game_ids(replaced) == [own[1]["id"]] * 2
    # The old configuration is free again, so it can now be deleted.
    assert teacher.delete(f"/api/configurations/{old}").status_code == 204


def test_resending_a_set_copy_with_the_same_key_copies_once(
    teacher: TestClient, student: int, source: Flow
) -> None:
    target = add_student(teacher, "小華").json()["id"]
    key = str(uuid4())

    first = copy_flow(teacher, student, [target], key, replace_existing=True)
    second = copy_flow(teacher, student, [target], key, replace_existing=True)

    assert second.json() == first.json()
    assert len(listed(teacher, target)) == 1
    assert teacher.get(f"/api/students/{target}/game-flow").json()["revision"] == 1


def test_a_set_copy_cannot_cross_teachers_or_target_its_own_student(
    teacher: TestClient, other: TestClient, student: int, source: Flow
) -> None:
    theirs = add_student(other).json()["id"]

    assert copy_flow(other, student, [theirs]).status_code == 404
    results = copy_flow(teacher, student, [theirs, student]).json()["results"]
    assert [item["error"]["code"] for item in results] == ["not_found", "same_student"]
    assert listed(other, theirs) == []
    assert other.get(f"/api/students/{theirs}/game-flow").status_code == 404
    assert len(listed(teacher, student)) == 2


def test_a_set_copy_needs_a_flow_and_valid_targets(teacher: TestClient, student: int) -> None:
    target = add_student(teacher, "小華").json()["id"]

    response = copy_flow(teacher, student, [target])
    assert response.status_code == 404
    assert response.json()["code"] == "game_flow_not_found"
    assert copy_flow(teacher, student, []).status_code == 422
    assert copy_flow(teacher, student, [target, target]).status_code == 422


@pytest.mark.parametrize("number", ["NaN", "Infinity", "1e999"])
def test_a_position_that_is_not_a_finite_number_is_refused(
    teacher: TestClient, student: int, flow: Flow, number: str
) -> None:
    # Python reads these from JSON but cannot write them back, so a saved one could never be read.
    flow["nodes"][0]["position"]["x"] = "@"
    body = json.dumps(flow).replace('"@"', number)
    response = teacher.put(
        f"/api/students/{student}/game-flow",
        content=body,
        headers={"Content-Type": "application/json"},
    )
    assert (response.status_code, response.json()["code"]) == (422, "validation_error")
    assert teacher.get(f"/api/students/{student}/game-flow").status_code == 404
