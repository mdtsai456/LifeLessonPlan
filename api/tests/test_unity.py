import json
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from urllib.request import url2pathname

import pytest
import yaml
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import Engine
from sqlalchemy.orm import Session

from app import db, unity
from tests.conftest import UNITY_KEY as KEY
from tests.conftest import Clock
from tests.test_configurations import copy, create, images
from tests.test_contracts import DOCS, validator
from tests.test_game_flows import put, tree
from tests.test_materials import png, upload
from tests.test_students import add as add_student
from tests.test_tags import add_tag

HEADERS = {"X-Unity-Key": KEY, "X-Probe": "02750963"}
CODE = "Teacher001Student001"
ERROR_CODES = yaml.safe_load((DOCS / "openapi.yaml").read_text(encoding="utf-8"))["components"][
    "schemas"
]["ErrorCode"]["enum"]


pytestmark = pytest.mark.usefixtures("unity_key")


@pytest.fixture
def student(teacher: TestClient) -> int:
    student_id: int = add_student(teacher, "王小明").json()["id"]
    return student_id


@pytest.fixture
def configurations(teacher: TestClient, student: int) -> list[int]:
    ids = images(teacher)
    return [create(teacher, student, ids, name=f"配置{n}").json()["id"] for n in range(2)]


def flow(client: TestClient, code: str = CODE, headers: dict[str, str] = HEADERS) -> Response:
    response: Response = client.get(f"/api/unity/students/{code}/game-flow", headers=headers)
    return response


def configuration(client: TestClient, configuration_id: Any, code: str = CODE) -> Response:
    response: Response = client.get(
        f"/api/unity/students/{code}/game-configurations/{configuration_id}", headers=HEADERS
    )
    return response


def is_error(response: Response, status: int, code: str) -> bool:
    """Unity errors are exactly {code, message}, with a documented code."""
    body = response.json()
    assert set(body) == {"code", "message"}, body
    assert body["code"] in ERROR_CODES
    return (response.status_code, body["code"]) == (status, code)


def test_game_flow_matches_the_contract(
    client: TestClient, teacher: TestClient, student: int, configurations: list[int]
) -> None:
    first, second = configurations
    put(teacher, student, tree(first, second))
    teacher.post("/api/auth/logout")  # Unity has no login session

    response = flow(client)

    assert response.status_code == 200, response.text
    body = response.json()
    assert body.pop("configurations") == [
        {"configuration_id": first, "game_type": "memory_match", "revision": 1},
        {"configuration_id": second, "game_type": "memory_match", "revision": 1},
    ]
    validator("game-flow").validate(body)
    assert body["revision"] == 1
    assert all("position" not in node for node in body["nodes"])
    assert "王小明" not in response.text


def test_a_configuration_used_twice_is_listed_once(
    teacher: TestClient, student: int, configurations: list[int]
) -> None:
    put(teacher, student, tree(configurations[0], configurations[0]))

    assert [item["configuration_id"] for item in flow(teacher).json()["configurations"]] == [
        configurations[0]
    ]


def test_game_configuration_matches_the_contract(
    teacher: TestClient, student: int, configurations: list[int]
) -> None:
    response = configuration(teacher, configurations[0])

    assert response.status_code == 200, response.text
    body = response.json()
    assert set(body) == {
        "configuration_id",
        "game_type",
        "schema_version",
        "revision",
        "opening_dialogue",
        "ending_dialogue",
        "settings",
        "materials",
    }
    assert (body["configuration_id"], body["game_type"]) == (configurations[0], "memory_match")
    assert (body["schema_version"], body["revision"]) == (3, 1)
    assert body["opening_dialogue"] == [
        {"speaker": "teacher", "text": "你好"},
        {"speaker": "teacher", "text": "我們來玩翻牌"},
    ]
    validator("memory-match").validate(body["settings"])
    used = body["settings"]["pair_material_ids"] + body["settings"]["distractor_material_ids"]
    assert sorted(material["material_id"] for material in body["materials"]) == sorted(used)
    for material in body["materials"]:
        assert set(material) == {
            "material_id",
            "type",
            "name",
            "url",
            "size_bytes",
            "tag_id",
            "tag_name",
        }
        assert isinstance(material["tag_name"], str)
        assert material["type"] == "image"
    assert "王小明" not in response.text


