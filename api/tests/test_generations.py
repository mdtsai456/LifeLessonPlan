import io
import json
import struct
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from PIL import Image
from sqlalchemy import Engine

from app import generations, glb
from app.fal import GenerationFailed, Submitted, model_url
from app.storage import FolderStorage
from tests.conftest import API, Clock
from tests.test_materials import png, stored_files, upload


def glb_file(triangles: int = 100, texture: int = 64, padding: int = 0) -> bytes:
    """A GLB that declares this many triangles and holds one square texture."""
    picture = io.BytesIO()
    Image.new("RGB", (texture, texture // 2)).save(picture, "PNG")
    binary = picture.getvalue() + b"\0" * padding
    document = {
        "accessors": [{"count": triangles * 3}],
        "meshes": [{"primitives": [{"indices": 0}, {"indices": 0, "mode": 1}]}],
        "bufferViews": [{"byteOffset": 0, "byteLength": len(picture.getvalue())}],
        "images": [{"bufferView": 0}],
    }
    text = json.dumps(document).encode()
    chunks = struct.pack("<I4s", len(text), b"JSON") + text
    chunks += struct.pack("<I4s", len(binary), b"BIN\0") + binary
    return struct.pack("<4sII", b"glTF", 2, 12 + len(chunks)) + chunks


class FakeGenerator:
    """Stands in for fal.ai. Each submitted request finishes when the test says so."""

    def __init__(self) -> None:
        self.available = ["cheapest", "cheaper"]
        self.submitted: list[tuple[str, dict[str, Any]]] = []
        self.files: dict[str, bytes] = {}
        self.refuse = False

    def models(self) -> list[str]:
        return self.available

    def submit(self, model: str, arguments: dict[str, Any]) -> Submitted:
        if self.refuse:
            raise GenerationFailed("provider answered 500")
        self.submitted.append((model, arguments))
        number = len(self.submitted)
        return Submitted(f"status/{number}", f"result/{number}")

    def finish(self, data: bytes) -> None:
        """The latest request now has this file as its result."""
        self.files[f"result/{len(self.submitted)}"] = data

    def finished(self, status_url: str) -> bool:
        return status_url.replace("status", "result") in self.files

    def result(self, response_url: str) -> dict[str, Any]:
        return {"model_mesh": {"url": f"{response_url}.glb"}, "timings": {}}

    def download(self, url: str, max_bytes: int) -> bytes:
        return self.files[url.removesuffix(".glb")]


@pytest.fixture
def generator() -> FakeGenerator:
    return FakeGenerator()


@pytest.fixture
def teacher(
    engine: Engine,
    clock: Clock,
    storage: FolderStorage,
    teacher_hash: str,
    generator: FakeGenerator,
) -> TestClient:
    from app.main import create_app
    from tests.conftest import add_teacher

    add_teacher(engine, "Teacher001", teacher_hash)
    client = TestClient(
        create_app(API / "no-dist", engine, storage, generator),
        base_url="https://testserver",
        headers={"X-CSRF-Protection": "1"},
    )
    client.post("/api/auth/login", json={"username": "Teacher001", "password": "correct-password"})
    return client


@pytest.fixture
def other(
    engine: Engine, teacher: TestClient, storage: FolderStorage, teacher_hash: str
) -> TestClient:
    from tests.conftest import add_teacher, make_client

    add_teacher(engine, "Teacher002", teacher_hash)
    client = make_client(engine, storage)
    client.post("/api/auth/login", json={"username": "Teacher002", "password": "correct-password"})
    return client


@pytest.fixture
def picture(teacher: TestClient) -> int:
    material_id: int = upload(teacher, png()).json()["id"]
    return material_id


def start(client: TestClient, source: int, key: str | None = None, tag_id: int = 1) -> Response:
    response: Response = client.post(
        "/api/generations",
        json={"source_material_id": source, "tag_id": tag_id},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


def pending(client: TestClient) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = client.get("/api/generations").json()["items"]
    return items


def poll(engine: Engine, storage: FolderStorage, generator: FakeGenerator) -> None:
    generations.advance_all(engine, storage, generator)


def test_a_model_is_generated_previewed_and_confirmed_into_the_library(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    response = start(teacher, picture, tag_id=2)
    assert response.status_code == 201
    generation = response.json()
    assert generation["status"] == "running"
    model, arguments = generator.submitted[0]
    assert model == "cheapest"
    assert arguments["image_url"].startswith("file://") and arguments["texture_size"] == 1024

    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "running"
    path = f"/api/generations/{generation['id']}"
    assert teacher.get(f"{path}/file").status_code == 409
    assert teacher.post(f"{path}/confirm", json={"name": "蘋果"}).status_code == 409

    data = glb_file(triangles=1234)
    generator.finish(data)
    poll(engine, storage, generator)
    ready = pending(teacher)[0]
    assert (ready["status"], ready["triangles"], ready["size_bytes"]) == ("ready", 1234, len(data))
    preview = teacher.get(f"{path}/file")
    assert preview.content == data and preview.headers["content-type"] == "model/gltf-binary"

    confirmed = teacher.post(f"{path}/confirm", json={"name": " 蘋果模型 ", "is_private": True})
    assert confirmed.status_code == 201
    material = confirmed.json()
    assert (material["type"], material["name"], material["tag_id"]) == ("model", "蘋果模型", 2)
    assert (material["is_private"], material["content_type"]) == (True, "model/gltf-binary")
    assert material["size_bytes"] == len(data)
    assert pending(teacher) == []
    assert teacher.get(f"/api/materials/{material['id']}/file").content == data
    thumbnail = teacher.get(f"/api/materials/{material['id']}/thumbnail")
    assert thumbnail.headers["content-type"] == "image/jpeg"
    assert Image.open(io.BytesIO(thumbnail.content)).format == "JPEG"
    # The source picture is untouched, and nothing temporary is left behind.
    assert teacher.get(f"/api/materials/{picture}").status_code == 200
    assert sorted(path.parent.name for path in stored_files(storage)) == [
        "materials",
        "materials",
        "thumbnails",
        "thumbnails",
    ]
    assert teacher.get("/api/materials?type=model").json()["total"] == 1


def test_resending_the_request_asks_the_provider_once(
    teacher: TestClient, picture: int, generator: FakeGenerator
) -> None:
    key = str(uuid4())
    first = start(teacher, picture, key)
    second = start(teacher, picture, key)

    assert second.status_code == 201 and second.json() == first.json()
    assert len(generator.submitted) == 1
    assert len(pending(teacher)) == 1


def test_after_a_restart_the_result_is_fetched_without_asking_again(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    start(teacher, picture)
    generator.finish(glb_file())

    # A new process knows nothing but the database.
    restarted = FakeGenerator()
    restarted.files = generator.files
    poll(engine, storage, restarted)

    assert pending(teacher)[0]["status"] == "ready"
    assert restarted.submitted == []


def test_a_result_outside_the_specification_moves_up_one_model_then_fails(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    start(teacher, picture)
    generator.finish(glb_file(triangles=20001))
    poll(engine, storage, generator)

    assert [model for model, _ in generator.submitted] == ["cheapest", "cheaper"]
    assert pending(teacher)[0]["status"] == "running"

    generator.finish(glb_file(texture=2048))
    poll(engine, storage, generator)

    failed = pending(teacher)[0]
    assert failed["status"] == "failed"
    assert "貼圖長邊 2048 像素" in failed["error"]
    assert len(generator.submitted) == 2
    assert teacher.get("/api/materials?type=model").json()["total"] == 0
    assert [path.parent.name for path in stored_files(storage)] == ["materials", "thumbnails"]


def test_the_limits_themselves_are_within_the_specification() -> None:
    limits = glb.LIMITS
    at_limit = glb.measure(glb_file(limits["max_triangles"], limits["max_texture_long_edge"]))
    assert at_limit.problems() == []
    assert at_limit.triangles == 20000 and at_limit.texture_long_edge == 1024

    data = glb_file(padding=limits["max_bytes"])
    assert "MB" in glb.measure(data).problems()[0]


@pytest.mark.parametrize("data", [b"", b"not a model", glb_file()[:40], b"glTF" + b"\0" * 20])
def test_a_file_that_is_not_a_readable_glb_fails_the_generation(
    data: bytes,
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    generator.available = ["cheapest"]
    start(teacher, picture)
    generator.finish(data)
    poll(engine, storage, generator)

    assert pending(teacher)[0]["status"] == "failed"
    assert pending(teacher)[0]["error"] == "生成失敗，請再試一次"


def test_a_refused_request_fails_and_is_not_sent_again(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    generator.refuse = True
    assert start(teacher, picture).status_code == 201
    generator.refuse = False
    poll(engine, storage, generator)

    assert pending(teacher)[0]["status"] == "failed"
    assert generator.submitted == []


def test_a_request_that_never_got_a_receipt_or_takes_too_long_fails(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    clock: Clock,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    start(teacher, picture)
    # As if the process died between writing the row and hearing from the provider.
    monkeypatch.setattr(generations, "send", lambda *_: None)
    start(teacher, picture)

    poll(engine, storage, generator)
    assert [item["status"] for item in pending(teacher)] == ["running", "running"]
    clock.advance(minutes=3)
    poll(engine, storage, generator)
    assert [item["status"] for item in pending(teacher)] == ["failed", "running"]
    clock.advance(minutes=18)
    poll(engine, storage, generator)
    assert [item["status"] for item in pending(teacher)] == ["failed", "failed"]
    assert len(generator.submitted) == 1


def test_cancelling_removes_the_result_and_its_file(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    running = start(teacher, picture).json()["id"]
    assert teacher.delete(f"/api/generations/{running}").status_code == 204
    generator.finish(glb_file())
    poll(engine, storage, generator)
    assert pending(teacher) == []

    ready = start(teacher, picture).json()["id"]
    generator.finish(glb_file())
    poll(engine, storage, generator)
    assert len(stored_files(storage)) == 3
    assert teacher.delete(f"/api/generations/{ready}").status_code == 204
    assert len(stored_files(storage)) == 2
    assert teacher.delete(f"/api/generations/{ready}").status_code == 404


def test_unconfirmed_results_are_discarded_after_a_day(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    clock: Clock,
) -> None:
    start(teacher, picture)
    generator.finish(glb_file())
    poll(engine, storage, generator)

    clock.advance(hours=23)
    assert generations.discard_old(engine, storage) == 0
    clock.advance(hours=2)
    assert generations.discard_old(engine, storage) == 1
    assert len(stored_files(storage)) == 2


def test_only_the_teacher_who_started_it_sees_or_uses_a_generation(
    teacher: TestClient,
    other: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    path = f"/api/generations/{start(teacher, picture).json()['id']}"
    generator.finish(glb_file())
    poll(engine, storage, generator)

    assert pending(other) == []
    assert other.get(f"{path}/file").status_code == 404
    assert other.post(f"{path}/confirm", json={"name": "偷用"}).status_code == 404
    assert other.delete(path).status_code == 404
    assert pending(teacher)[0]["status"] == "ready"


def test_the_source_must_be_a_picture_the_teacher_may_use(
    teacher: TestClient,
    other: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    private = upload(other, png(), is_private=True).json()["id"]
    assert start(teacher, private).status_code == 404
    assert start(teacher, picture, tag_id=9999).status_code == 404

    path = f"/api/generations/{start(teacher, picture).json()['id']}"
    generator.finish(glb_file())
    poll(engine, storage, generator)
    model = teacher.post(f"{path}/confirm", json={"name": "模型"}).json()["id"]
    assert start(teacher, model).status_code == 422
    assert len(generator.submitted) == 1


def test_without_a_key_generation_is_unavailable_and_nothing_is_recorded(
    teacher: TestClient, picture: int, generator: FakeGenerator
) -> None:
    generator.available = []
    response = start(teacher, picture)
    assert response.status_code == 503
    assert response.json()["code"] == "generation_unavailable"
    assert pending(teacher) == []


def test_generations_require_login(client: TestClient) -> None:
    assert client.get("/api/generations").status_code == 401
    assert start(client, 1).status_code == 401


def test_the_real_client_reads_its_settings_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.fal import Fal

    for name in (
        "FAL_MODEL_API_KEY",
        "IMAGE_TO_MODEL_CHEAPEST_MODEL",
        "IMAGE_TO_MODEL_CHEAP_MODEL",
    ):
        monkeypatch.delenv(name, raising=False)
    assert Fal().models() == []
    monkeypatch.setenv("FAL_MODEL_API_KEY", "not-a-real-key")
    assert Fal().models() == ["fal-ai/trellis", "fal-ai/trellis-2"]
    monkeypatch.setenv("IMAGE_TO_MODEL_CHEAPEST_MODEL", "another/model")
    monkeypatch.setenv("IMAGE_TO_MODEL_CHEAP_MODEL", "third/model")
    assert Fal().models() == ["another/model", "fal-ai/trellis-2", "third/model"]


def test_the_model_file_is_found_under_any_field_name() -> None:
    assert model_url({"model_glb": {"url": "https://x/a.glb?token=1"}, "seed": 3}) == (
        "https://x/a.glb?token=1"
    )
    with pytest.raises(GenerationFailed):
        model_url({"image": {"url": "https://x/a.png"}})
