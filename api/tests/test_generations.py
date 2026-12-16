import base64
import io
import json
import sqlite3
import struct
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from PIL import Image
from sqlalchemy import Engine, delete
from sqlalchemy.orm import Session

from app import db, generations, glb
from app.fal import IMAGE_KEY, MODEL_KEY, GenerationFailed, Submitted, image_url, model_url
from app.storage import FolderStorage
from tests.conftest import API, Clock, one_event_loop
from tests.test_materials import png, stored_files, upload
from tests.test_tags import add_tag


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
        self.for_pictures = "painter"
        self.for_edits = ["editor"]
        self.keys: list[str] = []
        self.submitted: list[tuple[str, dict[str, Any]]] = []
        self.files: dict[str, bytes] = {}
        self.refuse = False

    def models(self) -> list[str]:
        return self.available

    def image_models(self) -> list[str]:
        return [self.for_pictures] if self.for_pictures else []

    def edit_models(self) -> list[str]:
        return self.for_edits

    def submit(self, key: str, model: str, arguments: dict[str, Any]) -> Submitted:
        if self.refuse:
            raise GenerationFailed("provider answered 500")
        self.keys.append(key)
        self.submitted.append((model, arguments))
        number = len(self.submitted)
        return Submitted(f"status/{number}", f"result/{number}")

    def finish(self, data: bytes) -> None:
        """The latest request now has this file as its result."""
        self.files[f"result/{len(self.submitted)}"] = data

    def finished(self, key: str, status_url: str) -> bool:
        return status_url.replace("status", "result") in self.files

    def result(self, key: str, response_url: str) -> dict[str, Any]:
        if key == IMAGE_KEY:
            return {"images": [{"url": f"{response_url}.png"}], "seed": 1}
        return {"model_mesh": {"url": f"{response_url}.glb"}, "timings": {}}

    def download(self, url: str, max_bytes: int) -> bytes:
        return self.files[url.rsplit(".", 1)[0]]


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
) -> Iterator[TestClient]:
    from app.main import create_app
    from tests.conftest import add_teacher

    add_teacher(engine, "Teacher001", teacher_hash)
    app = create_app(API / "no-dist", engine, storage, generator)
    with one_event_loop(
        TestClient(app, base_url="https://testserver", headers={"X-CSRF-Protection": "1"})
    ) as client:
        client.post(
            "/api/auth/login", json={"username": "Teacher001", "password": "correct-password"}
        )
        yield client


@pytest.fixture
def other(
    engine: Engine, teacher: TestClient, storage: FolderStorage, teacher_hash: str
) -> Iterator[TestClient]:
    from tests.conftest import add_teacher, make_client

    add_teacher(engine, "Teacher002", teacher_hash)
    with one_event_loop(make_client(engine, storage)) as client:
        client.post(
            "/api/auth/login", json={"username": "Teacher002", "password": "correct-password"}
        )
        yield client


@pytest.fixture
def picture(teacher: TestClient) -> int:
    material_id: int = upload(teacher, png()).json()["id"]
    return material_id


