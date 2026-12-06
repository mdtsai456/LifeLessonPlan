from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse

WEB_DIST = Path(__file__).resolve().parents[2] / "web" / "dist"


def create_app(web_dist: Path = WEB_DIST) -> FastAPI:
    app = FastAPI(title="LifeLessonPlan")

    @app.get("/api/health")
    def health() -> dict[str, str]:
        return {"status": "ok"}

    @app.get("/api/{path:path}", include_in_schema=False)
    def unknown_api(path: str) -> None:
        raise HTTPException(status_code=404)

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
