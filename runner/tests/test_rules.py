"""Hashing, specification checks and the rules that turn test runs into a verdict."""

import json
from copy import deepcopy
from typing import Any

import pytest

from payonpass_runner import canonical
from payonpass_runner.errors import SpecError
from payonpass_runner.evaluate import check_tests
from payonpass_runner.execute import MAX_TESTS, TestRun, read_report
from payonpass_runner.sandbox import Completed
from payonpass_runner.spec import validate_spec
from payonpass_runner.verify import failure_reasons, verify
from samples import ROOT, SampleTask

CASES = json.loads((ROOT / "packages/shared/vectors/canonical.json").read_text("utf-8"))["cases"]


@pytest.mark.parametrize("case", CASES, ids=range(len(CASES)))
def test_TGS2_hashes_match_typescript(case: dict[str, Any]) -> None:
    data = canonical.canonical_json(case["value"])
    assert data.decode() == case["canonical"]
    assert canonical.keccak256(data) == case["keccak256"]
    assert canonical.sha256(data) == case["sha256"]


def test_key_order_does_not_change_the_hash(cart: SampleTask) -> None:
    shuffled = dict(reversed(cart.spec.items()))
    assert canonical.spec_hash(shuffled) == canonical.spec_hash(cart.spec)


@pytest.mark.parametrize(
    ("path", "value"),
    [
        (("repo", "url"), "https://gitlab.com/a/b"),
        (("repo", "url"), "https://github.com/a/b\n"),
        (("repo", "baseCommit"), "main"),
        (("repo", "subdir"), "../other"),
        (("repo", "subdir"), "a//b"),
        (("environment", "image"), "docker.io/evil/node"),
        (("environment", "network"), True),
        (("environment", "timeoutSeconds"), 3600),
        (("tests", "command"), "npx vitest run; curl evil.test"),
        (("tests", "command"), "npx  vitest"),
        (("tests", "mustPass"), []),
        (("tests", "mustPass"), ["a\u0000b"]),
        (("constraints", "protectedPaths"), ["/etc"]),
        (("schemaVersion",), "2.0"),
        (("extra",), 1),
    ],
)
def test_TGS2_bad_specifications_are_refused(cart: SampleTask, path: tuple[str, ...], value: Any) -> None:
    spec = deepcopy(cart.spec)
    target = spec
    for key in path[:-1]:
        target = target[key]
    target[path[-1]] = value
    with pytest.raises(SpecError):
        validate_spec(spec)


def _spec(must_pass: list[str], must_not_break: list[str]) -> dict[str, Any]:
    return {"tests": {"mustPass": must_pass, "mustNotBreak": must_not_break}}


def _run(**statuses: str) -> TestRun:
    return TestRun(
        statuses={name.replace("_", " > "): value for name, value in statuses.items()}, has_report=True
    )


def test_every_required_test_is_listed_once_in_a_fixed_order() -> None:
    runs = [
        _run(a_two="passed", a_one="passed", b_x="passed"),
        _run(b_x="failed", a_one="passed", a_two="passed"),
    ]
    assert check_tests(_spec(["a > two"], ["a > *", "b > x"]), runs) == [
        {"name": "a > two", "role": "mustPass", "results": ["passed", "passed"]},
        {"name": "a > one", "role": "mustNotBreak", "results": ["passed", "passed"]},
        {"name": "b > x", "role": "mustNotBreak", "results": ["passed", "failed"]},
    ]


def test_a_pattern_without_a_match_is_missing_and_fails() -> None:
    runs = [_run(a_one="passed")]
    tests = check_tests(_spec(["a > one"], ["gone > *"]), runs)
    assert tests[1] == {"name": "gone > *", "role": "mustNotBreak", "results": ["missing"]}
    assert failure_reasons(runs, tests) == ["tests_failed"]


def test_a_test_that_disappears_in_one_run_is_inconsistent() -> None:
    runs = [_run(a_one="passed"), _run(a_two="passed")]
    tests = check_tests(_spec(["a > one"], []), runs)
    assert tests[0]["results"] == ["passed", "missing"]
    assert failure_reasons(runs, tests) == ["tests_failed", "tests_inconsistent"]


