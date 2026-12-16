import asyncio
import logging
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from sqlalchemy import Engine
from starlette.datastructures import Headers
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app import (
    auth,
    configurations,
    db,
    game_flows,
    generations,
    materials,
    students,
    tags,
    tasks,
    unity,
)
from app.config import CONFIG
from app.errors import ApiError, error_response, handle_api_error, handle_validation_error
from app.fal import Fal, Generator
from app.storage import Storage, make_backup_storage, make_storage

log = logging.getLogger("uvicorn.error")

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"
REQUEST_MAX_BYTES: int = CONFIG["limits"]["request_max_bytes"]
UPLOAD_REQUEST_MAX_BYTES: int = CONFIG["limits"]["upload_request_max_bytes"]


class BodyLimit:
    """Refuses a request body over its limit without reading the rest of it.

    The body is read before the route runs, so before anyone is asked to log in: without this
    anybody could fill the memory, or the disk an upload is spooled to.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        upload = scope["method"] == "POST" and scope["path"] == "/api/materials"
        limit = UPLOAD_REQUEST_MAX_BYTES if upload else REQUEST_MAX_BYTES
        too_large = error_response(413, "request_too_large", "請求內容太大")
        declared = Headers(scope=scope).get("content-length", "")
        if declared.isascii() and declared.isdigit() and int(declared) > limit:
            await too_large(scope, receive, send)
            return

        # A body need not say its size, so what arrives is counted as well.
        received = 0
        refused = False

        async def counted() -> Message:
            nonlocal received, refused
            if refused:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    # Answered here, and the app is told the client has gone: it stops reading.
                    refused = True
                    await too_large(scope, receive, send)
                    return {"type": "http.disconnect"}
            return message

        async def unless_refused(message: Message) -> None:
            # Whatever the app says after that has nowhere to go.
            if not refused:
                await send(message)

        await self.app(scope, counted, unless_refused)


def create_app(
    web_dist: Path = WEB_DIST,
    engine: Engine | None = None,
    storage: Storage | None = None,
    generator: Generator | None = None,
) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        # Cleanup and backup run in this process for as long as the server is up.
        background = asyncio.create_task(
            tasks.loop(app.state.engine, app.state.storage, make_backup_storage())
        )
        generating = asyncio.create_task(
            generations.loop(app.state.engine, app.state.storage, app.state.generator)
        )
        yield
        background.cancel()
        generating.cancel()

    app = FastAPI(title="LifeLessonPlan", lifespan=lifespan)
    app.state.engine = engine or db.make_engine()
    app.state.storage = storage or make_storage()
    app.state.generator = generator or Fal()
    app.state.unity_limiter = unity.RateLimiter()
    app.state.login_limiter = unity.RateLimiter()
    app.state.lockouts = auth.Lockouts()
    app.add_exception_handler(ApiError, handle_api_error)

    @app.exception_handler(unity.RateLimited)
    async def rate_limited(_: Request, error: unity.RateLimited) -> JSONResponse:
        response = error_response(error.status, error.code, error.message)
        response.headers["Retry-After"] = str(error.retry_after)
        return response

    app.add_exception_handler(RequestValidationError, handle_validation_error)

    @app.exception_handler(OverflowError)
    async def number_too_large(request: Request, error: OverflowError) -> JSONResponse:
        # SQLite holds 64-bit integers and the driver refuses a longer one, wherever the
        # request carried it: an ID in the address, or a number in the query or the body.
        log.warning("Number out of range in %s %s", request.method, request.url.path)
        return error_response(422, "validation_error", "請求內容不合規則：數字超出範圍")

    @app.middleware("http")
    async def require_csrf_header(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # A cross-site form cannot set a custom header, so its presence shows
        # the request came from our own frontend.
        if (
            request.url.path.startswith("/api/")
            and request.method not in ("GET", "HEAD", "OPTIONS")
            and request.headers.get("X-CSRF-Protection") != "1"
        ):
            return error_response(403, "csrf_header_missing", "缺少 X-CSRF-Protection 標頭")
        return await call_next(request)

    # Added last, so it is outermost: nothing else reads the body first.
    app.add_middleware(BodyLimit)

    app.include_router(auth.router)
    app.include_router(students.router)
    app.include_router(tags.router)
    app.include_router(materials.router)
    app.include_router(generations.router)
    app.include_router(configurations.router)
    app.include_router(game_flows.router)
    app.include_router(unity.router)

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/{path:path}", include_in_schema=False)
    def unknown_api(path: str) -> None:
        raise ApiError(404, "not_found", "找不到這個位址")

    if web_dist.is_dir():
        root = web_dist.resolve()

        @app.get("/{path:path}", include_in_schema=False)
        def web(path: str) -> FileResponse:
            # Serve built files; any other path gets index.html for client-side routing.
            file = (root / path).resolve()
            if file.is_file() and file.is_relative_to(root):
                return FileResponse(file)
            return FileResponse(root / "index.html")

    return app


app = create_app()