@pytest.mark.parametrize(
    ("version", "pairs", "distractors"),
    [(1, (0, 1, 4), (2, 5, 6)), (2, (0, 1, 2, 3), (4, 5, 6, 7))],
    ids=["three and three", "four and four"],
)
def test_an_earlier_memory_match_is_served_and_copied_as_it_is(
    teacher: TestClient,
    student: int,
    engine: Engine,
    version: int,
    pairs: tuple[int, ...],
    distractors: tuple[int, ...],
) -> None:
    ids = images(teacher)
    created = create(teacher, student, ids).json()
    earlier = {
        "memory_seconds": 5.0,
        "pair_material_ids": [ids[at] for at in pairs],
        "distractor_material_ids": [ids[at] for at in distractors],
    }
    with Session(engine) as session:
        row = session.get_one(db.GameConfiguration, created["id"])
        row.content = json.dumps({**json.loads(row.content), "settings": earlier})
        row.schema_version = version
        session.commit()

    served = configuration(teacher, created["id"]).json()
    assert copy(teacher, created["id"], [student]).status_code == 200
    listing = teacher.get(f"/api/students/{student}/configurations").json()["items"]
    duplicate = teacher.get(f"/api/configurations/{listing[1]['id']}").json()

    assert (served["schema_version"], served["settings"]) == (version, earlier)
    assert (duplicate["schema_version"], duplicate["settings"]) == (version, earlier)


def test_a_line_saved_when_a_student_could_speak_is_served_and_copied_as_it_is(
    teacher: TestClient, student: int, engine: Engine
) -> None:
    created = create(teacher, student, images(teacher)).json()
    earlier = [{"speaker": "student", "text": "老師好"}]
    with Session(engine) as session:
        row = session.get_one(db.GameConfiguration, created["id"])
        row.content = json.dumps({**json.loads(row.content), "opening_dialogue": earlier})
        session.commit()

    served = configuration(teacher, created["id"]).json()
    assert copy(teacher, created["id"], [student]).status_code == 200
    listing = teacher.get(f"/api/students/{student}/configurations").json()["items"]
    duplicate = teacher.get(f"/api/configurations/{listing[1]['id']}").json()

    assert served["opening_dialogue"] == earlier
    assert duplicate["opening_dialogue"] == earlier


def test_lines_saved_before_they_had_a_speaker_are_served_as_the_teachers(
    teacher: TestClient, student: int, engine: Engine
) -> None:
    created = create(teacher, student, images(teacher)).json()
    with Session(engine) as session:
        row = session.get_one(db.GameConfiguration, created["id"])
        row.content = json.dumps(
            {**json.loads(row.content), "opening_dialogue": ["你好"], "ending_dialogue": []}
        )
        session.commit()

    served = configuration(teacher, created["id"]).json()
    assert copy(teacher, created["id"], [student]).status_code == 200
    listing = teacher.get(f"/api/students/{student}/configurations").json()["items"]
    duplicate = teacher.get(f"/api/configurations/{listing[1]['id']}").json()

    assert served["opening_dialogue"] == [{"speaker": "teacher", "text": "你好"}]
    assert served["ending_dialogue"] == []
    assert duplicate["opening_dialogue"] == served["opening_dialogue"]


def test_material_urls_download_the_stored_file(teacher: TestClient, student: int) -> None:
    data = png((50, 50))
    ids = [upload(teacher, data, name="蘋果").json()["id"], *images(teacher)[1:]]
    created = create(teacher, student, ids).json()

    material = configuration(teacher, created["id"]).json()["materials"][0]

    assert (material["material_id"], material["name"]) == (ids[0], "蘋果")
    stored = Path(url2pathname(urlparse(material["url"]).path)).read_bytes()
    assert stored == teacher.get(f"/api/materials/{ids[0]}/file").content
    assert material["size_bytes"] == len(stored)


