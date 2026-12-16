from collections.abc import Iterator
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import Engine

from app.main import create_app
from tests.conftest import one_event_loop


@pytest.fixture
def client(tmp_path: Path, engine: Engine) -> Iterator[TestClient]:
    dist = tmp_path / "dist"
    (dist / "assets").mkdir(parents=True)
    (dist / "index.html").write_text("<html>index</html>")
    (dist / "assets" / "app.js").write_text("console.log(1)")
    (tmp_path / "secret.txt").write_text("secret")
    with one_event_loop(TestClient(create_app(dist, engine))) as client:
        yield client


def test_health(client: TestClient) -> None:
    response = client.get("/api/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_unknown_api_path_is_404_not_the_web_page(client: TestClient) -> None:
    response = client.get("/api/nope")
    assert (response.status_code, response.json()["code"]) == (404, "not_found")


def test_serves_built_file(client: TestClient) -> None:
    response = client.get("/assets/app.js")
    assert response.status_code == 200
    assert response.text == "console.log(1)"


@pytest.mark.parametrize("path", ["/", "/students/1"])
def test_other_paths_get_index_for_client_routing(client: TestClient, path: str) -> None:
    response = client.get(path)
    assert response.status_code == 200
    assert response.text == "<html>index</html>"


def test_cannot_read_files_outside_the_build(client: TestClient) -> None:
    response = client.get("/%2e%2e/secret.txt")
    assert "secret" not in response.text


def test_api_still_works_without_a_web_build(tmp_path: Path) -> None:
    with one_event_loop(TestClient(create_app(tmp_path / "missing"))) as client:
        assert client.get("/api/health").status_code == 200
        assert client.get("/").status_code == 404
