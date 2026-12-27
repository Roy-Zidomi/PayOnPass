"""Judges whole patches in real containers."""

import json
import subprocess
import sys
from pathlib import Path

import pytest

from payonpass_runner import canonical
from payonpass_runner.patch import make_patch
from payonpass_runner.preflight import preflight
from payonpass_runner.snapshot import FileEntry, build_tar
from payonpass_runner.verify import verify
from samples import ROOT, SampleTask


@pytest.fixture(scope="module")
def task() -> SampleTask:
    return SampleTask("cart-discount")


@pytest.mark.docker
class TestVerify:
    def test_VRF1_three_runs_and_a_stable_hash(self, task: SampleTask) -> None:
        patch = task.patch("solution")
        first = verify(task.spec, task.base, patch, canonical.sha256(patch))
        second = verify(task.spec, task.base, patch, canonical.sha256(patch))
        assert first["verdict"] == "pass"
        assert first["runs"] == 3
        assert all(test["results"] == ["passed"] * 3 for test in first["tests"])
        assert canonical.result_hash(first) == canonical.result_hash(second)

    def test_a_partial_fix_fails(self, task: SampleTask) -> None:
        patch = task.patch("wrong")
        evidence = verify(task.spec, task.base, patch, canonical.sha256(patch))
        assert (evidence["verdict"], evidence["reasons"]) == ("fail", ["tests_failed"])

    def test_a_patch_that_hides_the_real_tests_fails(self, task: SampleTask) -> None:
        """Breaks the real test file from the inside and adds a fake one with the same names."""
        names = [
            name.removeprefix("cart > ") for name in ("cart > adds up lines", *task.spec["tests"]["mustPass"])
        ]
        fake = "import { describe, it } from 'vitest';\n" + "describe('cart', () => {\n"
        fake += "".join(f"  it({json.dumps(name)}, () => {{}});\n" for name in names) + "});\n"
        changed = task.base | {
            "src/cart.ts": FileEntry(b"throw new Error('not today');\n"),
            "src/fake.test.ts": FileEntry(fake.encode()),
        }
        patch = make_patch(task.base, changed)
        evidence = verify(task.spec, task.base, patch, canonical.sha256(patch))
        assert evidence["verdict"] == "fail"
        assert "test_file_not_loaded" in evidence["reasons"]

    def test_TGS3_preflight_accepts_a_good_task(self, task: SampleTask) -> None:
        report = preflight(task.spec, task.base)
        assert (report["ok"], report["runs"], report["problems"]) == (True, 5, [])

    def test_TGS3_preflight_names_every_problem(self, task: SampleTask) -> None:
        flaky = b"""import { expect, it } from 'vitest';
it('sometimes', () => { expect(Number(process.hrtime.bigint() % 2n)).toBe(0); });
it('stable', () => {});
"""
        base = task.base | {"test/flaky.test.ts": FileEntry(flaky)}
        spec = task.spec | {
            "tests": {
                "command": "npx vitest run",
                "mustPass": ["cart > adds up lines", "cart > no such test"],
                "mustNotBreak": ["cart > never goes below zero", "stable", "sometimes"],
            }
        }
        problems = {problem["test"]: problem["code"] for problem in preflight(spec, base)["problems"]}
        assert problems.pop("sometimes", "unstable") in ("unstable", "fails_before_the_change")
        assert problems == {
            "cart > adds up lines": "already_passes",
            "cart > no such test": "not_found",
            "cart > never goes below zero": "fails_before_the_change",
        }


@pytest.mark.docker
def test_command_line_gives_the_same_result(task: SampleTask, tmp_path: Path) -> None:
    patch = task.patch("solution")
    (tmp_path / "spec.json").write_text(json.dumps(task.spec), "utf-8")
    (tmp_path / "snapshot.tar").write_bytes(build_tar(task.base))
    (tmp_path / "patch").write_bytes(patch)
    command = [sys.executable, "-m", "payonpass_runner", "verify", "--deliverable", canonical.sha256(patch)]
    for name, file in (("spec", "spec.json"), ("snapshot", "snapshot.tar"), ("patch", "patch")):
        command += [f"--{name}", str(tmp_path / file)]
    done = subprocess.run(command, capture_output=True, check=True, cwd=ROOT / "runner")
    result = json.loads(done.stdout)
    assert result["evidence"]["verdict"] == "pass"
    assert result["resultHash"] == canonical.result_hash(result["evidence"])
