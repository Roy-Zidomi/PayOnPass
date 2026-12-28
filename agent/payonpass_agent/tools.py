"""What the model can do: read, search and change the files of one job, and run commands in the sandbox."""

import json
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from typing import Any

from jsonschema import Draft202012Validator

from payonpass_runner import canonical
from payonpass_runner.evaluate import check_tests
from payonpass_runner.execute import Environment, TestRun
from payonpass_runner.patch import make_patch
from payonpass_runner.paths import is_protected, is_safe_path
from payonpass_runner.snapshot import FileEntry, Tree
from payonpass_runner.spec import Spec
from payonpass_runner.verify import verify

from .model import Tool

MAX_OUTPUT = 6_000
MAX_LINE = 500
MAX_MATCHES = 50
MAX_FILES_LISTED = 200


class ToolProblem(Exception):
    """A mistake of the model. The text tells it what to do differently."""


@dataclass(frozen=True, slots=True)
class Result:
    output: str
    """Complete. Whoever shows it to somebody has to shorten it with ``clip``."""
    input: dict[str, str] = field(default_factory=dict)
    ok: bool = True
    stop: str | None = None
    """Set when the run is over. One of the stop reasons in packages/shared/src/api.ts."""


def _tool(name: str, description: str, optional: tuple[str, ...] = (), **parameters: dict[str, str]) -> Tool:
    schema = {
        "type": "object",
        "properties": parameters,
        "required": [key for key in parameters if key not in optional],
        "additionalProperties": False,
    }
    return {"type": "function", "function": {"name": name, "description": description, "parameters": schema}}


def _text(description: str) -> dict[str, str]:
    return {"type": "string", "description": description}


def _number(description: str) -> dict[str, str]:
    return {"type": "integer", "description": description}


TOOLS = [
    _tool("list_files", "List the files of the repository.", ("folder",), folder=_text("Only below here")),
    _tool(
        "read_file",
        "Read a file. The line numbers in the answer are not part of the file.",
        ("first_line", "last_line"),
        path=_text("Path of the file"),
        first_line=_number("Starts at 1"),
        last_line=_number("Included"),
    ),
    _tool("search", "Find lines that contain a text. No patterns.", text=_text("Upper and lower case match")),
    _tool(
        "edit_file",
        "Replace a piece of a file. The old text must occur exactly once.",
        path=_text("Path of the file"),
        old=_text("Exact text to replace, with its line breaks and spaces"),
        new=_text("Text to put in its place"),
    ),
    _tool(
        "write_file",
        "Create a file or replace all of it.",
        path=_text("Path of the file"),
        content=_text("The whole new content"),
    ),
    _tool("delete_file", "Delete a file.", path=_text("Path of the file")),
    _tool(
        "run_command",
        "Run a shell command on a copy of the files, without a network. File changes it makes are lost.",
        command=_text("For example: node -e \"console.log('hi')\""),
    ),
    _tool("run_tests", "Run the tests of the task once and see which required tests pass."),
    _tool(
        "finish",
        "Hand in the work. The tests run three times first, like the verifiers will do.",
        summary=_text("One sentence on what was wrong and what you changed"),
    ),
    _tool("give_up", "Stop without a result.", reason=_text("One sentence on why it cannot be solved")),
]
_SCHEMAS = {tool["function"]["name"]: Draft202012Validator(tool["function"]["parameters"]) for tool in TOOLS}


