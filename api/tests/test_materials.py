import io
from pathlib import Path
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from PIL import Image
from sqlalchemy import Engine, func, select
from sqlalchemy.orm import Session

from app import db, images, materials
from app.storage import FolderStorage
from tests.conftest import make_client


def encode(image: Image.Image, format: str) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format)
    return buffer.getvalue()


def png(size: tuple[int, int] = (40, 30), color: tuple[int, ...] = (200, 30, 30, 255)) -> bytes:
    return encode(Image.new("RGBA", size, color), "PNG")


def upload(
    client: TestClient,
    data: bytes,
    *,
    tag_id: int = 1,
    name: str = "蘋果",
    is_private: bool = False,
    key: str | None = None,
) -> Response:
    response: Response = client.post(
        "/api/materials",
        files={"file": ("upload", data)},
        data={"tag_id": str(tag_id), "name": name, "is_private": str(is_private).lower()},
        headers={"Idempotency-Key": key or str(uuid4())},
    )
    return response


def opened(client: TestClient, material_id: int, which: str = "file") -> Image.Image:
    response = client.get(f"/api/materials/{material_id}/{which}")
    assert response.status_code == 200
    image = Image.open(io.BytesIO(response.content))
    assert response.headers["content-type"] == Image.MIME[image.format or ""]
    return image


def stored_files(storage: FolderStorage) -> list[Path]:
    return [path for path in storage.root.rglob("*") if path.is_file()]


def material_rows(engine: Engine) -> int:
    with Session(engine) as session:
        return session.scalar(select(func.count()).select_from(db.Material)) or 0


# Upload: format, conversion, size


@pytest.mark.parametrize(
    ("source", "source_format"),
    [("RGB", "JPEG"), ("RGB", "PNG"), ("RGB", "WEBP"), ("RGBA", "PNG"), ("RGBA", "WEBP")],
)
def test_images_without_see_through_pixels_are_stored_as_jpeg(
    teacher: TestClient, source: str, source_format: str
) -> None:
    color = (10, 120, 200) if source == "RGB" else (10, 120, 200, 255)
    data = encode(Image.new(source, (40, 30), color), source_format)

    material = upload(teacher, data).json()

    assert material["content_type"] == "image/jpeg"
    assert material["type"] == "image"
    assert material["created_by"] == "Teacher001"
    image = opened(teacher, material["id"])
    assert (image.format, image.size) == ("JPEG", (40, 30))
    assert material["size_bytes"] == len(
        teacher.get(f"/api/materials/{material['id']}/file").content
    )


@pytest.mark.parametrize("source_format", ["PNG", "WEBP"])
def test_images_with_see_through_pixels_are_stored_as_png(
    teacher: TestClient, source_format: str
) -> None:
    source = Image.new("RGBA", (40, 30), (10, 120, 200, 255))
    source.putpixel((0, 0), (0, 0, 0, 0))

    material = upload(teacher, encode(source, source_format)).json()

    assert material["content_type"] == "image/png"
    image = opened(teacher, material["id"])
    assert (image.format, image.mode) == ("PNG", "RGBA")
    assert image.getpixel((0, 0))[3] == 0  # type: ignore[index]
    assert opened(teacher, material["id"], "thumbnail").format == "PNG"


def test_large_images_are_reduced_to_2048_on_the_long_edge(teacher: TestClient) -> None:
    material = upload(teacher, encode(Image.new("RGB", (4096, 1024)), "JPEG")).json()
    assert opened(teacher, material["id"]).size == (2048, 512)


def test_small_images_are_not_enlarged_and_thumbnails_are_256(teacher: TestClient) -> None:
    small = upload(teacher, png((100, 50))).json()
    big = upload(teacher, encode(Image.new("RGB", (1000, 500)), "JPEG")).json()

    assert opened(teacher, small["id"]).size == (100, 50)
    assert opened(teacher, small["id"], "thumbnail").size == (100, 50)
    assert opened(teacher, big["id"], "thumbnail").size == (256, 128)


