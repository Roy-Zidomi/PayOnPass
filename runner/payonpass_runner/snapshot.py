"""Repo snapshots: a tar file whose bytes depend only on the files in it.

The snapshot is taken once, at preflight, and its SHA-256 is part of the task specification. Verifiers use
the snapshot, so a client cannot delete the repo after seeing the patch (docs/decisions/0002).
"""

import io
import tarfile
from collections.abc import Mapping
from dataclasses import dataclass

from .errors import SpecError
from .paths import is_safe_path

MAX_FILES = 5_000
MAX_TOTAL_BYTES = 40 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class FileEntry:
    data: bytes
    executable: bool = False


type Tree = dict[str, FileEntry]


def build_tar(tree: Mapping[str, FileEntry]) -> bytes:
    """Sorted paths, fixed owner and time, so equal trees give equal bytes."""
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w", format=tarfile.PAX_FORMAT) as tar:
        for path in sorted(tree):
            entry = tree[path]
            info = tarfile.TarInfo(path)
            info.size = len(entry.data)
            info.mode = 0o755 if entry.executable else 0o644
            info.mtime = 0
            tar.addfile(info, io.BytesIO(entry.data))
    return buffer.getvalue()


def read_tar(data: bytes, *, max_files: int = MAX_FILES, max_bytes: int = MAX_TOTAL_BYTES) -> Tree:
    """Reads an untrusted tar into memory. Nothing is written to disk, so nothing can escape."""
    tree: Tree = {}
    total = 0
    try:
        with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as tar:
            for info in tar:
                if info.isdir():
                    continue
                path = info.name.removeprefix("./")
                if not info.isreg():
                    raise SpecError(f"{path!r} is not a regular file")
                if not is_safe_path(path) or path in tree:
                    raise SpecError(f"unsafe or repeated path {path!r}")
                total += info.size
                if len(tree) >= max_files or total > max_bytes:
                    raise SpecError("the snapshot is too large")
                handle = tar.extractfile(info)
                assert handle is not None
                tree[path] = FileEntry(handle.read(), bool(info.mode & 0o100))
    except tarfile.TarError as error:
        raise SpecError(f"the snapshot is not a valid tar file: {error}") from error
    return tree
