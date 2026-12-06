from collections.abc import Sequence
from typing import Any

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(
        self, status: int, code: str, message: str, details: list[dict[str, str]] | None = None
    ) -> None:
        self.status = status
        self.code = code
        self.message = message
        self.details = details


def error_response(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse({"code": code, "message": message}, status_code=status)


async def handle_api_error(_: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, ApiError)
    body: dict[str, Any] = {"code": error.code, "message": error.message}
    if error.details is not None:
        body["details"] = error.details
    return JSONResponse(body, status_code=error.status)


def validation_details(errors: Sequence[Any], skip: int = 0) -> list[dict[str, str]]:
    """Pydantic's errors in the shape of our `details`; `skip` drops leading path parts."""
    return [
        {
            "code": item["type"],
            "message": item["msg"],
            "field": ".".join(str(part) for part in item["loc"][skip:]),
        }
        for item in errors
    ]


async def handle_validation_error(_: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, RequestValidationError)
    details = validation_details(error.errors(), skip=1)
    return JSONResponse(
        {"code": "validation_error", "message": "請求內容不合規則", "details": details},
        status_code=422,
    )