@pytest.mark.parametrize(
    "data",
    [
        b"not an image at all",
        encode(Image.new("RGB", (10, 10)), "GIF"),
        encode(Image.new("RGB", (10, 10)), "BMP"),
        png((200, 200))[:150],
        b"",
    ],
    ids=["text", "gif", "bmp", "truncated-png", "empty"],
)
def test_unsupported_or_damaged_files_are_rejected_and_leave_nothing_behind(
    teacher: TestClient, engine: Engine, storage: FolderStorage, data: bytes
) -> None:
    response = upload(teacher, data)

    assert response.status_code == 422
    assert response.json()["code"] == "unsupported_file"
    assert material_rows(engine) == 0
    assert stored_files(storage) == []


def test_files_over_the_size_limit_are_rejected(
    teacher: TestClient, monkeypatch: pytest.MonkeyPatch, storage: FolderStorage
) -> None:
    data = png()
    monkeypatch.setattr(materials, "MAX_UPLOAD_BYTES", len(data) - 1)
    too_big = upload(teacher, data)
    monkeypatch.setattr(materials, "MAX_UPLOAD_BYTES", len(data))
    just_fits = upload(teacher, data)

    assert too_big.status_code == 413
    assert too_big.json()["code"] == "file_too_large"
    assert just_fits.status_code == 201
    assert len(stored_files(storage)) == 2


def test_the_configured_limit_is_10_mb() -> None:
    assert materials.MAX_UPLOAD_BYTES == 10 * 1024 * 1024


def test_images_with_too_many_pixels_are_rejected(
    teacher: TestClient, monkeypatch: pytest.MonkeyPatch, engine: Engine
) -> None:
    """A small file can still hold a huge picture, and decoding it takes memory per pixel."""
    data = png((40, 30))
    monkeypatch.setitem(images.IMAGES, "max_pixels", 40 * 30 - 1)
    too_many = upload(teacher, data)
    monkeypatch.setitem(images.IMAGES, "max_pixels", 40 * 30)
    just_fits = upload(teacher, data)

    assert (too_many.status_code, too_many.json()["code"]) == (422, "unsupported_file")
    assert just_fits.status_code == 201
    assert material_rows(engine) == 1


def test_the_configured_pixel_limit_is_60_million() -> None:
    assert images.IMAGES["max_pixels"] == 60_000_000


def test_upload_needs_an_existing_tag_a_name_and_login(
    client: TestClient, teacher: TestClient, engine: Engine, storage: FolderStorage
) -> None:
    missing_tag = upload(teacher, png(), tag_id=999)
    assert missing_tag.status_code == 404
    assert upload(teacher, png(), name="   ").status_code == 422
    assert upload(teacher, png(), name="字" * 51).status_code == 422
    teacher.post("/api/auth/logout")
    assert upload(client, png()).status_code == 401
    assert material_rows(engine) == 0
    assert stored_files(storage) == []


# Idempotency


def test_resending_an_upload_creates_one_material_and_no_extra_files(
    teacher: TestClient, storage: FolderStorage
) -> None:
    key = str(uuid4())
    first = upload(teacher, png(), key=key)
    again = upload(teacher, png(), key=key)

    assert again.status_code == 201
    assert again.json() == first.json()
    assert teacher.get("/api/materials").json()["total"] == 1
    assert len(stored_files(storage)) == 2


def test_the_same_key_with_a_different_file_is_rejected(
    teacher: TestClient, storage: FolderStorage
) -> None:
    key = str(uuid4())
    upload(teacher, png(), key=key)

    response = upload(teacher, png(color=(0, 0, 255, 255)), key=key)

    assert response.status_code == 422
    assert response.json()["code"] == "idempotency_key_reused"
    assert len(stored_files(storage)) == 2


# Storage and database failing


