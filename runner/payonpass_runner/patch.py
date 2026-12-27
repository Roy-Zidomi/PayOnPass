"""A small, strict reader and writer for git-style patches.

``git apply`` searches for a place where a hunk fits. Two git versions may search differently, and running git
on an untrusted patch is a larger risk than needed. This module accepts plain text changes that fit exactly
where they say they do, and nothing else: no renames, no mode changes, no links, no binary data.
"""

import difflib
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field

from .errors import PatchError
from .paths import is_protected, is_safe_path
from .snapshot import FileEntry, Tree

MAX_PATCH_BYTES = 1024 * 1024
MAX_FILES = 200
_HUNK = re.compile(rb"^@@ -(\d{1,9})(?:,(\d{1,9}))? \+(\d{1,9})(?:,(\d{1,9}))? @@(?: .*)?$")
_NO_NEWLINE = b"\\ No newline at end of file"
_MODES = {b"100644": False, b"100755": True}


@dataclass(slots=True)
class Hunk:
    old_start: int
    old_count: int
    new_count: int
    lines: list[tuple[bytes, bytes]] = field(default_factory=list)


@dataclass(slots=True)
class FileChange:
    path: str
    created: bool = False
    deleted: bool = False
    executable: bool = False
    hunks: list[Hunk] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class Patch:
    changes: tuple[FileChange, ...]

    @property
    def files(self) -> list[str]:
        return sorted(change.path for change in self.changes)

    @property
    def changed_lines(self) -> int:
        return sum(
            1 for change in self.changes for hunk in change.hunks for op, _ in hunk.lines if op != b" "
        )


def _malformed(message: str) -> PatchError:
    return PatchError("patch_malformed", message)


def parse_patch(data: bytes) -> Patch:
    if len(data) > MAX_PATCH_BYTES:
        raise _malformed("the patch is larger than 1 MiB")
    lines = data.split(b"\n")
    if lines and lines[-1] == b"":
        lines.pop()
    changes: list[FileChange] = []
    index = 0
    while index < len(lines):
        change, index = _parse_file(lines, index)
        changes.append(change)
        if len(changes) > MAX_FILES:
            raise _malformed(f"the patch touches more than {MAX_FILES} files")
    if not changes:
        raise _malformed("the patch is empty")
    if len({change.path for change in changes}) != len(changes):
        raise _malformed("a file appears twice")
    return Patch(tuple(changes))


def _parse_file(lines: list[bytes], index: int) -> tuple[FileChange, int]:
    header = lines[index]
    if not header.startswith(b"diff --git "):
        raise _malformed(f"line {index + 1}: expected 'diff --git'")
    change = FileChange(path=_path_from_header(header[len(b"diff --git ") :]))
    index += 1

    while index < len(lines) and not lines[index].startswith((b"diff --git ", b"--- ")):
        line = lines[index]
        if line.startswith((b"new file mode ", b"deleted file mode ")):
            mode = line.rsplit(b" ", 1)[1]
            if mode not in _MODES:
                raise _malformed("only regular files can be created or deleted")
            change.created = line.startswith(b"new")
            change.deleted = not change.created
            change.executable = _MODES[mode]
        elif not line.startswith(b"index "):
            raise _malformed(f"line {index + 1}: renames, mode changes and binary data are not supported")
        index += 1

    if index < len(lines) and lines[index].startswith(b"--- "):
        if index + 1 >= len(lines) or not lines[index + 1].startswith(b"+++ "):
            raise _malformed(f"line {index + 2}: expected '+++'")
        old = _path_from_marker(lines[index][4:], b"a/")
        new = _path_from_marker(lines[index + 1][4:], b"b/")
        expected = (None if change.created else change.path, None if change.deleted else change.path)
        if (old, new) != expected:
            raise _malformed(f"line {index + 1}: file names do not match the header")
        index += 2
        while index < len(lines) and lines[index].startswith(b"@@ "):
            hunk, index = _parse_hunk(lines, index)
            change.hunks.append(hunk)
        if not change.hunks:
            raise _malformed(f"line {index}: a change without hunks")
    elif not (change.created or change.deleted):
        raise _malformed(f"{change.path}: nothing changes")
    return change, index