def start(
    client: TestClient,
    source: int | None,
    key: str | None = None,
    tag_id: int = 1,
    prompt: str = "紅蘋果",
) -> Response:
    response: Response = client.post(
        "/api/generations",
        json={"prompt": prompt, "source_material_id": source, "tag_id": tag_id},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


def pending(client: TestClient) -> list[dict[str, Any]]:
    items: list[dict[str, Any]] = client.get("/api/generations").json()["items"]
    return items


def sent_picture(arguments: dict[str, Any]) -> bytes:
    """The picture the provider was sent, which travels inside the request."""
    kind, _, encoded = arguments["image_url"].partition(";base64,")
    assert kind.startswith("data:image/")
    return base64.b64decode(encoded)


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
    assert model == "cheapest" and generator.keys == [MODEL_KEY]
    assert (generation["prompt"], generation["has_image"]) == ("紅蘋果", False)
    assert sent_picture(arguments) == teacher.get(f"/api/materials/{picture}/file").content
    assert arguments["texture_size"] == 1024
    assert arguments["mesh_simplify"] == 0.98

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
    # A resend finds nothing left to confirm.
    assert teacher.post(f"{path}/confirm", json={"name": "蘋果模型"}).status_code == 404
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


def writes_are_free(engine: Engine) -> bool:
    """Whether another writer could start right now, instead of waiting for the lock."""
    writer = sqlite3.connect(str(engine.url.database), timeout=0, isolation_level=None)
    try:
        writer.execute("BEGIN IMMEDIATE")
        writer.execute("ROLLBACK")
        return True
    except sqlite3.OperationalError:
        return False
    finally:
        writer.close()


def test_confirming_copies_the_files_while_others_can_still_write(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Storage can be slow, and a save that waits for the write lock gives up after 5 seconds."""
    model = start(teacher, picture).json()["id"]
    generator.finish(glb_file())
    poll(engine, storage, generator)
    image = start_picture(teacher, None).json()["id"]
    generator.finish(png())
    poll(engine, storage, generator)
    free = []
    put = storage.put

    def watched(key: str, data: bytes, content_type: str) -> None:
        free.append(writes_are_free(engine))
        put(key, data, content_type)

    monkeypatch.setattr(storage, "put", watched)
    for generation in (model, image):
        response = teacher.post(f"/api/generations/{generation}/confirm", json={"name": "成品"})
        assert response.status_code == 201
    assert free == [True] * 4


def test_a_generation_gone_while_its_files_are_copied_is_not_confirmed(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    generation = start(teacher, picture).json()["id"]
    generator.finish(glb_file())
    poll(engine, storage, generator)
    put = storage.put

    def cancelled_meanwhile(key: str, data: bytes, content_type: str) -> None:
        put(key, data, content_type)
        with Session(engine) as session:
            session.execute(delete(db.Generation).where(db.Generation.id == generation))
            session.commit()

    monkeypatch.setattr(storage, "put", cancelled_meanwhile)
    response = teacher.post(f"/api/generations/{generation}/confirm", json={"name": "蘋果"})
    assert response.status_code == 404
    assert teacher.get("/api/materials?type=model").json()["total"] == 0
    # The picture, and the generated file the test left behind; none of the copies.
    assert sorted(path.parent.name for path in stored_files(storage)) == [
        "generated",
        "materials",
        "thumbnails",
    ]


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


def glb_document(text: bytes) -> bytes:
    """A GLB that holds only this JSON chunk."""
    chunk = struct.pack("<I4s", len(text), b"JSON") + text
    return struct.pack("<4sII", b"glTF", 2, 12 + len(chunk)) + chunk


@pytest.mark.parametrize(
    "data",
    [
        b"",
        b"not a model",
        glb_file()[:40],
        b"glTF" + b"\0" * 20,
        glb_document(b"[]"),
        glb_document(b'{"meshes": [{"primitives": [[]]}]}'),
    ],
)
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


def test_a_teacher_has_only_so_many_generations_running_or_waiting_to_be_confirmed(
    teacher: TestClient,
    other: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    # `other` is the second teacher, so its ID is 2. What it has running is not this teacher's.
    with Session(engine) as session:
        session.add(
            db.Generation(
                teacher_id=2,
                tag_id=1,
                prompt="別人的",
                status="running",
                created_at=db.now(),
                updated_at=db.now(),
            )
        )
        session.commit()
    ids = [start(teacher, picture).json()["id"] for _ in range(5)]
    generator.finish(glb_file())
    poll(engine, storage, generator)
    assert {item["status"] for item in pending(teacher)} == {"ready", "running"}

    refused = start(teacher, picture)

    assert (refused.status_code, refused.json()["code"]) == (409, "generation_limit_reached")
    assert len(pending(teacher)) == 5
    assert len(generator.submitted) == 5

    assert teacher.delete(f"/api/generations/{ids[0]}").status_code == 204
    assert start(teacher, picture).status_code == 201


def test_a_failed_generation_does_not_count_towards_the_limit(
    teacher: TestClient, picture: int, generator: FakeGenerator
) -> None:
    generator.refuse = True
    for _ in range(6):
        assert start(teacher, picture).status_code == 201
    assert {item["status"] for item in pending(teacher)} == {"failed"}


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


def test_the_picture_and_tag_of_a_generation_cannot_be_deleted_until_it_is_gone(
    teacher: TestClient, picture: int
) -> None:
    tag = add_tag(teacher, "生成用").json()["id"]
    generation = start(teacher, picture, tag_id=tag).json()["id"]

    refused = teacher.delete(f"/api/materials/{picture}")
    assert (refused.status_code, refused.json()["code"]) == (409, "material_in_use")
    refused = teacher.delete(f"/api/tags/{tag}")
    assert (refused.status_code, refused.json()["code"]) == (409, "tag_not_empty")

    renamed = teacher.patch(f"/api/tags/{tag}", json={"name": "改名後"})
    assert renamed.status_code == 200
    assert [(item["id"], item["tag_id"]) for item in pending(teacher)] == [(generation, tag)]
    assert teacher.delete(f"/api/tags/{tag}").status_code == 409

    assert teacher.delete(f"/api/generations/{generation}").status_code == 204
    assert teacher.delete(f"/api/materials/{picture}").status_code == 204
    assert teacher.delete(f"/api/tags/{tag}").status_code == 204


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


def test_a_result_is_kept_a_day_from_when_it_was_made(
    teacher: TestClient,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    clock: Clock,
) -> None:
    generation = start(teacher, None).json()
    generator.finish(png())
    poll(engine, storage, generator)
    # The teacher looks at the picture late; the model comes 23 hours after the request.
    clock.advance(hours=23)
    assert teacher.post(f"/api/generations/{generation['id']}/model").status_code == 204
    generator.finish(glb_file())
    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "ready"

    clock.advance(hours=23)
    assert generations.discard_old(engine, storage) == 0
    clock.advance(hours=2)
    assert generations.discard_old(engine, storage) == 1
    assert stored_files(storage) == []


def test_a_texture_too_large_to_open_fails_the_generation(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    generator.available = ["cheapest"]
    start(teacher, picture)
    generator.finish(glb_file())
    # Pillow refuses to open a picture of more than twice this many pixels.
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 10)
    poll(engine, storage, generator)

    assert pending(teacher)[0]["status"] == "failed"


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
    assert Fal().models() == ["fal-ai/trellis"]
    monkeypatch.setenv("IMAGE_TO_MODEL_CHEAPEST_MODEL", "another/model")
    monkeypatch.setenv("IMAGE_TO_MODEL_CHEAP_MODEL", "third/model")
    assert Fal().models() == ["another/model", "third/model"]

    monkeypatch.delenv("FAL_IMAGE_API_KEY", raising=False)
    monkeypatch.delenv("TEXT_TO_IMAGE_CHEAPEST_MODEL", raising=False)
    assert Fal().image_models() == []
    monkeypatch.setenv("FAL_IMAGE_API_KEY", "not-a-real-key")
    assert Fal().image_models() == ["fal-ai/z-image/turbo"]
    monkeypatch.setenv("TEXT_TO_IMAGE_CHEAPEST_MODEL", "another/painter")
    assert Fal().image_models() == ["another/painter"]


def test_the_model_file_is_found_under_any_field_name() -> None:
    assert model_url({"model_glb": {"url": "https://x/a.glb?token=1"}, "seed": 3}) == (
        "https://x/a.glb?token=1"
    )
    with pytest.raises(GenerationFailed):
        model_url({"image": {"url": "https://x/a.png"}})
    assert image_url({"images": [{"url": "https://x/a.png"}]}) == "https://x/a.png"
    with pytest.raises(GenerationFailed):
        image_url({"images": []})


def test_from_text_alone_a_picture_is_generated_reviewed_and_turned_into_a_model(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    response = start(teacher, None, tag_id=2, prompt=" 紅蘋果 ")
    assert response.status_code == 201
    generation = response.json()
    assert (generation["prompt"], generation["source_material_id"]) == ("紅蘋果", None)
    model, arguments = generator.submitted[0]
    assert (model, generator.keys) == ("painter", [IMAGE_KEY])
    assert arguments["prompt"].startswith("紅蘋果，") and "純白背景" in arguments["prompt"]
    path = f"/api/generations/{generation['id']}"
    assert teacher.get(f"{path}/image").status_code == 404
    assert teacher.post(f"{path}/model").status_code == 409

    generator.finish(png())
    poll(engine, storage, generator)
    waiting = pending(teacher)[0]
    assert (waiting["status"], waiting["has_image"]) == ("review", True)
    picture = teacher.get(f"{path}/image")
    assert picture.status_code == 200 and picture.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(picture.content)).format == "PNG"
    assert teacher.post(f"{path}/confirm", json={"name": "蘋果"}).status_code == 409
    # Nothing more is asked of the provider until the teacher has looked at the picture.
    poll(engine, storage, generator)
    assert len(generator.submitted) == 1

    assert teacher.post(f"{path}/model").status_code == 204
    assert teacher.post(f"{path}/model").status_code == 409
    model, arguments = generator.submitted[1]
    assert (model, generator.keys[1], len(generator.submitted)) == ("cheapest", MODEL_KEY, 2)
    assert sent_picture(arguments) == picture.content
    assert pending(teacher)[0]["status"] == "running"

    data = glb_file()
    generator.finish(data)
    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "ready"
    confirmed = teacher.post(f"{path}/confirm", json={"name": "蘋果模型"})
    assert confirmed.status_code == 201
    material = confirmed.json()
    assert (material["type"], material["tag_id"]) == ("model", 2)
    thumbnail = teacher.get(f"/api/materials/{material['id']}/thumbnail")
    assert thumbnail.status_code == 200 and thumbnail.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(thumbnail.content)).format == "PNG"
    assert max(Image.open(io.BytesIO(thumbnail.content)).size) <= 256
    # The picture was only for this generation: it is not in the library and not left behind.
    assert teacher.get("/api/materials?type=image").json()["total"] == 0
    assert sorted(path.parent.name for path in stored_files(storage)) == ["materials", "thumbnails"]


def test_a_picture_stored_as_jpeg_before_the_change_gives_a_png_thumbnail(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    """A generation reviewed before pictures were kept as PNG still has a .jpg picture."""
    generation = start(teacher, None).json()
    generator.finish(png())
    poll(engine, storage, generator)
    old = io.BytesIO()
    Image.new("RGB", (40, 30), (200, 30, 30)).save(old, "JPEG")
    storage.put("generated/old.jpg", old.getvalue(), "image/jpeg")
    with Session(engine) as session:
        session.get_one(db.Generation, generation["id"]).image_key = "generated/old.jpg"
        session.commit()

    path = f"/api/generations/{generation['id']}"
    assert teacher.post(f"{path}/model").status_code == 204
    generator.finish(glb_file())
    poll(engine, storage, generator)
    material = teacher.post(f"{path}/confirm", json={"name": "蘋果模型"}).json()

    thumbnail = teacher.get(f"/api/materials/{material['id']}/thumbnail")
    assert thumbnail.headers["content-type"] == "image/png"
    assert Image.open(io.BytesIO(thumbnail.content)).format == "PNG"
    assert [p.suffix for p in stored_files(storage) if p.parent.name == "thumbnails"] == [".png"]


def test_a_description_is_always_required(teacher: TestClient, picture: int) -> None:
    assert start(teacher, picture, prompt="  ").status_code == 422
    assert start(teacher, None, prompt="字" * 201).status_code == 422
    missing = teacher.post(
        "/api/generations",
        json={"source_material_id": picture, "tag_id": 1},
        headers={"Idempotency-Key": str(uuid4())},
    )
    assert missing.status_code == 422
    assert pending(teacher) == []


def test_without_a_key_for_pictures_only_text_alone_is_unavailable(
    teacher: TestClient, picture: int, generator: FakeGenerator
) -> None:
    generator.for_pictures = ""
    assert start(teacher, None).json()["code"] == "generation_unavailable"
    assert start(teacher, picture).status_code == 201


def test_a_result_that_is_not_a_picture_fails_the_generation(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    start(teacher, None)
    generator.finish(b"not a picture")
    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "failed"
    assert stored_files(storage) == []


def test_discarding_a_generated_picture_removes_its_file(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    generation = start(teacher, None).json()
    generator.finish(png())
    poll(engine, storage, generator)
    assert len(stored_files(storage)) == 1
    assert teacher.delete(f"/api/generations/{generation['id']}").status_code == 204
    assert stored_files(storage) == []
    assert len(generator.submitted) == 1


def test_a_key_pasted_with_a_line_break_still_makes_a_legal_request(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    from app.fal import Fal

    seen: list[str] = []

    def answer(request: httpx.Request) -> httpx.Response:
        seen.append(request.headers["Authorization"])
        return httpx.Response(200, json={"status_url": "s", "response_url": "r"})

    monkeypatch.setenv("FAL_IMAGE_API_KEY", " not-a-real-key\n")
    fal = Fal()
    fal.http = httpx.Client(transport=httpx.MockTransport(answer))
    assert fal.submit(IMAGE_KEY, "some/model", {}) == Submitted("s", "r")
    assert seen == ["Key not-a-real-key"]


@pytest.mark.parametrize("reply", [Response(200, text="<html>busy</html>"), Response(200, json=[])])
def test_a_reply_that_is_not_a_json_object_fails_like_a_refusal(
    reply: Response, monkeypatch: pytest.MonkeyPatch
) -> None:
    import httpx

    from app.fal import Fal

    monkeypatch.setenv("FAL_MODEL_API_KEY", "not-a-real-key")
    fal = Fal()
    fal.http = httpx.Client(transport=httpx.MockTransport(lambda request: reply))
    with pytest.raises(GenerationFailed, match="not a JSON object"):
        fal.finished(MODEL_KEY, "https://queue.fal.run/status")


def test_a_reply_without_what_it_should_say_fails_like_a_refusal(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import httpx

    from app.fal import Fal

    monkeypatch.setenv("FAL_MODEL_API_KEY", "not-a-real-key")
    fal = Fal()
    reply = Response(200, json={"request_id": "1"})
    fal.http = httpx.Client(transport=httpx.MockTransport(lambda request: reply))
    with pytest.raises(GenerationFailed, match="status_url"):
        fal.submit(MODEL_KEY, "fal-ai/trellis", {})
    with pytest.raises(GenerationFailed, match="status"):
        fal.finished(MODEL_KEY, "https://queue.fal.run/status")


# Pictures as the result


def start_picture(client: TestClient, source: int | None, key: str | None = None) -> Response:
    response: Response = client.post(
        "/api/generations",
        json={
            "prompt": " 戴帽子的貓 ",
            "source_material_id": source,
            "tag_id": 2,
            "output": "image",
        },
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


def test_a_picture_is_generated_from_text_and_confirmed_into_the_library(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    response = start_picture(teacher, None)
    assert response.status_code == 201
    generation = response.json()
    assert (generation["output"], generation["status"]) == ("image", "running")
    model, arguments = generator.submitted[0]
    assert (model, generator.keys) == ("painter", [IMAGE_KEY])
    # The description goes out as written: nothing about a white background is added.
    assert arguments == {"prompt": "戴帽子的貓", "image_size": "square_hd"}
    path = f"/api/generations/{generation['id']}"
    assert teacher.post(f"{path}/confirm", json={"name": "貓"}).status_code == 409

    generator.finish(png((3000, 1500)))
    poll(engine, storage, generator)
    ready = pending(teacher)[0]
    assert (ready["status"], ready["has_image"]) == ("ready", True)
    assert teacher.post(f"{path}/model").status_code == 409  # a picture is all that was asked
    preview = teacher.get(f"{path}/file")
    assert preview.status_code == 200 and preview.headers["content-type"] == "image/png"
    # A generated picture is kept as PNG even without a see-through pixel, unlike an upload.
    assert Image.open(io.BytesIO(preview.content)).format == "PNG"
    poll(engine, storage, generator)
    assert len(generator.submitted) == 1

    confirmed = teacher.post(f"{path}/confirm", json={"name": "戴帽子的貓", "is_private": True})
    assert confirmed.status_code == 201
    material = confirmed.json()
    assert (material["type"], material["tag_id"], material["is_private"]) == ("image", 2, True)
    assert material["content_type"] == "image/png"
    # Checked and resized like an upload.
    stored = teacher.get(f"/api/materials/{material['id']}/file").content
    assert Image.open(io.BytesIO(stored)).format == "PNG"
    assert max(Image.open(io.BytesIO(stored)).size) == 2048
    assert material["size_bytes"] == len(stored)
    thumbnail = teacher.get(f"/api/materials/{material['id']}/thumbnail").content
    assert Image.open(io.BytesIO(thumbnail)).format == "PNG"
    assert max(Image.open(io.BytesIO(thumbnail)).size) <= 256
    assert pending(teacher) == []
    assert sorted(path.parent.name for path in stored_files(storage)) == ["materials", "thumbnails"]


def test_a_picture_is_generated_from_a_library_picture_which_stays_as_it_was(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    before = teacher.get(f"/api/materials/{picture}/file").content
    generation = start_picture(teacher, picture).json()
    model, arguments = generator.submitted[0]
    assert (model, generator.keys) == ("editor", [IMAGE_KEY])
    assert set(arguments) == {"prompt", "image_urls", "image_size"}
    (sent,) = arguments["image_urls"]
    assert sent_picture({"image_url": sent}) == before
    # Without the picture's own size the edit model redraws the scene as a square.
    assert arguments["image_size"] == {"width": 40, "height": 30}

    generator.finish(png())
    poll(engine, storage, generator)
    confirmed = teacher.post(f"/api/generations/{generation['id']}/confirm", json={"name": "新圖"})
    assert confirmed.json()["type"] == "image"
    assert teacher.get(f"/api/materials/{picture}/file").content == before
    assert teacher.get("/api/materials?type=image").json()["total"] == 2


def test_resending_a_picture_request_asks_the_provider_once(
    teacher: TestClient, generator: FakeGenerator
) -> None:
    key = str(uuid4())
    first = start_picture(teacher, None, key)
    again = start_picture(teacher, None, key)
    assert again.status_code == 201 and again.json()["id"] == first.json()["id"]
    assert len(generator.submitted) == 1 and len(pending(teacher)) == 1


def test_a_result_that_is_not_a_usable_picture_moves_up_one_model_then_fails(
    teacher: TestClient,
    picture: int,
    engine: Engine,
    storage: FolderStorage,
    generator: FakeGenerator,
) -> None:
    generator.for_edits = ["editor", "better-editor"]
    files_before = len(stored_files(storage))
    start_picture(teacher, picture)

    generator.finish(b"not a picture")
    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "running"
    assert [model for model, _ in generator.submitted] == ["editor", "better-editor"]

    generator.finish(b"still not a picture")
    poll(engine, storage, generator)
    failed = pending(teacher)[0]
    assert (failed["status"], failed["error"]) == ("failed", "生成的結果不是可用的圖片，請再試一次")
    assert len(generator.submitted) == 2
    # Nothing reached the library or was left in storage.
    assert teacher.get("/api/materials?type=image").json()["total"] == 1
    assert len(stored_files(storage)) == files_before


def test_a_model_after_a_second_tier_picture_starts_from_the_cheapest_model(
    teacher: TestClient, engine: Engine, storage: FolderStorage, generator: FakeGenerator
) -> None:
    generator.image_models = lambda: ["painter", "better-painter"]  # type: ignore[method-assign]
    generation = start(teacher, None).json()
    generator.finish(b"not a picture")
    poll(engine, storage, generator)
    generator.finish(png())
    poll(engine, storage, generator)
    assert pending(teacher)[0]["status"] == "review"

    assert teacher.post(f"/api/generations/{generation['id']}/model").status_code == 204
    assert [model for model, _ in generator.submitted] == ["painter", "better-painter", "cheapest"]


def test_pictures_need_the_picture_key_and_not_the_model_key(
    teacher: TestClient, picture: int, generator: FakeGenerator
) -> None:
    generator.available = []
    assert start_picture(teacher, None).status_code == 201
    assert start_picture(teacher, picture).status_code == 201

    generator.for_pictures, generator.for_edits = "", []
    for source in (None, picture):
        assert start_picture(teacher, source).json()["code"] == "generation_unavailable"
    assert len(pending(teacher)) == 2


def test_each_of_the_six_picture_models_can_be_changed_from_the_environment(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from app.fal import Fal

    kinds = ("TEXT_TO_IMAGE", "IMAGE_TO_IMAGE")
    for kind in kinds:
        for tier in ("CHEAPEST", "CHEAPER", "CHEAP"):
            monkeypatch.delenv(f"{kind}_{tier}_MODEL", raising=False)
    monkeypatch.delenv("FAL_IMAGE_API_KEY", raising=False)
    monkeypatch.setenv("FAL_MODEL_API_KEY", "not-a-real-key")  # the other key does not count
    assert (Fal().image_models(), Fal().edit_models()) == ([], [])

    monkeypatch.setenv("FAL_IMAGE_API_KEY", "not-a-real-key")
    assert Fal().image_models() == ["fal-ai/z-image/turbo"]
    assert Fal().edit_models() == ["fal-ai/qwen-image-edit-2509"]
    for kind in kinds:
        for tier in ("CHEAPEST", "CHEAPER", "CHEAP"):
            monkeypatch.setenv(f"{kind}_{tier}_MODEL", f"{kind}/{tier}".lower())
    assert Fal().image_models() == [
        "text_to_image/cheapest",
        "text_to_image/cheaper",
        "text_to_image/cheap",
    ]
    assert Fal().edit_models() == [
        "image_to_image/cheapest",
        "image_to_image/cheaper",
        "image_to_image/cheap",
    ]


def test_the_key_is_in_no_response_and_no_log_even_when_the_provider_echoes_it(
    engine: Engine,
    clock: Clock,
    storage: FolderStorage,
    teacher_hash: str,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
) -> None:
    import httpx

    from app.fal import Fal
    from app.main import create_app
    from tests.conftest import add_teacher

    secret = "not-a-real-key-0123456789"
    monkeypatch.setenv("FAL_IMAGE_API_KEY", secret)

    def refuse(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, text=f"bad credentials: {request.headers['Authorization']}")

    fal = Fal()
    fal.http = httpx.Client(transport=httpx.MockTransport(refuse))
    add_teacher(engine, "Teacher001", teacher_hash)
    app = create_app(API / "no-dist", engine, storage, fal)
    with one_event_loop(
        TestClient(app, base_url="https://testserver", headers={"X-CSRF-Protection": "1"})
    ) as client:
        client.post(
            "/api/auth/login", json={"username": "Teacher001", "password": "correct-password"}
        )

        with caplog.at_level("DEBUG"):
            started = start_picture(client, None)
            listed = client.get("/api/generations")

    assert listed.json()["items"][0]["status"] == "failed"
    assert "401" in caplog.text  # the refusal itself is logged
    assert secret not in started.text + listed.text + caplog.text
