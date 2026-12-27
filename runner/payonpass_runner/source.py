"""Takes a snapshot of one commit of a public GitHub repo."""

import contextlib
import os
import re
import subprocess
import tempfile
from collections.abc import Callable
from pathlib import Path

from . import process
from .errors import InfrastructureError, SpecError
from .paths import is_safe_path
from .snapshot import MAX_FILES, MAX_TOTAL_BYTES, FileEntry, Tree

_URL = re.compile(r"https://github\.com/[A-Za-z0-9][A-Za-z0-9-]{0,38}/(?!\.{1,2}\Z)[A-Za-z0-9._-]{1,100}\Z")
_COMMIT = re.compile(r"[0-9a-f]{40}\Z")
_FETCH_TIMEOUT = 180
_MAX_REPO_BYTES = 500 * 1024 * 1024


def snapshot_commit(url: str, commit: str, subdir: str = "", mirror: Path | None = None) -> Tree:
    """Reads the files of a commit without checking them out, so no hook or filter of the repo ever runs.

    ``mirror`` replaces the network address in local development. The commit hash still decides what is read.
    """
    if not _URL.match(url) or not _COMMIT.match(commit) or (subdir and not is_safe_path(subdir)):
        raise SpecError("expected https://github.com/owner/name, a full commit hash and a relative folder")
    with tempfile.TemporaryDirectory(prefix="payonpass-", ignore_cleanup_errors=True) as folder:
        repo = Path(folder)
        _git(repo, "init", "--bare", "--quiet", ".")
        protocol = "file" if mirror else "https"
        source = mirror.resolve().as_posix() if mirror else url
        _git(
            repo,
            "-c",
            "protocol.allow=never",
            "-c",
            f"protocol.{protocol}.allow=always",
            "-c",
            "http.followRedirects=false",
            "fetch",
            "--quiet",
            "--depth=1",
            "--no-tags",
            "--no-recurse-submodules",
            source,
            commit,
            abort=lambda: _folder_size(repo) > _MAX_REPO_BYTES,
        )
        return _read_tree(repo, f"{commit}:{subdir}" if subdir else commit)


def _read_tree(repo: Path, tree_name: str) -> Tree:
    listing = _git(repo, "ls-tree", "-r", "-z", "-l", tree_name)
    entries: list[tuple[str, str, bool]] = []
    total = 0
    for line in listing.split(b"\0"):
        if not line:
            continue
        meta, _, raw_path = line.partition(b"\t")
        mode, kind, blob, size = meta.decode("ascii").split()
        try:
            path = raw_path.decode("utf-8")
        except UnicodeDecodeError as error:
            raise SpecError("file names must be UTF-8") from error
        if kind != "blob" or mode not in ("100644", "100755"):
            raise SpecError(f"{path}: links and submodules are not supported")
        if not is_safe_path(path):
            raise SpecError(f"unsupported file name {path!r}")
        total += int(size)
        entries.append((path, blob, mode == "100755"))
    if not entries:
        raise SpecError("the folder is empty")
    if len(entries) > MAX_FILES or total > MAX_TOTAL_BYTES:
        raise SpecError("the folder is too large: at most 5,000 files and 40 MiB")
    names = "".join(f"{blob}\n" for _, blob, _ in entries).encode()
    contents = _git(repo, "cat-file", "--batch", stdin=names, limit=total + 128 * len(entries))
    tree: Tree = {}
    position = 0
    for path, blob, executable in entries:
        header_end = contents.index(b"\n", position)
        name, _, size = contents[position:header_end].decode("ascii").split()
        assert name == blob
        start = header_end + 1
        tree[path] = FileEntry(contents[start : start + int(size)], executable)
        position = start + int(size) + 1
    return tree


def _git(
    repo: Path,
    *args: str,
    stdin: bytes = b"",
    limit: int = 8 * 1024 * 1024,
    abort: Callable[[], bool] | None = None,
) -> bytes:
    environment = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
    environment |= {"GIT_TERMINAL_PROMPT": "0", "GIT_CONFIG_GLOBAL": str(repo / "no-config"), "LC_ALL": "C"}
    try:
        done = process.run(
            ["git", *args],
            stdin=stdin,
            timeout=_FETCH_TIMEOUT,
            max_stdout=limit,
            env=environment,
            cwd=repo,
            abort=abort,
        )
    except FileNotFoundError as error:
        raise InfrastructureError("git is not installed") from error
    except subprocess.TimeoutExpired as error:
        raise InfrastructureError("GitHub did not answer in time") from error
    except process.OutputTooLarge as error:
        raise SpecError("the folder is too large") from error
    except process.Aborted as error:
        raise SpecError("the repo is too large: at most 500 MiB at one commit") from error
    if done.code == 0:
        return done.stdout
    if re.search(
        r"not our ref|not found|Not a valid object|could not read Username|no such|bad object",
        done.stderr,
        re.IGNORECASE,
    ):
        raise SpecError("the repo, commit or folder does not exist, or the repo is private")
    raise InfrastructureError(f"git {args[0]} failed: {done.stderr[:300]}")


def _folder_size(folder: Path) -> int:
    size = 0
    for path in folder.rglob("*"):
        with contextlib.suppress(OSError):  # git renames temporary files while this runs
            size += path.stat().st_size
    return size
