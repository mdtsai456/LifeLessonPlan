"""The contract files in docs/ stay valid and agree with their examples."""

import json
import tomllib
from pathlib import Path
from typing import Any

import pytest
import yaml
from jsonschema import Draft202012Validator
from openapi_spec_validator import validate
from openapi_spec_validator.readers import read_from_filename

DOCS = Path(__file__).resolve().parents[2] / "docs"
SCHEMAS = DOCS / "schemas"


def load(path: Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8"))


def validator(name: str) -> Draft202012Validator:
    schema = load(SCHEMAS / f"{name}.schema.json")
    Draft202012Validator.check_schema(schema)
    return Draft202012Validator(schema)


def test_openapi_file_is_valid() -> None:
    spec, base_uri = read_from_filename(str(DOCS / "openapi.yaml"))
    validate(spec, base_uri=base_uri)


@pytest.mark.parametrize(
    "name",
    [
        "memory-match",
        "decision-parkour",
        "sort-arena",
        "pair-vacuum",
        "market-shopping",
        "game-flow",
    ],
)
def test_schema_accepts_valid_example_and_rejects_invalid_one(name: str) -> None:
    schema = validator(name)
    schema.validate(load(SCHEMAS / "examples" / f"{name}.valid.json"))
    assert not schema.is_valid(load(SCHEMAS / "examples" / f"{name}.invalid.json"))


def test_unity_game_flow_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-flow.json")
    configurations = example.pop("configurations")
    validator("game-flow").validate(example)
    used = {node["configuration_id"] for node in example["nodes"] if node["type"] == "game"}
    assert {c["configuration_id"] for c in configurations} == used


def test_unity_configuration_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-configuration-memory-match.json")
    settings = example["settings"]
    validator("memory-match").validate(settings)
    used = set(settings["pair_material_ids"]) | set(settings["distractor_material_ids"])
    assert {m["material_id"] for m in example["materials"]} == used
    for material in example["materials"]:
        assert set(material) == {
            "material_id",
            "type",
            "name",
            "url",
            "size_bytes",
            "tag_id",
            "tag_name",
        }


def test_unity_decision_parkour_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-configuration-decision-parkour.json")
    settings = example["settings"]
    validator("decision-parkour").validate(settings)
    used = {
        material_id
        for question in settings["questions"]
        for material_id in (question["correct_material_id"], *question["distractor_material_ids"])
    }
    assert {m["material_id"] for m in example["materials"]} == used
    assert {m["type"] for m in example["materials"]} == {"model"}


def test_unity_sort_arena_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-configuration-sort-arena.json")
    settings = example["settings"]
    validator("sort-arena").validate(settings)
    used = {m for category in settings["categories"] for m in category["material_ids"]}
    assert {m["material_id"] for m in example["materials"]} == used
    assert {m["type"] for m in example["materials"]} == {"model"}


def test_unity_pair_vacuum_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-configuration-pair-vacuum.json")
    settings = example["settings"]
    validator("pair-vacuum").validate(settings)
    used = set(settings["pair_material_ids"]) | set(settings["distractor_material_ids"])
    assert {m["material_id"] for m in example["materials"]} == used
    assert {m["type"] for m in example["materials"]} == {"model"}


def test_unity_market_shopping_example_matches_the_schema() -> None:
    example = load(DOCS / "examples" / "unity-game-configuration-market-shopping.json")
    settings = example["settings"]
    validator("market-shopping").validate(settings)
    used = {slot["material_id"] for slot in settings["slots"]}
    assert {m["material_id"] for m in example["materials"]} == used
    tags = {m["tag_id"] for m in example["materials"]}
    assert {c["tag_id"] for c in settings["conditions"] if c["tag_id"] is not None} <= tags


def test_every_error_code_is_documented() -> None:
    spec = yaml.safe_load((DOCS / "openapi.yaml").read_text(encoding="utf-8"))
    error_code = spec["components"]["schemas"]["ErrorCode"]
    for code in error_code["enum"]:
        assert f"`{code}`" in error_code["description"]


def test_config_file_parses_and_has_the_agreed_values() -> None:
    config = tomllib.loads((DOCS.parent / "api" / "config.toml").read_text(encoding="utf-8"))
    assert config["students"]["max_per_teacher"] == 40
    assert sum(area["slots"] for area in config["market_shopping"]["areas"]) == 39


def test_openapi_references_to_other_files_resolve() -> None:
    spec = yaml.safe_load((DOCS / "openapi.yaml").read_text(encoding="utf-8"))

    def external_refs(node: Any) -> list[str]:
        if isinstance(node, dict):
            found = [v for k, v in node.items() if k == "$ref" and not v.startswith("#")]
            return found + [ref for value in node.values() for ref in external_refs(value)]
        if isinstance(node, list):
            return [ref for item in node for ref in external_refs(item)]
        return []

    refs = external_refs(spec)
    assert refs
    for ref in refs:
        file, _, pointer = ref.partition("#")
        target = load(DOCS / file)
        for part in pointer.strip("/").split("/") if pointer else []:
            assert part in target, ref
            target = target[part]
