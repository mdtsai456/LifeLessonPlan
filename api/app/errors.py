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


# Pydantic's wording for a limit, by error type. The limit itself is in the error's context.
LIMIT_WORDING = {
    "missing": "必填",
    "extra_forbidden": "不是這裡可以有的欄位",
    "string_too_long": "最多 {max_length} 個字",
    "string_too_short": "至少 {min_length} 個字",
    "too_long": "最多 {max_length} 項",
    "too_short": "至少 {min_length} 項",
    "greater_than": "要大於 {gt:g}",
    "greater_than_equal": "不能小於 {ge:g}",
    "less_than": "要小於 {lt:g}",
    "less_than_equal": "不能大於 {le:g}",
}


def broken_rule(errors: Sequence[Any], skip: int = 0, prefix: str = "") -> str:
    """The first broken rule in words a teacher can act on: which field, and which limit."""
    first = errors[0]
    if first["type"] == "value_error":
        # One of our own rules; its message is already written for the teacher.
        return str(first["ctx"]["error"])
    field = prefix + ".".join(str(part) for part in first["loc"][skip:])
    wording = LIMIT_WORDING.get(first["type"])
    said = wording.format(**first.get("ctx", {})) if wording else str(first["msg"])
    return f"{field} {said}"


async def handle_validation_error(_: Request, error: Exception) -> JSONResponse:
    assert isinstance(error, RequestValidationError)
    details = validation_details(error.errors(), skip=1)
    message = f"請求內容不合規則：{broken_rule(error.errors(), skip=1)}"
    return JSONResponse(
        {"code": "validation_error", "message": message, "details": details},
        status_code=422,
    )
