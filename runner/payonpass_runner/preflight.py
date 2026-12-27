"""Checks a task before it can be posted (TGS-3)."""

from collections.abc import Mapping
from typing import Any

from .evaluate import CheckedTest, check_tests
from .execute import Environment
from .snapshot import FileEntry
from .spec import Spec

PREFLIGHT_RUNS = 5


def preflight(spec: Spec, base: Mapping[str, FileEntry]) -> dict[str, Any]:
    """Every target test must fail at the base commit, and every other required test must pass every time."""
    environment = Environment(spec, base)
    runs = [environment.run_tests(dict(base)) for _ in range(PREFLIGHT_RUNS)]
    tests = check_tests(spec, runs)
    problems = [problem for test in tests if (problem := _problem(test))]
    if any(run.timed_out for run in runs):
        problems.append({"code": "timed_out", "test": None})
    if any(run.broken_files for run in runs):
        problems.append({"code": "test_file_not_loaded", "test": None})
    return {"ok": not problems, "runs": len(runs), "tests": tests, "problems": problems}


def discover(spec: Spec, base: Mapping[str, FileEntry]) -> dict[str, Any]:
    """Runs the tests once and lists them, so that a client can pick targets from real names."""
    run = Environment(spec, base).run_tests(dict(base))
    return {
        "tests": [{"name": name, "status": status} for name, status in sorted(run.statuses.items())],
        "brokenFiles": run.broken_files,
        "hasReport": run.has_report,
        "timedOut": run.timed_out,
        "log": "" if run.has_report else run.log[-4000:],
    }


def _problem(test: CheckedTest) -> dict[str, str | None] | None:
    results = set(test["results"])
    if results == {"missing"}:
        code = "not_found"
    elif len(results) > 1:
        code = "unstable"
    elif test["role"] == "mustPass":
        code = "already_passes" if results == {"passed"} else "skipped" if results == {"skipped"} else ""
    else:
        code = "" if results == {"passed"} else "fails_before_the_change"
    return {"code": code, "test": test["name"]} if code else None
