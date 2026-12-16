import json
from typing import Any


def loaded(content: str) -> dict[str, Any]:
    """A configuration's stored content, every line of dialogue with who says it.

    A line saved before lines had a speaker is a plain string; the teacher says it.
    """
    stored: dict[str, Any] = json.loads(content)
    for name in ("opening_dialogue", "ending_dialogue"):
        stored[name] = [
            line if isinstance(line, dict) else {"speaker": "teacher", "text": line}
            for line in stored[name]
        ]
    return stored