def _parse_hunk(lines: list[bytes], index: int) -> tuple[Hunk, int]:
    match = _HUNK.match(lines[index])
    if not match:
        raise _malformed(f"line {index + 1}: broken hunk header")
    old_start, old_count, _, new_count = (int(g) if g is not None else 1 for g in match.groups())
    hunk = Hunk(old_start, old_count, new_count)
    index += 1
    old_left, new_left = old_count, new_count
    while old_left or new_left:
        if index >= len(lines):
            raise _malformed("the patch ends inside a hunk")
        line = lines[index]
        op, text = line[:1], line[1:]
        if op == b"" and old_left and new_left:
            op = b" "  # Some tools strip the space of an empty context line.
        if op not in (b" ", b"-", b"+"):
            raise _malformed(f"line {index + 1}: unexpected text inside a hunk")
        old_left -= op != b"+"
        new_left -= op != b"-"
        if old_left < 0 or new_left < 0:
            raise _malformed(f"line {index + 1}: more lines than the hunk header says")
        index += 1
        newline = b"\n"
        if index < len(lines) and lines[index] == _NO_NEWLINE:
            newline = b""
            index += 1
        hunk.lines.append((op, text + newline))
    return hunk, index


def _path_from_header(text: bytes) -> str:
    if text.startswith(b'"'):
        # Quoted names never contain a bare quote, so the first half ends at the first `" "b/`.
        first, separator, second = text.partition(b'" "')
        if not separator:
            raise _malformed("cannot read the file name")
        return _clean(_unquote(first + b'"'), b"a/", _unquote(b'"' + second), b"b/")
    # Renames are not allowed, so both halves are the same name: `a/NAME b/NAME`.
    half = (len(text) - 1) // 2
    return _clean(text[:half], b"a/", text[half + 1 :], b"b/")


def _clean(old: bytes, old_prefix: bytes, new: bytes, new_prefix: bytes) -> str:
    if not old.startswith(old_prefix) or not new.startswith(new_prefix) or old[2:] != new[2:]:
        raise _malformed("cannot read the file name, or the patch renames a file")
    return _decode(old[2:])


def _path_from_marker(text: bytes, prefix: bytes) -> str | None:
    text = text.removesuffix(b"\t")
    if text == b"/dev/null":
        return None
    if text.startswith(b'"'):
        text = _unquote(text)
    if not text.startswith(prefix):
        raise _malformed("file names must start with a/ and b/")
    return _decode(text[2:])


def _decode(raw: bytes) -> str:
    try:
        path = raw.decode("utf-8")
    except UnicodeDecodeError as error:
        raise _malformed("file names must be UTF-8") from error
    if not is_safe_path(path):
        raise _malformed(f"unsafe path {path!r}")
    return path


def _unquote(text: bytes) -> bytes:
    if len(text) < 2 or not text.endswith(b'"'):
        raise _malformed("broken quoted file name")
    escapes = {b"n": b"\n", b"t": b"\t", b"r": b"\r", b'"': b'"', b"\\": b"\\"}

    def replace(match: re.Match[bytes]) -> bytes:
        code = match.group(1)
        if code.isdigit():
            return bytes([int(code, 8) & 0xFF])
        if code not in escapes:
            raise _malformed("broken quoted file name")
        return escapes[code]

    return re.sub(rb"\\([0-7]{3}|.)", replace, text[1:-1])


def apply_patch(tree: Mapping[str, FileEntry], patch: Patch) -> Tree:
    """Returns a new tree. Fails unless every hunk fits exactly where it says it does."""
    result = dict(tree)
    for change in patch.changes:
        current = tree.get(change.path)
        if change.created:
            if current is not None:
                raise _misfit(change.path, "already exists")
            _refuse_file_as_folder(result, change.path)
            result[change.path] = FileEntry(_apply_hunks(change, b""), change.executable)
            continue
        if current is None:
            raise _misfit(change.path, "does not exist")
        data = _apply_hunks(change, current.data)
        if change.deleted:
            if data:
                raise _misfit(change.path, "is deleted but some lines remain")
            del result[change.path]
        else:
            result[change.path] = FileEntry(data, current.executable)
    return result


def _misfit(path: str, message: str) -> PatchError:
    return PatchError("patch_does_not_apply", f"{path} {message}")


