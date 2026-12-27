"""Decides what a verifier votes. The rules are in PRD 8.2."""

from collections.abc import Mapping, Sequence
from typing import Any

from . import canonical
from .errors import EnvironmentUnavailable, PatchError, SpecError
from .evaluate import CheckedTest, check_tests
from .execute import Environment, TestRun
from .patch import Patch, apply_patch, parse_patch, protected_files, restore_protected
from .snapshot import FileEntry, Tree
from .spec import Spec, validate_evidence

VERIFY_RUNS = 3

type Evidence = dict[str, Any]


def verify(
    spec: Spec, base: Mapping[str, FileEntry] | None, patch_bytes: bytes | None, deliverable: str
) -> Evidence:
    """``None`` stands for a file that nobody can provide any more."""
    if base is None:
        return _evidence(spec, deliverable, "invalid", ["snapshot_unavailable"])
    if patch_bytes is None or canonical.sha256(patch_bytes) != deliverable:
        return _evidence(spec, deliverable, "fail", ["patch_unavailable"])
    try:
        patch, tree = check_patch(spec, base, patch_bytes)
    except PatchError as error:
        return _evidence(spec, deliverable, "fail", [error.reason])
    try:
        environment = Environment(spec, base)
        runs = [environment.run_tests(tree) for _ in range(VERIFY_RUNS)]
    except EnvironmentUnavailable as error:
        return _evidence(spec, deliverable, "invalid", [error.reason], patch)
    except SpecError:
        # Preflight refuses such a task. If it was posted anyway, that is not the fault of the patch.
        return _evidence(spec, deliverable, "invalid", ["dependencies_unavailable"], patch)
    tests = check_tests(spec, runs)
    reasons = failure_reasons(runs, tests)
    return _evidence(spec, deliverable, "fail" if reasons else "pass", reasons, patch, len(runs), tests)


def check_patch(spec: Spec, base: Mapping[str, FileEntry], patch_bytes: bytes) -> tuple[Patch, Tree]:
    """Applies the patch and puts protected files back. Raises ``PatchError`` when a rule is broken."""
    limits = spec["constraints"]
    patch = parse_patch(patch_bytes)
    touched = protected_files(patch, limits["protectedPaths"])
    if touched:
        raise PatchError("protected_path_touched", f"protected files were changed: {', '.join(touched)}")
    if patch.changed_lines > limits["maxChangedLines"]:
        raise PatchError("too_many_changed_lines", f"{patch.changed_lines} lines changed")
    return patch, restore_protected(base, apply_patch(base, patch), limits["protectedPaths"])


def failure_reasons(runs: Sequence[TestRun], tests: Sequence[CheckedTest]) -> list[str]:
    reasons = set()
    if any(run.timed_out for run in runs):
        reasons.add("run_timed_out")
    if any(not run.has_report for run in runs):
        reasons.add("no_test_report")
    if any(run.broken_files for run in runs):
        reasons.add("test_file_not_loaded")
    if any(result != "passed" for test in tests for result in test["results"]):
        reasons.add("tests_failed")
    if any(len(set(test["results"])) > 1 for test in tests):
        reasons.add("tests_inconsistent")
    return sorted(reasons)


def _evidence(
    spec: Spec,
    deliverable: str,
    verdict: str,
    reasons: list[str],
    patch: Patch | None = None,
    runs: int = 0,
    tests: Sequence[CheckedTest] = (),
) -> Evidence:
    evidence = {
        "schemaVersion": "1.0",
        "specHash": canonical.spec_hash(spec),
        "deliverable": deliverable,
        "verdict": verdict,
        "reasons": reasons,
        "patch": {"changedLines": patch.changed_lines, "files": patch.files} if patch else None,
        "runs": runs,
        "tests": list(tests),
    }
    return validate_evidence(evidence)