class Workspace:
    """The files are kept in memory, so nothing from the repo is ever run or opened on the host."""

    def __init__(self, spec: Spec, base: Mapping[str, FileEntry], environment: Environment) -> None:
        self._spec = spec
        self._base = dict(base)
        self._tree: Tree = dict(base)
        self._environment = environment
        self._protected = spec["constraints"]["protectedPaths"]

    def patch(self) -> bytes:
        return make_patch(self._base, self._tree)

    def use(self, name: str, arguments: str) -> Result:
        """Never raises for something the model did wrong. Problems with the sandbox do raise."""
        given: dict[str, Any] = {}
        try:
            given = _arguments(name, arguments)
            tools: dict[str, Callable[..., Result]] = {
                "list_files": self.list_files,
                "read_file": self._read_file,
                "search": self._search,
                "edit_file": self._edit_file,
                "write_file": self._write_file,
                "delete_file": self._delete_file,
                "run_command": self._run_command,
                "run_tests": self._run_tests,
                "finish": self._finish,
                "give_up": self._give_up,
            }
            result = tools[name](**given)
        except ToolProblem as problem:
            result = Result(str(problem), ok=False)
        shown = {key: str(value) for key, value in given.items()}
        return Result(result.output, shown, result.ok, result.stop)

    # ------------------------------------------------------------------ Reading

    def list_files(self, folder: str = "") -> Result:
        prefix = folder.strip("/").removeprefix("./")
        paths = [path for path in sorted(self._tree) if not prefix or path.startswith(f"{prefix}/")]
        lines = [f"{path} ({len(self._tree[path].data)} bytes)" for path in paths[:MAX_FILES_LISTED]]
        if len(paths) > MAX_FILES_LISTED:
            lines.append(f"and {len(paths) - MAX_FILES_LISTED} more, name a folder to see them")
        return Result("\n".join(lines) or "There are no files here.")

    def _read_file(self, path: str, first_line: int = 1, last_line: int | None = None) -> Result:
        lines = self._content(path).splitlines()
        first = max(1, first_line)
        shown: list[str] = []
        room = MAX_OUTPUT - 200
        for number, line in enumerate(lines[first - 1 : last_line], first):
            text = line if len(line) <= MAX_LINE else f"{line[:MAX_LINE]} [the line goes on]"
            room -= len(text) + 8
            if room < 0:
                break
            shown.append(f"{number}: {text}")
        return Result("\n".join([f"{path}, {len(shown)} of {len(lines)} lines, from line {first}", *shown]))

    def _search(self, text: str) -> Result:
        if not text.strip():
            raise ToolProblem("The text to search for is empty.")
        found = []
        for path in sorted(self._tree):
            content = self._tree[path].data.decode("utf-8", "replace")
            for number, line in enumerate(content.splitlines(), 1):
                if text.lower() in line.lower():
                    found.append(f"{path}:{number}: {line.strip()[:200]}")
        if len(found) > MAX_MATCHES:
            found = [*found[:MAX_MATCHES], f"and {len(found) - MAX_MATCHES} more"]
        return Result("\n".join(found) or "No line contains this text.")

    # ----------------------------------------------------------------- Changing

    def _edit_file(self, path: str, old: str, new: str) -> Result:
        self._require_allowed(path)
        content = self._content(path)
        if "\r\n" in content:
            old, new = (part.replace("\r\n", "\n").replace("\n", "\r\n") for part in (old, new))
        count = content.count(old) if old else 0
        if count != 1:
            raise ToolProblem(
                f"The old text occurs {count} times in {path}. It must occur exactly once. "
                "Read the file again and copy more of the lines around it."
            )
        return self._store(path, content.replace(old, new))

    def _write_file(self, path: str, content: str) -> Result:
        self._require_allowed(path)
        return self._store(path, content)

    def _delete_file(self, path: str) -> Result:
        self._require_allowed(path)
        self._content(path)
        del self._tree[path]
        return Result(f"{path} is deleted.")

    def _store(self, path: str, content: str) -> Result:
        if any(known.startswith(f"{path}/") or path.startswith(f"{known}/") for known in self._tree):
            raise ToolProblem(f"{path} is a folder, or lies inside a file.")
        before = self._tree.get(path)
        self._tree[path] = FileEntry(content.encode(), before.executable if before else False)
        return Result(f"{path} is saved. Run the tests to see the effect.")

    def _content(self, path: str) -> str:
        entry = self._tree.get(path)
        if entry is None:
            raise ToolProblem(f"There is no file {path}. Use list_files to see what there is.")
        try:
            return entry.data.decode()
        except UnicodeDecodeError as error:
            raise ToolProblem(f"{path} is not a text file.") from error

    def _require_allowed(self, path: str) -> None:
        if not is_safe_path(path):
            raise ToolProblem(f"{path!r} is not a path inside the repository.")
        if is_protected(path, self._protected):
            raise ToolProblem(f"{path} is protected. A patch that changes it is rejected.")

    # ------------------------------------------------------------------ Running

    def _run_command(self, command: str) -> Result:
        done = self._environment.run(self._tree, ["bash", "-c", command])
        end = "ran out of time" if done.timed_out else f"ended with code {done.exit_code}"
        return Result(f"The command {end}.\n{done.log}", ok=done.exit_code == 0)

    def _run_tests(self) -> Result:
        run = self._environment.run_tests(self._tree)
        results = check_tests(self._spec, [run])
        failed = [test for test in results if test["results"] != ["passed"]]
        lines = [f"{len(results) - len(failed)} of {len(results)} required tests pass."]
        for test in failed:
            lines.append(f"{test['results'][0].upper()} {test['name']}")
            lines += [f"  {line}" for line in run.messages.get(test["name"], "").splitlines()[:12]]
        if run.timed_out:
            lines.append("The tests ran out of time.")
        if run.broken_files or not run.has_report:
            lines += ["A test file could not be loaded. The end of the output:", _end(run)]
        ok = not failed and not run.timed_out and not run.broken_files
        return Result("\n".join(lines), ok=ok)

    def _finish(self, summary: str) -> Result:
        patch = self.patch()
        if not patch:
            raise ToolProblem("Nothing has been changed yet.")
        evidence = verify(self._spec, self._base, patch, canonical.sha256(patch))
        if evidence["verdict"] == "pass":
            return Result("All required tests passed three times.", stop="solved")
        failed = [test["name"] for test in evidence["tests"] if set(test["results"]) != {"passed"}]
        reasons = ", ".join(evidence["reasons"])
        return Result("\n".join([f"Not handed in: {reasons}. Run the tests for details.", *failed]), ok=False)

    def _give_up(self, reason: str) -> Result:
        return Result("The run ends without a result.", stop="gave_up")


def clip(text: str, limit: int = MAX_OUTPUT) -> str:
    """Keeps the beginning and the end. Errors are often at the end."""
    if len(text) <= limit:
        return text
    head, tail = text[: limit * 2 // 3], text[-limit // 3 :]
    return f"{head}\n[{len(text) - len(head) - len(tail)} characters left out]\n{tail}"


def _end(run: TestRun) -> str:
    return run.log[-2_000:]


def _arguments(name: str, arguments: str) -> dict[str, Any]:
    if name not in _SCHEMAS:
        raise ToolProblem(f"There is no tool {name[:50]}. Choose from: {', '.join(_SCHEMAS)}.")
    try:
        given = json.loads(arguments or "{}")
        # JSON can carry half a surrogate pair, which has no UTF-8 form.
        json.dumps(given, ensure_ascii=False).encode()
    except (ValueError, RecursionError) as error:
        raise ToolProblem(f"The arguments are not valid JSON: {type(error).__name__}") from error
    problem = next(iter(_SCHEMAS[name].iter_errors(given)), None)
    if problem:
        raise ToolProblem(f"Wrong arguments for {name}: {problem.message[:300]}")
    return dict(given)