def _refuse_file_as_folder(tree: Mapping[str, FileEntry], path: str) -> None:
    parts = path.split("/")
    parents = {"/".join(parts[:i]) for i in range(1, len(parts))}
    if parents & tree.keys() or any(existing.startswith(path + "/") for existing in tree):
        raise _misfit(path, "clashes with an existing file or folder")


def _apply_hunks(change: FileChange, data: bytes) -> bytes:
    source = data.splitlines(keepends=True) if b"\r" not in data else _split_keep(data)
    output: list[bytes] = []
    position = 0
    for hunk in change.hunks:
        # With no old lines the header names the line before the insertion.
        start = hunk.old_start - 1 if hunk.old_count else hunk.old_start
        if start < position or start > len(source):
            raise _misfit(change.path, "has a hunk outside the file or out of order")
        output += source[position:start]
        position = start
        for op, text in hunk.lines:
            if op == b"+":
                output.append(text)
                continue
            if position >= len(source) or source[position] != text:
                raise _misfit(change.path, f"differs from the patch at line {position + 1}")
            if op == b" ":
                output.append(text)
            position += 1
    output += source[position:]
    if any(not line.endswith(b"\n") for line in output[:-1]):
        raise _misfit(change.path, "would join two lines")
    return b"".join(output)


def _split_keep(data: bytes) -> list[bytes]:
    """Splits after LF only. ``bytes.splitlines`` would also split at a lone CR."""
    parts = data.split(b"\n")
    lines = [part + b"\n" for part in parts[:-1]]
    return [*lines, parts[-1]] if parts[-1] else lines


def protected_files(patch: Patch, patterns: Iterable[str]) -> list[str]:
    patterns = tuple(patterns)
    return [path for path in patch.files if is_protected(path, patterns)]


def restore_protected(
    base: Mapping[str, FileEntry], tree: Mapping[str, FileEntry], patterns: Iterable[str]
) -> Tree:
    """Puts every protected path back to its original content before tests run (PRD 8.2)."""
    patterns = tuple(patterns)
    kept = {path: entry for path, entry in tree.items() if not is_protected(path, patterns)}
    return kept | {path: entry for path, entry in base.items() if is_protected(path, patterns)}


def make_patch(old: Mapping[str, FileEntry], new: Mapping[str, FileEntry]) -> bytes:
    """Writes the difference between two trees in the form ``parse_patch`` accepts."""
    out: list[bytes] = []
    for path in sorted(old.keys() | new.keys()):
        before, after = old.get(path), new.get(path)
        if before is not None and after is not None and before.data == after.data:
            continue
        name = path.encode("utf-8")
        out.append(b"diff --git a/%s b/%s\n" % (name, name))
        if before is None and after is not None:
            out.append(b"new file mode %s\n" % (b"100755" if after.executable else b"100644"))
        elif after is None and before is not None:
            out.append(b"deleted file mode %s\n" % (b"100755" if before.executable else b"100644"))
        a = _split_keep(before.data) if before else []
        b = _split_keep(after.data) if after else []
        if not a and not b:
            continue
        tail = b"\t" if b" " in name else b""
        out.append(b"--- %s\n" % (b"a/" + name + tail if before else b"/dev/null"))
        out.append(b"+++ %s\n" % (b"b/" + name + tail if after else b"/dev/null"))
        out += _hunks(a, b)
    return b"".join(out)


def _hunks(a: list[bytes], b: list[bytes]) -> list[bytes]:
    out: list[bytes] = []

    def emit(op: bytes, line: bytes) -> None:
        out.append(op + line)
        if not line.endswith(b"\n"):
            out.append(b"\n" + _NO_NEWLINE + b"\n")

    matcher = difflib.SequenceMatcher(None, a, b, autojunk=False)
    for group in matcher.get_grouped_opcodes(3):
        a1, a2, b1, b2 = group[0][1], group[-1][2], group[0][3], group[-1][4]
        old_start = a1 + 1 if a2 > a1 else a1
        new_start = b1 + 1 if b2 > b1 else b1
        out.append(b"@@ -%d,%d +%d,%d @@\n" % (old_start, a2 - a1, new_start, b2 - b1))
        for tag, i1, i2, j1, j2 in group:
            if tag == "equal":
                for line in a[i1:i2]:
                    emit(b" ", line)
                continue
            for line in a[i1:i2]:
                emit(b"-", line)
            for line in b[j1:j2]:
                emit(b"+", line)
    return out
