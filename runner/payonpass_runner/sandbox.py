"""Runs untrusted code in a container without a network, without secrets, and with nothing it can keep."""

import os
import re
import subprocess
import uuid
from collections.abc import Sequence
from dataclasses import dataclass

from . import process
from .errors import EnvironmentUnavailable, InfrastructureError
from .process import Finished, OutputTooLarge

REPORT = "/tmp/report.json"  # noqa: S108 - a path inside the container
DEPS_MARKER = "node_modules/.payonpass-complete"
BAD_WORKSPACE = 96
DEPS_MISSING = 97
MAX_REPORT_BYTES = 8 * 1024 * 1024
MAX_LOG_BYTES = 64 * 1024

# Unpacks the workspace from stdin, runs the command, then prints a header line, the report and the log.
_ENTRYPOINT = f"""
[ -f {DEPS_MARKER} ] || exit {DEPS_MISSING}
tar -xf - || exit {BAD_WORKSPACE}
start=$SECONDS
timeout -k 5 "$1" "${{@:2}}" > /tmp/log 2>&1 < /dev/null
code=$?
late=$((SECONDS - start >= $1))
touch {REPORT}
head -c {MAX_REPORT_BYTES} {REPORT} > /tmp/report
tail -c {MAX_LOG_BYTES} /tmp/log > /tmp/tail
echo "$code $late $(stat -c %s /tmp/report) $(stat -c %s /tmp/tail)"
cat /tmp/report /tmp/tail
"""


@dataclass(frozen=True, slots=True)
class Limits:
    timeout_seconds: int
    cpu: int
    memory_mb: int


@dataclass(frozen=True, slots=True)
class Completed:
    """``exit_code`` is ``None`` when the container died before the command could finish."""

    exit_code: int | None
    report: bytes
    log: str
    timed_out: bool


def docker(args: Sequence[str], *, stdin: bytes = b"", timeout: float) -> Finished:
    limit = MAX_REPORT_BYTES + MAX_LOG_BYTES + 1024
    try:
        return process.run(["docker", *args], stdin=stdin, timeout=timeout, max_stdout=limit)
    except FileNotFoundError as error:
        raise InfrastructureError("Docker is not installed") from error


def ensure_image(reference: str) -> None:
    if docker(["image", "inspect", reference], timeout=60).code == 0:
        return
    pull = docker(["pull", "--quiet", reference], timeout=1800)
    if pull.code == 0:
        return
    if re.search(r"manifest unknown|not found|does not exist", pull.stderr, re.IGNORECASE):
        raise EnvironmentUnavailable("image_unavailable", pull.stderr[:500])
    raise InfrastructureError(f"cannot pull {reference}: {pull.stderr[:500]}")


def run_in_sandbox(
    image: str, deps_volume: str, workspace: bytes, command: Sequence[str], limits: Limits
) -> Completed:
    name = f"payonpass-run-{uuid.uuid4().hex}"
    runtime = os.environ.get("PAYONPASS_RUNTIME")
    args = [
        "run",
        "--rm",
        "--interactive",
        "--name",
        name,
        "--label",
        "payonpass=run",
        "--pull",
        "never",
        *(["--runtime", runtime] if runtime else []),
        # Isolation
        "--network",
        "none",
        "--read-only",
        "--user",
        "1000:1000",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        # Limits
        "--cpus",
        str(limits.cpu),
        "--memory",
        f"{limits.memory_mb}m",
        "--memory-swap",
        f"{limits.memory_mb}m",
        "--pids-limit",
        "512",
        "--ulimit",
        "core=0",
        # Files
        "--tmpfs",
        "/tmp:rw,exec,size=512m,mode=1777",  # noqa: S108 - a path inside the container
        "--tmpfs",
        "/work:rw,exec,size=256m,mode=0755,uid=1000,gid=1000",
        "--mount",
        f"type=volume,source={deps_volume},target=/work/node_modules,volume-subpath=app/node_modules,readonly",
        "--tmpfs",
        "/work/node_modules/.vite:rw,size=64m,mode=0755,uid=1000,gid=1000",
        "--tmpfs",
        "/work/node_modules/.vite-temp:rw,size=16m,mode=0755,uid=1000,gid=1000",
        "--workdir",
        "/work",
        # The same surroundings on every machine
        "--hostname",
        "sandbox",
        "--env",
        "HOME=/tmp",
        "--env",
        "TZ=UTC",
        "--env",
        "LANG=C.UTF-8",
        "--env",
        "CI=1",
        "--env",
        "NO_COLOR=1",
        "--env",
        "npm_config_update_notifier=false",
        "--entrypoint",
        "bash",
        image,
        "-c",
        _ENTRYPOINT,
        "sandbox",
        str(limits.timeout_seconds),
        *command,
    ]
    try:
        done = docker(args, stdin=workspace, timeout=limits.timeout_seconds + 90)
    except (subprocess.TimeoutExpired, OutputTooLarge) as error:
        docker(["kill", name], timeout=60)
        return Completed(None, b"", "", timed_out=isinstance(error, subprocess.TimeoutExpired))
    return _read(done)


def _read(done: Finished) -> Completed:
    header, _, body = done.stdout.partition(b"\n")
    fields = header.split()
    if done.code == 0 and len(fields) == 4 and all(field.isdigit() for field in fields):
        code, late, report_size, log_size = (int(field) for field in fields)
        if len(body) == report_size + log_size:
            log = body[report_size:].decode("utf-8", errors="replace")
            return Completed(code, body[:report_size], log, timed_out=late == 1)
    if done.code in (BAD_WORKSPACE, DEPS_MISSING, 125, 126, 127):
        raise SandboxStartError(done.code, done.stderr[:500])
    # The kernel killed the container, most likely for using too much memory.
    return Completed(None, b"", "", timed_out=False)


class SandboxStartError(InfrastructureError):
    """The container never got to the command."""

    def __init__(self, code: int, message: str) -> None:
        super().__init__(f"the sandbox did not start (code {code}): {message}")
        self.code = code