def test_when_storage_fails_no_row_and_no_file_remain(
    teacher: TestClient, engine: Engine, storage: FolderStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    real_put = FolderStorage.put

    def fail_on_thumbnail(self: FolderStorage, key: str, data: bytes, content_type: str) -> None:
        if key.startswith("thumbnails/"):
            raise OSError("storage is down")
        real_put(self, key, data, content_type)

    monkeypatch.setattr(FolderStorage, "put", fail_on_thumbnail)
    failing = make_client(engine, storage)
    failing.cookies = teacher.cookies

    with pytest.raises(OSError):
        upload(failing, png())

    assert material_rows(engine) == 0
    assert stored_files(storage) == []


def test_when_the_database_fails_the_uploaded_files_are_removed(
    teacher: TestClient, engine: Engine, storage: FolderStorage, monkeypatch: pytest.MonkeyPatch
) -> None:
    def broken(*args: object, **kwargs: object) -> None:
        raise RuntimeError("database is down")

    monkeypatch.setattr(materials, "run_once", broken)

    with pytest.raises(RuntimeError):
        upload(teacher, png())

    assert material_rows(engine) == 0
    assert stored_files(storage) == []


def test_delete_succeeds_even_when_the_files_cannot_be_removed(
    teacher: TestClient, engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    material = upload(teacher, png()).json()

    def fail(self: FolderStorage, key: str) -> None:
        raise OSError("storage is down")

    monkeypatch.setattr(FolderStorage, "delete", fail)

    assert teacher.delete(f"/api/materials/{material['id']}").status_code == 204
    assert material_rows(engine) == 0


# Rename, share, delete


def test_the_creator_can_rename_and_only_the_name_changes(teacher: TestClient) -> None:
    material = upload(teacher, png()).json()

    response = teacher.patch(f"/api/materials/{material['id']}", json={"name": " 紅蘋果 "})

    assert response.status_code == 200
    assert response.json() == {**material, "name": "紅蘋果"}
    assert teacher.get(f"/api/materials/{material['id']}").json()["name"] == "紅蘋果"


@pytest.mark.parametrize(
    "body",
    [{}, {"name": ""}, {"tag_id": 2}, {"type": "model"}, {"is_private": True}, {"file": "x"}],
)
def test_nothing_but_the_name_and_sharing_can_change(
    teacher: TestClient, body: dict[str, object]
) -> None:
    material = upload(teacher, png(), is_private=True).json()

    response = teacher.patch(f"/api/materials/{material['id']}", json=body)

    assert response.status_code == 422
    assert teacher.get(f"/api/materials/{material['id']}").json() == material


def test_a_private_material_can_be_shared_but_not_made_private_again(
    teacher: TestClient, other: TestClient
) -> None:
    material = upload(teacher, png(), is_private=True).json()
    path = f"/api/materials/{material['id']}"
    assert other.get(path).status_code == 404

    shared = teacher.patch(path, json={"is_private": False})
    assert shared.json()["is_private"] is False
    assert other.get(path).status_code == 200

    assert teacher.patch(path, json={"is_private": True}).status_code == 422
    assert other.get(path).status_code == 200


def test_only_the_creator_can_rename_or_delete_a_shared_material(
    teacher: TestClient, other: TestClient, storage: FolderStorage
) -> None:
    material = upload(teacher, png()).json()
    path = f"/api/materials/{material['id']}"

    for response in (other.patch(path, json={"name": "改掉"}), other.delete(path)):
        assert response.status_code == 403
        assert response.json()["code"] == "forbidden"
    assert teacher.get(path).json() == material
    assert len(stored_files(storage)) == 2


def test_deleting_removes_the_row_and_both_files(
    teacher: TestClient, storage: FolderStorage
) -> None:
    material = upload(teacher, png()).json()
    path = f"/api/materials/{material['id']}"

    assert teacher.delete(path).status_code == 204

    assert teacher.get(path).status_code == 404
    assert teacher.get(f"{path}/file").status_code == 404
    assert stored_files(storage) == []


def test_material_ids_are_not_reused(teacher: TestClient) -> None:
    first = upload(teacher, png()).json()
    teacher.delete(f"/api/materials/{first['id']}")
    assert upload(teacher, png()).json()["id"] == first["id"] + 1


# Private materials


def test_another_teacher_cannot_list_read_preview_change_or_delete_a_private_material(
    teacher: TestClient, other: TestClient, storage: FolderStorage
) -> None:
    material = upload(teacher, png(), is_private=True).json()
    path = f"/api/materials/{material['id']}"

    assert other.get("/api/materials").json() == {
        "items": [],
        "total": 0,
        "page": 1,
        "page_size": 50,
    }
    for response in (
        other.get(path),
        other.get(f"{path}/file"),
        other.get(f"{path}/thumbnail"),
        other.patch(path, json={"name": "改掉"}),
        other.patch(path, json={"is_private": False}),
        other.delete(path),
    ):
        assert response.status_code == 404
        assert response.json()["code"] == "not_found"
    assert teacher.get("/api/materials").json()["items"] == [material]
    assert len(stored_files(storage)) == 2


def test_files_need_login(client: TestClient, teacher: TestClient) -> None:
    material = upload(teacher, png()).json()
    teacher.post("/api/auth/logout")
    for which in ("file", "thumbnail"):
        assert client.get(f"/api/materials/{material['id']}/{which}").status_code == 401


# Listing


def test_list_filters_by_tag_name_and_creator(teacher: TestClient, other: TestClient) -> None:
    upload(teacher, png(), tag_id=1, name="高麗菜")
    upload(teacher, png(), tag_id=2, name="紅蘋果")
    upload(other, png(), tag_id=2, name="青蘋果")
    upload(other, png(), tag_id=2, name="100%_果汁")

    def names(query: str) -> list[str]:
        return [item["name"] for item in teacher.get(f"/api/materials?{query}").json()["items"]]

    assert names("") == ["100%_果汁", "青蘋果", "紅蘋果", "高麗菜"]
    assert names("tag_id=2") == ["100%_果汁", "青蘋果", "紅蘋果"]
    assert names("exclude_tag_id=2") == ["高麗菜"]
    assert names("q=蘋果") == ["青蘋果", "紅蘋果"]
    assert names("q=%25_") == ["100%_果汁"]
    assert names("mine=true") == ["紅蘋果", "高麗菜"]
    assert names("tag_id=2&q=蘋果&mine=true") == ["紅蘋果"]
    assert names("type=image") == names("")
    assert names("type=model") == []
    assert teacher.get("/api/materials?type=video").status_code == 422


def test_same_name_is_allowed_under_one_tag_and_shows_the_creator(
    teacher: TestClient, other: TestClient
) -> None:
    upload(teacher, png(), name="蘋果")
    upload(other, png(), name="蘋果")

    items = teacher.get("/api/materials?q=蘋果").json()["items"]

    assert [item["created_by"] for item in items] == ["Teacher002", "Teacher001"]


def test_list_is_paged(teacher: TestClient) -> None:
    for number in range(5):
        upload(teacher, png(), name=f"素材{number}")

    first = teacher.get("/api/materials?page_size=2").json()
    last = teacher.get("/api/materials?page_size=2&page=3").json()

    assert (first["total"], first["page"], first["page_size"]) == (5, 1, 2)
    assert [item["name"] for item in first["items"]] == ["素材4", "素材3"]
    assert [item["name"] for item in last["items"]] == ["素材0"]
    assert teacher.get("/api/materials?page_size=101").status_code == 422
    assert teacher.get("/api/materials?page=0").status_code == 422


def test_the_table_accepts_the_model_type_but_nothing_else(engine: Engine) -> None:
    def insert(kind: str) -> None:
        with Session(engine) as session:
            session.add(db.Teacher(username=f"T-{kind}", password_hash="x"))
            session.flush()
            teacher_id = session.scalar(
                select(db.Teacher.id).where(db.Teacher.username == f"T-{kind}")
            )
            assert teacher_id is not None
            session.add(
                db.Material(
                    tag_id=1,
                    type=kind,
                    name="椅子",
                    created_by=teacher_id,
                    object_key=f"{kind}.glb",
                    thumbnail_key=f"{kind}.png",
                    content_type="model/gltf-binary",
                    size_bytes=1,
                    created_at=db.now(),
                    updated_at=db.now(),
                )
            )
            session.commit()

    insert("model")
    with pytest.raises(Exception, match="CHECK"):
        insert("video")
