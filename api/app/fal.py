"""The fal.ai queue API: submit a request, ask how it is doing, fetch its result.

The keys and the model ids come from environment variables and are never logged or returned.
Pictures and models are paid for with separate keys; every call names the one it uses.
"""

import os
from dataclasses import dataclass
from typing import Any, Protocol

import httpx

from app.config import CONFIG

QUEUE = "https://queue.fal.run"
IMAGE_KEY = "FAL_IMAGE_API_KEY"
MODEL_KEY = "FAL_MODEL_API_KEY"
# Each kind of generation has three tiers, cheapest first: a result outside the asset
# specification is tried again one step up. The defaults are in config.toml; the environment
# variable <KIND>_<TIER>_MODEL overrides the default at the same position.
TIERS = ("CHEAPEST", "CHEAPER", "CHEAP")


class GenerationFailed(Exception):
    """The provider refused the request or could not produce a result."""


@dataclass
class Submitted:
    status_url: str
    response_url: str


class Generator(Protocol):
    def models(self) -> list[str]:
        """The image-to-model ids, cheapest first. Empty when there is no API key."""
        ...

    def image_models(self) -> list[str]:
        """The text-to-image ids, cheapest first. Empty when there is no key for pictures."""
        ...

    def edit_models(self) -> list[str]:
        """The image-to-image ids, cheapest first. Empty when there is no key for pictures."""
        ...

    def submit(self, key: str, model: str, arguments: dict[str, Any]) -> Submitted: ...
    def finished(self, key: str, status_url: str) -> bool: ...
    def result(self, key: str, response_url: str) -> dict[str, Any]: ...
    def download(self, url: str, max_bytes: int) -> bytes: ...


class Fal:
    def __init__(self) -> None:
        self.http = httpx.Client(timeout=30)

    def tiers(self, key: str, kind: str) -> list[str]:
        if not os.environ.get(key):
            return []
        defaults: list[str] = CONFIG["generation"][f"{kind}_models"]
        chosen = [
            os.environ.get(f"{kind.upper()}_{tier}_MODEL") or default
            for tier, default in zip(TIERS, defaults, strict=True)
        ]
        return [model for model in chosen if model]

    def models(self) -> list[str]:
        return self.tiers(MODEL_KEY, "image_to_model")

    def image_models(self) -> list[str]:
        return self.tiers(IMAGE_KEY, "text_to_image")

    def edit_models(self) -> list[str]:
        return self.tiers(IMAGE_KEY, "image_to_image")

    def call(self, key: str, method: str, url: str, **options: Any) -> dict[str, Any]:
        # A key pasted with a space or a line break around it is not a legal header value.
        secret = os.environ[key].strip()
        headers = {"Authorization": f"Key {secret}"}
        try:
            response = self.http.request(method, url, headers=headers, **options)
        except httpx.HTTPError as error:
            raise GenerationFailed(f"cannot reach the provider: {type(error).__name__}") from None
        if response.status_code >= 400:
            # This text is logged. A provider that repeats the key back must not put it there.
            said = response.text.replace(secret, "[key]")[:500]
            raise GenerationFailed(f"provider answered {response.status_code}: {said}")
        try:
            body = response.json()
        except ValueError:
            body = None
        if not isinstance(body, dict):
            raise GenerationFailed(f"provider answered {response.status_code}, not a JSON object")
        return body

    def submit(self, key: str, model: str, arguments: dict[str, Any]) -> Submitted:
        body = self.call(key, "POST", f"{QUEUE}/{model}", json=arguments)
        # The provider says to use the URLs it returns and not to build them.
        return Submitted(given(body, "status_url"), given(body, "response_url"))

    def finished(self, key: str, status_url: str) -> bool:
        return given(self.call(key, "GET", status_url), "status") == "COMPLETED"

    def result(self, key: str, response_url: str) -> dict[str, Any]:
        return self.call(key, "GET", response_url)

    def download(self, url: str, max_bytes: int) -> bytes:
        try:
            with self.http.stream("GET", url) as response:
                response.raise_for_status()
                data = b""
                for part in response.iter_bytes():
                    data += part
                    if len(data) > max_bytes:
                        raise GenerationFailed(f"the result is larger than {max_bytes} bytes")
                return data
        except httpx.HTTPError as error:
            raise GenerationFailed(f"cannot download the result: {type(error).__name__}") from None


def given(body: dict[str, Any], field: str) -> str:
    """A field every answer of the queue has; one without it is no answer to go on with."""
    if field not in body:
        raise GenerationFailed(f"no {field} in the provider's answer: {sorted(body)}")
    return str(body[field])


def model_url(result: dict[str, Any]) -> str:
    """Where the GLB file is. Models name the field differently, so any .glb file counts."""
    for value in result.values():
        if isinstance(value, dict) and str(value.get("url", "")).split("?")[0].endswith(".glb"):
            return str(value["url"])
    raise GenerationFailed(f"no GLB file in the result: {sorted(result)}")


def image_url(result: dict[str, Any]) -> str:
    """Where the generated picture is."""
    try:
        return str(result["images"][0]["url"])
    except (KeyError, IndexError, TypeError):
        raise GenerationFailed(f"no picture in the result: {sorted(result)}") from None
