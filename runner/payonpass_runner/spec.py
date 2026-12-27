"""Validation of task specifications.

A verifier reads the specification from an untrusted API. The hash proves that it is the one the client put
on-chain, and this module proves that it is one the runner can execute safely.
"""

import json
from functools import lru_cache
from pathlib import Path
from typing import Any

from jsonschema import Draft202012Validator

from .errors import SpecError

SCHEMA_DIR = Path(__file__).resolve().parents[2] / "packages" / "shared" / "schema"

type Spec = dict[str, Any]


@lru_cache(maxsize=4)
def _validator(name: str) -> Draft202012Validator:
    schema = json.loads((SCHEMA_DIR / f"{name}.schema.json").read_text(encoding="utf-8"))
    return Draft202012Validator(schema)


def validate_spec(data: Any) -> Spec:
    errors = sorted(_validator("task-spec").iter_errors(data), key=lambda e: list(map(str, e.path)))
    if errors:
        first = errors[0]
        where = ".".join(map(str, first.path)) or "specification"
        raise SpecError(f"{where}: {first.message[:300]}")
    # `$` in a Python pattern also matches before a final newline, unlike in JavaScript. No field except the
    # description has a use for control characters, so they are refused everywhere else.
    for where, text in _strings(data):
        allowed = "\n\t" if where == "description" else ""
        if any(ord(char) < 0x20 and char not in allowed for char in text):
            raise SpecError(f"{where}: control characters are not allowed")
    return dict(data)


def validate_evidence(data: Any) -> dict[str, Any]:
    error = next(iter(_validator("evidence").iter_errors(data)), None)
    if error:
        raise ValueError(f"evidence {'.'.join(map(str, error.path))}: {error.message[:300]}")
    return dict(data)


def _strings(value: Any, where: str = "") -> list[tuple[str, str]]:
    if isinstance(value, str):
        return [(where, value)]
    if isinstance(value, list):
        return [found for i, item in enumerate(value) for found in _strings(item, f"{where}.{i}".strip("."))]
    if isinstance(value, dict):
        return [found for key, item in value.items() for found in _strings(item, f"{where}.{key}".strip("."))]
    return []
