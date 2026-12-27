"""Runs a program with a limit on time and on how much of its output is kept in memory."""

import contextlib
import subprocess
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import IO

_CHUNK = 64 * 1024
_MAX_STDERR = 64 * 1024


class OutputTooLarge(Exception):
    pass


class Aborted(Exception):
    pass


@dataclass(frozen=True, slots=True)
class Finished:
    code: int
    stdout: bytes
    stderr: str


def run(
    args: Sequence[str],
    *,
    stdin: bytes = b"",
    timeout: float,
    max_stdout: int = 1024 * 1024,
    env: Mapping[str, str] | None = None,
    cwd: Path | None = None,
    abort: Callable[[], bool] | None = None,
) -> Finished:
    """Raises ``subprocess.TimeoutExpired``, ``OutputTooLarge`` or ``Aborted`` after stopping the program.

    ``abort`` is asked twice a second whether the program should be stopped early.
    """
    with subprocess.Popen(
        args, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env, cwd=cwd
    ) as process:
        assert process.stdin
        assert process.stdout
        assert process.stderr
        finished = threading.Event()
        stopped: list[Exception] = []

        def watch() -> None:
            deadline = time.monotonic() + timeout
            while not finished.wait(min(0.5, max(0.01, deadline - time.monotonic()))):
                if time.monotonic() >= deadline:
                    stopped.append(subprocess.TimeoutExpired(args, timeout))
                elif abort and abort():
                    stopped.append(Aborted())
                if stopped:
                    process.kill()
                    return

        errors: list[bytes] = []
        helpers = [
            threading.Thread(target=_feed, args=(process.stdin, stdin), daemon=True),
            threading.Thread(target=_drain, args=(process.stderr, errors), daemon=True),
            threading.Thread(target=watch, daemon=True),
        ]
        for helper in helpers:
            helper.start()
        try:
            output = bytearray()
            while chunk := process.stdout.read1(_CHUNK):  # type: ignore[attr-defined]
                output += chunk
                if len(output) > max_stdout:
                    raise OutputTooLarge
            code = process.wait()
        finally:
            finished.set()
            process.kill()
            for helper in helpers:
                helper.join(timeout=5)
        if stopped:
            raise stopped[0]
        return Finished(code, bytes(output), b"".join(errors).decode(errors="replace").strip())


def _feed(pipe: IO[bytes], data: bytes) -> None:
    # The program may stop reading early, for example because it failed to start.
    with contextlib.suppress(OSError), pipe:
        pipe.write(data)


def _drain(pipe: IO[bytes], kept: list[bytes]) -> None:
    room = _MAX_STDERR
    with contextlib.suppress(OSError, ValueError):
        while chunk := pipe.read1(_CHUNK):  # type: ignore[attr-defined]
            kept.append(chunk[:room])
            room -= len(kept[-1])
