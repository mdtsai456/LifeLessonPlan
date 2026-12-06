import tomllib
from pathlib import Path
from typing import Any

CONFIG: dict[str, Any] = tomllib.loads(
    (Path(__file__).resolve().parents[1] / "config.toml").read_text(encoding="utf-8")
)
