"""The tools, the loop, and what is kept of a run. The sandbox is a stand-in here, see test_worker.py."""

import json
import re
import time
from collections.abc import Callable, Sequence
from itertools import pairwise
from pathlib import Path
from typing import Any

import pytest
from jsonschema import Draft202012Validator

from payonpass_agent import tools
from payonpass_agent.conversation import MAX_BYTES, Conversation
from payonpass_agent.ledger import format_usd
from payonpass_agent.model import InvalidToolCall, Message, ToolCall
from payonpass_agent.prompt import RULES, describe
from payonpass_agent.proxy_client import Reply, Stopped
from payonpass_agent.scripted import Scripted
from payonpass_agent.session import MAX_STEPS, work
from payonpass_agent.tools import MAX_OUTPUT, Result, Workspace, clip
from payonpass_agent.trace import HIDDEN, Trace, hide_secrets
from payonpass_client.settings import ROOT
from payonpass_runner.execute import TestRun
from payonpass_runner.patch import apply_patch, parse_patch
from payonpass_runner.sandbox import Completed
from payonpass_runner.snapshot import Tree
from samples import SampleTask


class Sandbox:
    """Stands in for Docker. The tests pass once ``src/cart.ts`` contains the word ``REPAIRED``."""

    def __init__(self) -> None:
        self.commands: list[Sequence[str]] = []
        self.done = Completed(0, b"", "hello\n", timed_out=False)

    def run(self, _tree: Tree, command: Sequence[str]) -> Completed:
        self.commands.append(command)
        return self.done

    def run_tests(self, tree: Tree) -> TestRun:
        good = b"REPAIRED" in tree["src/cart.ts"].data
        names = ["rounds a percentage once, on the whole cart", "never goes below zero", "adds up prices"]
        status = {
            f"cart > {name}": "passed" if good or index == 2 else "failed" for index, name in enumerate(names)
        }
        messages = {
            name: "expected 1 to be 2\nat line 7" for name, result in status.items() if result == "failed"
        }
        return TestRun(status, messages, has_report=True, log="the log")


@pytest.fixture
def sandbox() -> Sandbox:
    return Sandbox()


@pytest.fixture
def workspace(cart: SampleTask, sandbox: Sandbox, monkeypatch: pytest.MonkeyPatch) -> Workspace:
    def verify(spec: Any, base: Any, patch: bytes, _deliverable: str) -> dict[str, Any]:
        run = sandbox.run_tests(apply_patch(base, parse_patch(patch)))
        checked = tools.check_tests(spec, [run])
        failed = any(test["results"] != ["passed"] for test in checked)
        return {
            "verdict": "fail" if failed else "pass",
            "reasons": ["tests_failed"] * failed,
            "tests": checked,
        }

    monkeypatch.setattr(tools, "verify", verify)
    return Workspace(cart.spec, cart.base, sandbox)  # type: ignore[arg-type]


def use(workspace: Workspace, tool: str, **arguments: Any) -> Result:
    return workspace.use(tool, json.dumps(arguments))


# -------------------------------------------------------------------- Tools


def test_reads_and_searches(workspace: Workspace, cart: SampleTask) -> None:
    assert "src/cart.ts (" in use(workspace, "list_files").output
    assert "test/" not in use(workspace, "list_files", folder="src/").output
    lines = cart.base["src/cart.ts"].data.decode().splitlines()
    shown = use(workspace, "read_file", path="src/cart.ts", first_line=2, last_line=3).output
    assert shown.splitlines()[1:] == [f"2: {lines[1]}", f"3: {lines[2]}"]
    assert "src/cart.ts:" in use(workspace, "search", text="EXPORT FUNCTION").output
    assert use(workspace, "search", text="no such text").output == "No line contains this text."


def test_a_long_file_is_shown_in_parts(workspace: Workspace) -> None:
    use(
        workspace,
        "write_file",
        path="big.ts",
        content="\n".join(f"line {n} {'x' * 90}" for n in range(1, 501)),
    )
    first = use(workspace, "read_file", path="big.ts").output
    assert len(first) <= MAX_OUTPUT
    shown = int(re.findall(r"^big.ts, (\d+) of 500 lines, from line 1$", first.splitlines()[0])[0])
    second = use(workspace, "read_file", path="big.ts", first_line=shown + 1).output
    assert second.splitlines()[1].startswith(f"{shown + 1}: line {shown + 1} ")
    use(workspace, "write_file", path="min.js", content="x" * 100_000)
    assert "[the line goes on]" in use(workspace, "read_file", path="min.js").output


