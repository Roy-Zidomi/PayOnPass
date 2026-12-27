"""Sample tasks in examples/tasks.

    python scripts/sample_tasks.py pin <commit>   point every task.json at a commit and record the results
    python scripts/sample_tasks.py check          run every patch again and compare with the recorded results

``check`` is the determinism test of PRD phase 0: every machine must get the same result hashes.
"""

import json
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

from payonpass_runner import canonical
from payonpass_runner.preflight import preflight
from payonpass_runner.snapshot import build_tar, read_tar
from payonpass_runner.source import snapshot_commit
from payonpass_runner.spec import validate_spec
from payonpass_runner.verify import verify

ROOT = Path(__file__).resolve().parents[1]
TASKS = ROOT / "examples" / "tasks"
RESULTS = TASKS / "expected-results.json"
PATCHES = ("solution", "wrong")


def pin(commit: str) -> None:
    results = {}
    for folder in _folders():
        task = json.loads((folder / "task.json").read_text(encoding="utf-8"))
        tree = snapshot_commit(task["repo"]["url"], commit, task["repo"]["subdir"], mirror=ROOT)
        task["repo"] |= {"baseCommit": commit, "snapshotSha256": canonical.sha256(build_tar(tree))[2:]}
        (folder / "task.json").write_text(
            json.dumps(task, indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n"
        )
    with ThreadPoolExecutor(4) as pool:
        for name, problems in pool.map(_preflight, _folders()):
            if problems:
                raise SystemExit(f"{name} does not pass preflight: {problems}")
        results = dict(sorted(pool.map(_verify, _jobs())))
    RESULTS.write_text(json.dumps(results, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"recorded {len(results)} results for {commit}")


def check() -> None:
    expected = json.loads(RESULTS.read_text(encoding="utf-8"))
    with ThreadPoolExecutor(4) as pool:
        actual = dict(pool.map(_verify, _jobs()))
    different = [
        name for name in sorted(expected.keys() | actual.keys()) if expected.get(name) != actual.get(name)
    ]
    for name in different:
        print(f"DIFFERENT {name}\n  expected {expected.get(name)}\n  actual   {actual.get(name)}")
    print(f"{len(actual) - len(different)} of {len(expected)} results are identical to the recorded ones")
    if different:
        raise SystemExit(1)


def _folders() -> list[Path]:
    return sorted(path.parent for path in TASKS.glob("*/task.json"))


def _jobs() -> list[tuple[Path, str]]:
    return [
        (folder, name) for folder in _folders() for name in PATCHES if (folder / f"{name}.patch").exists()
    ]


def _load(folder: Path) -> tuple[dict[str, Any], Any]:
    spec = validate_spec(json.loads((folder / "task.json").read_text(encoding="utf-8")))
    repo = spec["repo"]
    data = build_tar(snapshot_commit(repo["url"], repo["baseCommit"], repo["subdir"], mirror=ROOT))
    if canonical.sha256(data)[2:] != repo["snapshotSha256"]:
        raise SystemExit(f"{folder.name}: the snapshot differs from the recorded hash")
    return spec, read_tar(data)


def _preflight(folder: Path) -> tuple[str, list[Any]]:
    spec, base = _load(folder)
    return folder.name, preflight(spec, base)["problems"]


def _verify(job: tuple[Path, str]) -> tuple[str, dict[str, Any]]:
    folder, name = job
    spec, base = _load(folder)
    patch = (folder / f"{name}.patch").read_bytes()
    evidence = verify(spec, base, patch, canonical.sha256(patch))
    return f"{folder.name}/{name}", {
        "verdict": evidence["verdict"],
        "reasons": evidence["reasons"],
        "resultHash": canonical.result_hash(evidence),
    }


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["pin", commit]:
            pin(commit)
        case ["check"]:
            check()
        case _:
            raise SystemExit(__doc__)
