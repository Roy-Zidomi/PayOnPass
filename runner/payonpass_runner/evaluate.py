"""Turns test runs into the per-test results that verdicts and evidence are made of."""

import re
from collections.abc import Sequence
from functools import lru_cache
from typing import Literal, TypedDict

from .execute import TestRun
from .spec import Spec

Role = Literal["mustPass", "mustNotBreak"]
ROLES: tuple[Role, ...] = ("mustPass", "mustNotBreak")


class CheckedTest(TypedDict):
    name: str
    role: Role
    results: list[str]


@lru_cache(maxsize=512)
def _compile(pattern: str) -> re.Pattern[str]:
    return re.compile(".*".join(map(re.escape, pattern.split("*"))), re.DOTALL)


def matches(name: str, pattern: str) -> bool:
    """``*`` stands for any run of characters, everything else is literal."""
    return _compile(pattern).fullmatch(name) is not None


def check_tests(spec: Spec, runs: Sequence[TestRun]) -> list[CheckedTest]:
    """One entry per required test, in an order that depends only on the names.

    A pattern that matches nothing at all is listed under its own text, as ``missing``.
    """
    checked: list[CheckedTest] = []
    seen: set[str] = set()
    names = sorted({name for run in runs for name in run.statuses})
    for role in ROLES:
        entries: dict[str, list[str]] = {}
        for pattern in spec["tests"][role]:
            found = [name for name in names if matches(name, pattern)]
            for name in found:
                entries[name] = [run.statuses.get(name, "missing") for run in runs]
            if not found:
                entries[pattern] = ["missing"] * len(runs)
        for name in sorted(entries.keys() - seen):
            checked.append({"name": name, "role": role, "results": entries[name]})
        seen |= entries.keys()
    return checked