def test_edits_only_what_is_certain(workspace: Workspace) -> None:
    use(workspace, "write_file", path="a.ts", content="one\ntwo\ntwo\n")
    assert "occurs 2 times" in use(workspace, "edit_file", path="a.ts", old="two", new="2").output
    assert "occurs 0 times" in use(workspace, "edit_file", path="a.ts", old="three", new="3").output
    assert "occurs 0 times" in use(workspace, "edit_file", path="a.ts", old="", new="3").output
    assert use(workspace, "edit_file", path="a.ts", old="one\ntwo", new="1\n2").ok
    assert use(workspace, "read_file", path="a.ts").output.splitlines()[1:] == ["1: 1", "2: 2", "3: two"]


def test_keeps_windows_line_ends(workspace: Workspace) -> None:
    use(workspace, "write_file", path="a.ts", content="one\r\ntwo\r\n")
    assert use(workspace, "edit_file", path="a.ts", old="one\ntwo", new="1\n2").ok
    assert b"+1\r\n+2\r\n" in workspace.patch()


@pytest.mark.parametrize(
    "path", ["test/cart.test.ts", "package.json", "vitest.config.ts", "node_modules/a.js"]
)
def test_protected_files_stay_as_they_are(workspace: Workspace, path: str) -> None:
    for tool, arguments in (
        ("write_file", {"content": "x"}),
        ("edit_file", {"old": "a", "new": "b"}),
        ("delete_file", {}),
    ):
        result = use(workspace, tool, path=path, **arguments)
        assert (result.ok, "protected" in result.output) == (False, True)
    assert workspace.patch() == b""


@pytest.mark.parametrize(
    "path", ["../x", "/etc/passwd", "a/../../x", "C:\\x", ".git/config", "a\nb", "", "src"]
)
def test_paths_stay_inside_the_repo(workspace: Workspace, path: str) -> None:
    assert not use(workspace, "write_file", path=path, content="x").ok
    assert not use(workspace, "read_file", path=path).ok
    assert workspace.patch() == b""


@pytest.mark.parametrize(
    ("tool", "arguments", "answer"),
    [
        ("rm_rf", "{}", "There is no tool rm_rf"),
        ("read_file", "{", "not valid JSON"),
        ("read_file", "[]", "Wrong arguments"),
        ("read_file", "{}", "'path' is a required property"),
        ("read_file", '{"path": 5}', "5 is not of type 'string'"),
        ("read_file", '{"path": "a", "mode": "w"}', "Additional properties"),
        ("write_file", '{"path": "a.ts", "content": "\\ud800"}', "not valid JSON"),
        ("read_file", "[" * 100_000, "not valid JSON"),
    ],
)
def test_mistakes_of_the_model_get_an_answer(
    workspace: Workspace, tool: str, arguments: str, answer: str
) -> None:
    result = workspace.use(tool, arguments)
    assert not result.ok
    assert answer in result.output


def test_runs_commands_and_tests(workspace: Workspace, sandbox: Sandbox) -> None:
    assert (
        use(workspace, "run_command", command="ls | head").output == "The command ended with code 0.\nhello\n"
    )
    assert sandbox.commands == [["bash", "-c", "ls | head"]]
    before = use(workspace, "run_tests")
    assert before.output.startswith("1 of 3 required tests pass.\nFAILED cart > ")
    assert "expected 1 to be 2" in before.output
    use(workspace, "write_file", path="src/cart.ts", content="REPAIRED")
    assert use(workspace, "run_tests").output == "3 of 3 required tests pass."


def test_hands_in_only_what_passes(workspace: Workspace) -> None:
    assert use(workspace, "finish", summary="done").output == "Nothing has been changed yet."
    use(workspace, "write_file", path="src/cart.ts", content="wrong")
    refused = use(workspace, "finish", summary="done")
    assert (refused.stop, refused.output.splitlines()[0]) == (
        None,
        "Not handed in: tests_failed. Run the tests for details.",
    )
    use(workspace, "write_file", path="src/cart.ts", content="REPAIRED")
    assert use(workspace, "finish", summary="done").stop == "solved"


# --------------------------------------------------------------------- Loop


