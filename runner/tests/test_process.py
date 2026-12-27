import subprocess
import sys
import time

import pytest

from payonpass_runner import process


def _python(code: str) -> list[str]:
    return [sys.executable, "-c", code]


def test_returns_output_and_code() -> None:
    done = process.run(
        _python("import sys; print(sys.stdin.read()[::-1]); sys.exit(3)"), stdin=b"abc", timeout=20
    )
    assert (done.code, done.stdout.split()) == (3, [b"cba"])


def test_stops_a_program_that_takes_too_long() -> None:
    started = time.monotonic()
    with pytest.raises(subprocess.TimeoutExpired):
        process.run(_python("import time; time.sleep(60)"), timeout=1)
    assert time.monotonic() - started < 15


def test_stops_a_program_that_prints_without_end() -> None:
    with pytest.raises(process.OutputTooLarge):
        process.run(_python("while True: print('x' * 10000)"), timeout=20, max_stdout=100_000)


def test_a_flood_of_errors_neither_blocks_nor_fills_memory() -> None:
    done = process.run(_python("import sys; sys.stderr.write('x' * 5_000_000); print('end')"), timeout=20)
    assert done.stdout.split() == [b"end"]
    assert len(done.stderr) <= 64 * 1024


def test_a_program_that_ignores_its_input_is_fine() -> None:
    done = process.run(_python("print('done')"), stdin=b"x" * 5_000_000, timeout=20)
    assert done.stdout.split() == [b"done"]


def test_can_be_aborted() -> None:
    with pytest.raises(process.Aborted):
        process.run(_python("import time; time.sleep(60)"), timeout=30, abort=lambda: True)
