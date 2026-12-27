"""Command line of the runner. The API, the verifier and the agent start it as a separate process.

It prints one JSON object. The exit code says what kind of problem occurred, see ``EXIT_CODES``.
"""

import argparse
import json
import sys
from pathlib import Path
from typing import Any

from . import canonical
from .errors import EnvironmentUnavailable, InfrastructureError, PatchError, SpecError
from .execute import Environment
from .preflight import discover, preflight
from .sandbox import Limits
from .snapshot import build_tar, read_tar
from .source import snapshot_commit
from .spec import validate_spec
from .verify import verify

EXIT_CODES: dict[type[Exception], tuple[int, str]] = {
    SpecError: (3, "spec"),
    EnvironmentUnavailable: (4, "environment"),
    InfrastructureError: (5, "infrastructure"),
    PatchError: (6, "patch"),
}


def main(argv: list[str] | None = None) -> int:
    args = _parser().parse_args(argv)
    try:
        result = args.handler(args)
    except tuple(EXIT_CODES) as error:
        code, kind = next(value for cls, value in EXIT_CODES.items() if isinstance(error, cls))
        _print({"error": {"kind": kind, "message": str(error)}})
        return code
    _print(result)
    return 0


def _print(value: Any) -> None:
    sys.stdout.buffer.write(canonical.canonical_json(value) + b"\n")
    sys.stdout.buffer.flush()


def _json(path: Path) -> Any:
    try:
        return json.loads(path.read_bytes())
    except ValueError as error:
        raise SpecError(f"{path.name} is not valid JSON") from error


def _snapshot(args: argparse.Namespace) -> Any:
    tree = snapshot_commit(args.url, args.commit, args.subdir, args.mirror)
    data = build_tar(tree)
    args.output.write_bytes(data)
    return {"sha256": canonical.sha256(data)[2:], "bytes": len(data), "files": len(tree)}


def _discover(args: argparse.Namespace) -> Any:
    return discover(_json(args.draft), read_tar(args.snapshot.read_bytes()))


def _preflight(args: argparse.Namespace) -> Any:
    return preflight(validate_spec(_json(args.spec)), read_tar(args.snapshot.read_bytes()))


def _verify(args: argparse.Namespace) -> Any:
    spec = validate_spec(_json(args.spec))
    base = read_tar(args.snapshot.read_bytes()) if args.snapshot else None
    patch = args.patch.read_bytes() if args.patch else None
    evidence = verify(spec, base, patch, args.deliverable)
    return {"evidence": evidence, "resultHash": canonical.result_hash(evidence)}


def _exec(args: argparse.Namespace) -> Any:
    spec = validate_spec(_json(args.spec))
    tree = read_tar(args.workspace.read_bytes())
    settings = spec["environment"]
    limits = Limits(min(args.timeout, settings["timeoutSeconds"]), settings["cpu"], settings["memoryMb"])
    done = Environment(spec, tree).run(tree, args.command, limits)
    return {"exitCode": done.exit_code, "timedOut": done.timed_out, "output": done.log}


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="payonpass_runner", description=__doc__)
    commands = parser.add_subparsers(required=True)

    command = commands.add_parser("snapshot", help="save the files of one commit as a tar file")
    command.add_argument("--url", required=True)
    command.add_argument("--commit", required=True)
    command.add_argument("--subdir", default="")
    command.add_argument("--mirror", type=Path, help="local clone to read from instead of GitHub")
    command.add_argument("--output", type=Path, required=True)
    command.set_defaults(handler=_snapshot)

    command = commands.add_parser("discover", help="run the tests once and list them")
    command.add_argument("--draft", type=Path, required=True, help="JSON with environment and tests.command")
    command.add_argument("--snapshot", type=Path, required=True)
    command.set_defaults(handler=_discover)

    command = commands.add_parser("preflight", help="check that a task can be posted")
    command.add_argument("--spec", type=Path, required=True)
    command.add_argument("--snapshot", type=Path, required=True)
    command.set_defaults(handler=_preflight)

    command = commands.add_parser("verify", help="judge a patch and print the evidence")
    command.add_argument("--spec", type=Path, required=True)
    command.add_argument("--snapshot", type=Path, help="leave out if nobody has it any more")
    command.add_argument("--patch", type=Path, help="leave out if nobody has it")
    command.add_argument("--deliverable", required=True)
    command.set_defaults(handler=_verify)

    command = commands.add_parser("exec", help="run a command on a copy of the files")
    command.add_argument("--spec", type=Path, required=True)
    command.add_argument("--workspace", type=Path, required=True)
    command.add_argument("--timeout", type=int, default=120)
    command.add_argument("command", nargs="+")
    command.set_defaults(handler=_exec)
    return parser


if __name__ == "__main__":
    sys.exit(main())
