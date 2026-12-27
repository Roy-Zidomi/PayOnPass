"""Runs the test command of a task and reads the report."""

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from . import dependencies, sandbox
from .sandbox import Completed, Limits, SandboxStartError
from .snapshot import FileEntry, Tree, build_tar
from .spec import Spec

SEPARATOR = " > "
MAX_TESTS = 20_000
_REPORT_FLAGS = ("--reporter=json", f"--outputFile={sandbox.REPORT}")


@dataclass(frozen=True, slots=True)
class TestRun:
    """What one run of the test command reported.

    ``statuses`` maps ``suite > test`` to passed, failed or skipped.

    ``broken_files`` is true when a test file could not be loaded. Its tests are then absent, and a test with
    the same name elsewhere may not be the real one, so such a run never counts as passed.
    """

    statuses: dict[str, str] = field(default_factory=dict)
    messages: dict[str, str] = field(default_factory=dict)
    broken_files: bool = False
    has_report: bool = False
    timed_out: bool = False
    log: str = ""

    __test__ = False  # Keeps pytest from collecting this class.


class Environment:
    """A prepared image and dependency volume. Creating it may use the network, running code never does."""

    def __init__(self, spec: Spec, base: Mapping[str, FileEntry]) -> None:
        settings = spec["environment"]
        self.image = f"{settings['image']}@{settings['imageDigest']}"
        self.limits = Limits(settings["timeoutSeconds"], settings["cpu"], settings["memoryMb"])
        self.test_command = [*spec["tests"]["command"].split(" "), *_REPORT_FLAGS]
        self._manifest, self._lock = dependencies.check_lockfile(base)
        sandbox.ensure_image(self.image)
        self._volume = dependencies.volume_name(self.image, self._manifest, self._lock)

    def run(self, tree: Tree, command: Sequence[str], limits: Limits | None = None) -> Completed:
        """Runs any command on a copy of the files. Changes the command makes are thrown away."""
        workspace = build_tar(tree)
        limits = limits or self.limits
        try:
            return sandbox.run_in_sandbox(self.image, self._volume, workspace, command, limits)
        except SandboxStartError as error:
            # Usually the volume is new or half filled. If Docker itself has a problem, installing fails too.
            if error.code == sandbox.BAD_WORKSPACE:
                raise
        dependencies.install(self.image, self._manifest, self._lock)
        return sandbox.run_in_sandbox(self.image, self._volume, workspace, command, limits)

    def run_tests(self, tree: Tree) -> TestRun:
        return read_report(self.run(tree, self.test_command))


def read_report(done: Completed) -> TestRun:
    """Reads a Vitest JSON report. The code under test can write to it, so nothing in it is trusted."""
    try:
        report: Any = json.loads(done.report)
        files = [dict(file) for file in report["testResults"]]
        cases = [(file, [dict(case) for case in file["assertionResults"]]) for file in files]
        if sum(len(results) for _, results in cases) > MAX_TESTS:
            raise ValueError("too many tests")
        run = TestRun(has_report=True, timed_out=done.timed_out, log=done.log)
        broken = done.exit_code is None
        for file, results in cases:
            broken = broken or (file.get("status") != "passed" and not results)
            for case in results:
                titles = [str(title) for title in (*case["ancestorTitles"], case["title"]) if title]
                # JSON can carry half a surrogate pair, which has no UTF-8 form and could not be hashed.
                name = SEPARATOR.join(titles).encode("utf-8", "replace").decode("utf-8")
                status = {"passed": "passed", "failed": "failed"}.get(case["status"], "skipped")
                # Two tests may share a name. The name only counts as passed if all of them pass.
                if run.statuses.get(name, "passed") == "passed":
                    run.statuses[name] = status
                if status == "failed":
                    run.messages[name] = "\n".join(map(str, case.get("failureMessages") or []))[:4000]
    except (ValueError, KeyError, TypeError, AttributeError, RecursionError):
        return TestRun(timed_out=done.timed_out, log=done.log)
    return TestRun(run.statuses, run.messages, broken, True, done.timed_out, done.log)