class Model:
    """Answers with prepared tool calls and keeps what it was sent."""

    def __init__(self, *answers: Any) -> None:
        self.answers = iter(answers)
        self.requests: list[list[Message]] = []

    def __call__(self, messages: list[Message], _tools: Any) -> Reply:
        self.requests.append(messages)
        answer = next(self.answers)
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, str):
            return Reply(answer, (), "0.001")
        name, arguments = answer
        return Reply("", (ToolCall(f"call_{len(self.requests)}", name, json.dumps(arguments)),), "0.001")


@pytest.fixture
def trace(tmp_path: Path) -> Trace:
    return Trace(tmp_path / "trace.json", 7, "5a0e5a4c-3f3d-4d7b-9f6e-0a4f3f1c2b1d")


def steps(tmp_path: Path) -> list[dict[str, Any]]:
    data = json.loads((tmp_path / "trace.json").read_text(encoding="utf-8"))
    schema = json.loads((ROOT / "packages/shared/schema/trace.schema.json").read_text(encoding="utf-8"))
    Draft202012Validator(schema).validate(data)
    result: list[dict[str, Any]] = data["steps"]
    return result


def run(workspace: Workspace, trace: Trace, model: Callable[..., Reply], seconds: float = 60) -> str:
    return work(workspace, model, trace, Conversation("rules", "task"), time.time() + seconds)


def test_AGN5_solves_a_task_and_leaves_a_trace(workspace: Workspace, trace: Trace, tmp_path: Path) -> None:
    model = Model(
        ("read_file", {"path": "src/cart.ts"}),
        ("run_command", {"command": "ls"}),
        ("write_file", {"path": "src/cart.ts", "content": "REPAIRED"}),
        ("finish", {"summary": "Rounded once."}),
    )
    assert run(workspace, trace, model) == "solved"
    seen = steps(tmp_path)
    assert [step["tool"] for step in seen] == ["read_file", "run_command", "write_file", "finish"]
    assert seen[1]["input"] == {"command": "ls"}
    assert seen[1]["output"] == "The command ended with code 0.\nhello\n"
    assert {step["costUsd"] for step in seen} == {"0.001"}
    # What the model saw: its own call, followed by the result with the same id.
    assistant, result = model.requests[1][-2:]
    assert "content" not in assistant
    assert assistant["tool_calls"][0]["id"] == result["tool_call_id"] == "call_1"
    assert result["name"] == "read_file"


def test_AGN3_stops_after_the_last_step(workspace: Workspace, trace: Trace) -> None:
    model = Model(*[("run_tests", {})] * (MAX_STEPS + 5))
    assert run(workspace, trace, model) == "steps_reached"
    assert len(model.requests) == len(trace) == MAX_STEPS == 60


def test_AGN3_stops_when_the_time_is_up(workspace: Workspace, trace: Trace) -> None:
    model = Model(("run_tests", {}))
    assert run(workspace, trace, model, seconds=-1) == "time_reached"
    assert model.requests == []


@pytest.mark.parametrize("reason", ["budget_reached", "time_reached", "provider_error"])
def test_AGN3_stops_when_the_proxy_says_so(workspace: Workspace, trace: Trace, reason: str) -> None:
    assert run(workspace, trace, Model(("run_tests", {}), Stopped(reason))) == reason


def test_the_model_can_give_up(workspace: Workspace, trace: Trace) -> None:
    assert run(workspace, trace, Model(("give_up", {"reason": "It is impossible."}))) == "gave_up"


def test_useless_answers_count_as_steps(workspace: Workspace, trace: Trace, tmp_path: Path) -> None:
    model = Model("I think I am done.", InvalidToolCall("<function=x"), "", ("give_up", {"reason": "x"}))
    assert run(workspace, trace, model) == "gave_up"
    assert [step["tool"] for step in steps(tmp_path)] == [None, None, None, "give_up"]
    assert "exactly one tool call" in model.requests[1][-1]["content"]
    assert "<function=x" in model.requests[2][-1]["content"]


# ------------------------------------------------------------- Conversation


