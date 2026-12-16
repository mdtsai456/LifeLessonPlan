"""The rules of docs/system-design.md that hold for every table and every route."""

import importlib
import pkgutil
from collections.abc import Iterator
from typing import Any

from fastapi import APIRouter
from fastapi.dependencies.models import Dependant
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient
from sqlalchemy import Engine

import app
from app import db
from tests.test_materials import png, upload

# These create a row without an Idempotency-Key, and why sending them twice is safe.
CREATES_WITHOUT_A_KEY = {
    # The generation is gone once confirmed, so a second request gets a 404.
    "/api/generations/{generation_id}/confirm",
}


def routes() -> list[APIRoute]:
    """The routes of every module of the app that has a router."""
    modules = [
        importlib.import_module(f"app.{each.name}") for each in pkgutil.iter_modules(app.__path__)
    ]
    found = [
        route
        for module in modules
        for route in getattr(module, "router", APIRouter()).routes
        if isinstance(route, APIRoute)
    ]
    assert len(found) > 30
    return found


def calls(dependant: Dependant) -> Iterator[Any]:
    yield dependant.call
    for each in dependant.dependencies:
        yield from calls(each)


def test_every_connection_enforces_foreign_keys_and_waits_for_the_writer(engine: Engine) -> None:
    with engine.connect() as connection:
        pragma = {
            name: connection.exec_driver_sql(f"PRAGMA {name}").scalar()
            for name in ("foreign_keys", "journal_mode", "busy_timeout")
        }
    assert pragma == {"foreign_keys": 1, "journal_mode": "wal", "busy_timeout": 5000}


def test_an_id_is_never_given_out_twice() -> None:
    reusable = [
        table.name
        for table in db.Base.metadata.tables.values()
        if "id" in table.primary_key.columns
        and not table.dialect_options["sqlite"]["autoincrement"]
    ]
    assert reusable == []


def test_a_route_that_changes_data_runs_in_one_write_transaction() -> None:
    wrong = []
    for route in routes():
        used = set(calls(route.dependant))
        writes = route.methods != {"GET"}
        if db.read_db in used and writes or db.write_db in used and not writes:
            wrong.append(route.path)
    assert wrong == []


def test_a_post_that_creates_takes_an_idempotency_key() -> None:
    without = {
        route.path
        for route in routes()
        if route.methods == {"POST"}
        and route.status_code == 201
        and "Idempotency-Key" not in {each.alias for each in route.dependant.header_params}
    }
    assert without == CREATES_WITHOUT_A_KEY


def test_a_number_too_long_for_the_database_is_refused_and_not_a_server_error(
    teacher: TestClient, student: int
) -> None:
    huge = 10**20
    responses = [
        teacher.get(f"/api/configurations/{huge}"),
        teacher.get(f"/api/materials/{huge}"),
        teacher.get(f"/api/students/{huge}/game-flow"),
        teacher.get(f"/api/generations/{huge}/file"),
        teacher.get(f"/api/materials?page={huge}"),
        teacher.delete(f"/api/tags/{huge}"),
        teacher.patch(f"/api/students/{huge}", json={"display_name": "小華"}),
        upload(teacher, png(), tag_id=huge),
    ]
    for response in responses:
        assert (response.status_code, response.json()["code"]) == (422, "validation_error")
    # The write transaction of the refused requests was given back.
    renamed = teacher.patch(f"/api/students/{student}", json={"display_name": "小華"})
    assert renamed.status_code == 200