@pytest.mark.parametrize("status", ["failed", "skipped", "missing"])
def test_only_passed_counts(status: str) -> None:
    runs = [_run(a_one="passed"), _run(a_one=status)]
    assert "tests_failed" in failure_reasons(runs, check_tests(_spec(["a > one"], []), runs))


def _report(*files: tuple[str, list[tuple[list[Any], str]]]) -> bytes:
    results = [
        {
            "status": status,
            "assertionResults": [
                {"ancestorTitles": titles[:-1], "title": titles[-1], "status": outcome}
                for titles, outcome in cases
            ],
        }
        for status, cases in files
    ]
    return json.dumps({"testResults": results}).encode()


def _read(report: bytes, code: int | None = 0) -> TestRun:
    return read_report(Completed(code, report, "log", timed_out=False))


def test_report_names_join_suites_and_title() -> None:
    run = _read(
        _report(("passed", [(["", "cart", "totals", "adds up"], "passed"), (["cart", "skips"], "pending")]))
    )
    assert run.statuses == {"cart > totals > adds up": "passed", "cart > skips": "skipped"}
    assert not run.broken_files


def test_a_fake_test_with_the_same_name_cannot_hide_a_failure() -> None:
    """A patch may add a test file whose test has the name of the real one."""
    for order in (1, -1):
        cases = [(["cart", "total"], "failed"), (["cart", "total"], "passed")][::order]
        assert _read(_report(("failed", cases))).statuses == {"cart > total": "failed"}


def test_a_test_file_that_cannot_load_fails_the_run() -> None:
    """Otherwise a patch could break the real test file and add a fake one."""
    run = _read(_report(("failed", []), ("passed", [(["cart", "total"], "passed")])))
    assert run.broken_files
    tests = check_tests(_spec(["cart > total"], []), [run])
    assert failure_reasons([run], tests) == ["test_file_not_loaded"]


@pytest.mark.parametrize(
    "report",
    [
        b"",
        b"not json",
        b"[]",
        b'{"testResults": 5}',
        b'{"testResults": [{"assertionResults": [{"status": "passed"}]}]}',
        b'{"testResults": [{"assertionResults": [{"ancestorTitles": 3, "title": "x", "status": "passed"}]}]}',
        b"[" * 100_000,
        _report(("passed", [(["x"], "passed")] * (MAX_TESTS + 1))),
    ],
    ids=["empty", "text", "list", "number", "no title", "bad titles", "deep", "huge"],
)
def test_a_broken_report_counts_as_no_report(report: bytes) -> None:
    run = _read(report)
    assert not run.has_report
    assert run.statuses == {}
    assert "no_test_report" in failure_reasons([run], [])


def test_names_that_are_not_valid_text_can_still_be_hashed() -> None:
    run = _read(_report(("passed", [(["bad \ud800 name"], "passed")])))
    assert canonical.canonical_json(list(run.statuses)) == b'["bad ? name"]'


def test_missing_or_wrong_patch_fails_without_running_anything(cart: SampleTask) -> None:
    deliverable = canonical.sha256(b"what the agent promised")
    for patch in (None, b"something else"):
        evidence = verify(cart.spec, cart.base, patch, deliverable)
        assert (evidence["verdict"], evidence["reasons"]) == ("fail", ["patch_unavailable"])


def test_missing_snapshot_is_nobodys_fault(cart: SampleTask) -> None:
    evidence = verify(cart.spec, None, cart.patch("solution"), canonical.sha256(cart.patch("solution")))
    assert (evidence["verdict"], evidence["reasons"]) == ("invalid", ["snapshot_unavailable"])


def test_size_and_protected_paths_are_checked_before_running(cart: SampleTask) -> None:
    patch = cart.patch("solution")
    small = deepcopy(cart.spec)
    small["constraints"]["maxChangedLines"] = 9
    assert verify(small, cart.base, patch, canonical.sha256(patch))["reasons"] == ["too_many_changed_lines"]
    closed = deepcopy(cart.spec)
    closed["constraints"]["protectedPaths"] = ["src/**"]
    assert verify(closed, cart.base, patch, canonical.sha256(patch))["reasons"] == ["protected_path_touched"]