def test_wrong_or_missing_credentials_are_rejected_the_same_way(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    for headers in (
        {},
        {"X-Unity-Key": KEY},
        {"X-Probe": "02750963"},
        {**HEADERS, "X-Unity-Key": "wrong"},
        {**HEADERS, "X-Probe": "00000000"},
    ):
        assert is_error(flow(client, headers=headers), 401, "invalid_credentials")
    # Credentials are checked before the student code, so a wrong key learns nothing about codes.
    assert is_error(flow(client, "Nobody", {}), 401, "invalid_credentials")

    monkeypatch.delenv("UNITY_API_KEY")
    assert is_error(flow(client, headers={"X-Probe": "02750963"}), 401, "invalid_credentials")
    assert is_error(
        flow(client, headers={"X-Unity-Key": "", "X-Probe": "02750963"}), 401, "invalid_credentials"
    )


def test_credentials_in_the_query_string_do_not_count(client: TestClient) -> None:
    response = client.get(
        f"/api/unity/students/{CODE}/game-flow?X-Unity-Key={KEY}&X-Probe=02750963"
    )
    assert is_error(response, 401, "invalid_credentials")


def test_unknown_student_and_missing_flow(teacher: TestClient, student: int) -> None:
    assert is_error(flow(teacher, "Teacher001Student999"), 404, "student_not_found")
    assert is_error(configuration(teacher, 1, "Teacher001Student999"), 404, "student_not_found")
    assert is_error(flow(teacher), 404, "game_flow_not_found")


def test_configuration_must_exist_and_belong_to_the_student(
    teacher: TestClient, student: int, configurations: list[int]
) -> None:
    add_student(teacher, "小華")

    assert is_error(configuration(teacher, 9999), 404, "configuration_not_found")
    assert is_error(configuration(teacher, "abc"), 404, "configuration_not_found")
    # Too long for the database to hold as a number.
    assert is_error(configuration(teacher, "9" * 20), 404, "configuration_not_found")
    assert is_error(
        configuration(teacher, configurations[0], "Teacher001Student002"),
        404,
        "configuration_not_found",
    )


def test_each_student_code_is_limited_per_minute(
    client: TestClient, clock: Clock, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(unity.UNITY, "rate_per_student_per_minute", 3)
    for _ in range(3):
        assert flow(client).status_code == 404

    limited = flow(client)
    assert is_error(limited, 429, "rate_limited")
    assert 1 <= int(limited.headers["Retry-After"]) <= 60
    assert flow(client, "Teacher001Student002").status_code == 404  # another code still works

    clock.advance(seconds=60)
    assert flow(client).status_code == 404


def test_each_ip_is_limited_per_minute_even_with_wrong_credentials(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setitem(unity.UNITY, "rate_per_ip_per_minute", 3)
    for n in range(3):
        assert flow(client, f"Code{n}", {}).status_code == 401

    assert is_error(flow(client, "Code9", {}), 429, "rate_limited")


def test_the_ip_is_the_one_railway_saw_and_not_one_the_caller_wrote(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Railway's edge sets X-Real-IP; X-Forwarded-For may start with whatever the caller sent."""
    monkeypatch.setitem(unity.UNITY, "rate_per_ip_per_minute", 3)
    for n in range(3):
        sent = {"X-Real-IP": "203.0.113.7", "X-Forwarded-For": f"198.51.100.{n}"}
        assert flow(client, f"Code{n}", sent).status_code == 401

    sent = {"X-Real-IP": "203.0.113.7", "X-Forwarded-For": "198.51.100.9"}
    assert is_error(flow(client, "Code9", sent), 429, "rate_limited")
    assert flow(client, "Code9", {"X-Real-IP": "203.0.113.8"}).status_code == 401


def test_a_renamed_tag_keeps_its_id_and_shows_its_new_name(
    teacher: TestClient, student: int
) -> None:
    tag = add_tag(teacher, "文具").json()["id"]
    ids = images(teacher, 4) + images(teacher, 5, tag_id=tag)
    created = create(teacher, student, ids).json()["id"]
    assert teacher.patch(f"/api/tags/{tag}", json={"name": "玩具"}).status_code == 200

    materials = configuration(teacher, created).json()["materials"]

    assert sorted(material["material_id"] for material in materials) == sorted(ids)
    assert {(material["tag_id"], material["tag_name"]) for material in materials} == {
        (1, "蔬菜類"),
        (tag, "玩具"),
    }


def test_the_limits_come_from_the_settings_file() -> None:
    assert unity.UNITY["rate_per_student_per_minute"] == 120
    assert unity.UNITY["rate_per_ip_per_minute"] == 3000
    assert unity.UNITY["presigned_url_seconds"] == 3600


def test_reading_writes_nothing(
    teacher: TestClient, student: int, configurations: list[int]
) -> None:
    put(teacher, student, tree(*configurations))
    before = teacher.get(f"/api/students/{student}/game-flow").json()

    flow(teacher)
    configuration(teacher, configurations[0])

    assert teacher.get(f"/api/students/{student}/game-flow").json() == before
    assert "set-cookie" not in flow(teacher).headers
