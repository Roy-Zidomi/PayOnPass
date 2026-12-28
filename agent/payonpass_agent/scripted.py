"""Plays back the reference solutions of examples/tasks. For tests and the local chain only.

It lets the whole market run without an API key. No model is involved, and every run made with it is marked
as scripted, in the database and on the job page.
"""

import json
from typing import Any

from payonpass_client.settings import ROOT
from payonpass_runner.patch import apply_patch, parse_patch
from payonpass_runner.snapshot import FileEntry

from .model import Answer, Message, Tool, ToolCall

SAMPLES = ROOT / "examples/tasks"

type Step = tuple[str, dict[str, Any]]


class Scripted:
    name = "scripted"
    scripted = True

    def __init__(self) -> None:
        self._runs: dict[str, list[Step]] = {}

    def highest_cost(self, messages: list[Message], tools: list[Tool]) -> int:
        return 0

    def complete(self, run: str, messages: list[Message], tools: list[Tool]) -> Answer:
        steps = self._runs.setdefault(run, _plan(messages))
        name, arguments = steps.pop(0) if steps else ("give_up", {"reason": "The script has ended."})
        return Answer("", (ToolCall(f"call_{len(messages)}", name, json.dumps(arguments)),), 0)


def _plan(messages: list[Message]) -> list[Step]:
    text = "\n".join(str(message["content"]) for message in messages if message["role"] == "user")
    for spec_file in sorted(SAMPLES.glob("*/task.json")):
        if json.loads(spec_file.read_text(encoding="utf-8"))["title"] not in text:
            continue
        repo = spec_file.parent / "repo"
        patch = parse_patch((spec_file.parent / "solution.patch").read_bytes())
        base = {path: FileEntry((repo / path).read_bytes()) for path in patch.files if (repo / path).exists()}
        solved = apply_patch(base, patch)
        return [
            *(("read_file", {"path": path}) for path in base),
            ("run_tests", {}),
            *(("write_file", {"path": path, "content": solved[path].data.decode()}) for path in solved),
            ("run_tests", {}),
            ("finish", {"summary": "Applied the reference solution of this sample task."}),
        ]
    return [("give_up", {"reason": "The scripted model only knows the sample tasks."})]
