"""Loads the tasks in examples/tasks from the working tree. Also used by the agent and verifier tests."""

import json
from pathlib import Path
from typing import Any

from payonpass_runner.snapshot import FileEntry, Tree
from payonpass_runner.spec import validate_spec

ROOT = Path(__file__).resolve().parents[2]


class SampleTask:
    def __init__(self, name: str) -> None:
        self.folder = ROOT / "examples" / "tasks" / name
        self.spec: dict[str, Any] = validate_spec(json.loads((self.folder / "task.json").read_text("utf-8")))
        self.base = load_folder(self.folder / "repo")

    def patch(self, name: str) -> bytes:
        return (self.folder / f"{name}.patch").read_bytes()


def load_folder(folder: Path) -> Tree:
    return {
        path.relative_to(folder).as_posix(): FileEntry(path.read_bytes())
        for path in sorted(folder.rglob("*"))
        if path.is_file()
    }