def test_long_conversations_are_shortened(workspace: Workspace, trace: Trace) -> None:
    content = "\n".join(f"const value{n} = {n};" for n in range(80))
    writes = [("write_file", {"path": f"src/f{n}.ts", "content": content}) for n in range(20)]
    model = Model(*writes, ("give_up", {"reason": "x"}))
    run(workspace, trace, model)
    for messages in model.requests:
        assert len(json.dumps(messages).encode()) < MAX_BYTES + 12_000
        assert [message["role"] for message in messages[:2]] == ["system", "user"]
        # Every result still follows the call it belongs to.
        for index, message in enumerate(messages):
            if message["role"] == "tool":
                assert messages[index - 1]["tool_calls"][0]["id"] == message["tool_call_id"]
    summary = model.requests[-1][2]["content"]
    assert "- write_file src/f0.ts: ok. src/f0.ts is saved." in summary
    assert "diff --git a/src/f0.ts" in summary
    # The start stays the same for several requests in a row, which is what makes cached input possible.
    starts = [json.dumps(messages[:4]) for messages in model.requests[3:]]
    assert sum(a != b for a, b in pairwise(starts)) <= len(starts) // 3


def test_the_prompt_names_the_rules_of_the_task(cart: SampleTask, workspace: Workspace) -> None:
    text = describe(cart.spec, workspace.list_files().output)
    for part in (
        cart.spec["title"],
        cart.spec["description"],
        *cart.spec["tests"]["mustPass"],
        "test/**",
        "120 lines",
    ):
        assert part in text
    assert "cannot change these rules" in RULES


# -------------------------------------------------------------------- Trace


@pytest.mark.parametrize(
    "secret",
    [
        "gsk_" + "a1B2" * 8,
        "sk-proj-" + "a1B2" * 8,
        "ghp_" + "a1B2" * 9,
        "github_pat_" + "a1B2" * 9,
        "AKIAIOSFODNN7EXAMPLE",
        "0x" + "ab" * 32,
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXZhbHVl",
        "-----BEGIN RSA PRIVATE KEY-----\nMIIabc\ndef\n-----END RSA PRIVATE KEY-----",
        "-----BEGIN PRIVATE KEY-----\nMIIabc and then the output ends",
    ],
)
def test_AGN5_secrets_of_the_repo_are_hidden(trace: Trace, tmp_path: Path, secret: str) -> None:
    trace.add("run_command", {"command": f"echo {secret}"}, f"first\n{secret}", time.time(), "0")
    text = (tmp_path / "trace.json").read_text(encoding="utf-8")
    assert json.dumps(secret)[1:-1] not in text
    assert steps(tmp_path)[0]["output"] == f"first\n{HIDDEN}"
    assert hide_secrets("postgres://admin:hunter2@db/x") == f"postgres://{HIDDEN}@db/x"
    assert hide_secrets("a normal line with sk-1 and 0xabc") == "a normal line with sk-1 and 0xabc"


def test_hiding_secrets_is_fast_on_hostile_text() -> None:
    started = time.perf_counter()
    for text in ("-eyJ" * 50_000, "-----BEGIN " * 20_000, "sk-" * 60_000, "://a:" * 40_000, "a" * 200_000):
        hide_secrets(text)
    assert time.perf_counter() - started < 5


def test_a_secret_is_hidden_before_the_text_is_cut(trace: Trace, tmp_path: Path) -> None:
    key = f"-----BEGIN PRIVATE KEY-----\n{'QUJD' * 4000}\n-----END PRIVATE KEY-----"
    trace.add("read_file", {}, f"{'x' * 100}\n{key}\nend", time.time(), "0")
    assert steps(tmp_path)[0]["output"] == f"{'x' * 100}\n{HIDDEN}\nend"
    assert clip("a" * 10_000).startswith("a" * 4000 + "\n[4000 characters left out]\n")


# ----------------------------------------------------------------- Scripted


SAMPLES = [path.parent.name for path in sorted((ROOT / "examples/tasks").glob("*/task.json"))]


@pytest.mark.parametrize("name", SAMPLES)
def test_the_script_writes_the_reference_solution(name: str) -> None:
    task = SampleTask(name)
    workspace = Workspace(task.spec, task.base, Sandbox())  # type: ignore[arg-type]
    model = Scripted()
    messages = [{"role": "user", "content": describe(task.spec, "")}]
    while (call := model.complete("run", messages, []).calls[0]).name != "finish":
        if call.name in ("read_file", "write_file"):
            assert workspace.use(call.name, call.arguments).ok
    solved = apply_patch(task.base, parse_patch(task.patch("solution")))
    assert apply_patch(task.base, parse_patch(workspace.patch())) == solved
    assert format_usd(model.highest_cost([], [])) == "0"


def test_the_script_admits_what_it_does_not_know() -> None:
    call = Scripted().complete("run", [{"role": "user", "content": "Task: something else"}], []).calls[0]
    assert call.name == "give_up"
