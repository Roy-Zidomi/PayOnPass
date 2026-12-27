import random
import subprocess
from pathlib import Path

import pytest

from payonpass_runner.errors import PatchError
from payonpass_runner.patch import apply_patch, make_patch, parse_patch, protected_files, restore_protected
from payonpass_runner.snapshot import FileEntry, Tree

BASE: Tree = {"src/a.ts": FileEntry(b"one\ntwo\nthree\nfour\nfive\n")}

CHANGE = b"""diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 one
-two
+TWO
+two and a half
 three
"""


def apply(patch: bytes, base: Tree = BASE) -> Tree:
    return apply_patch(base, parse_patch(patch))


def test_applies_a_change() -> None:
    assert apply(CHANGE)["src/a.ts"].data == b"one\nTWO\ntwo and a half\nthree\nfour\nfive\n"
    assert parse_patch(CHANGE).changed_lines == 3
    assert parse_patch(CHANGE).files == ["src/a.ts"]


def test_creates_and_deletes_files() -> None:
    created = b"""diff --git a/new.ts b/new.ts
new file mode 100755
--- /dev/null
+++ b/new.ts
@@ -0,0 +1,2 @@
+hello
+world
\\ No newline at end of file
"""
    tree = apply(created)
    assert tree["new.ts"] == FileEntry(b"hello\nworld", executable=True)
    assert apply(make_patch(tree, BASE), tree) == BASE


@pytest.mark.parametrize(
    ("name", "patch"),
    [
        ("empty", b""),
        ("text before the first file", b"hello\n" + CHANGE),
        ("rename", CHANGE.replace(b"b/src/a.ts\nindex", b"b/src/b.ts\nindex")),
        ("mode change", b"diff --git a/src/a.ts b/src/a.ts\nold mode 100644\nnew mode 100755\n"),
        (
            "link",
            b"diff --git a/l b/l\nnew file mode 120000\n"
            b"--- /dev/null\n+++ b/l\n@@ -0,0 +1 @@\n+/etc/passwd\n",
        ),
        ("binary", b"diff --git a/x b/x\nindex 1..2 100644\nGIT binary patch\nliteral 1\nIcmZ\n"),
        ("path outside", CHANGE.replace(b"src/a.ts", b"../../a.ts")),
        ("absolute path", CHANGE.replace(b"src/a.ts", b"/etc/passwd")),
        ("git folder", CHANGE.replace(b"src/a.ts", b".git/hooks/pre-commit")),
        ("git folder in capitals", CHANGE.replace(b"src/a.ts", b"x/.GIT/config")),
        ("backslash", CHANGE.replace(b"src/a.ts", b"src\\a.ts")),
        ("quoted traversal", CHANGE.replace(b"a/src/a.ts b/src/a.ts", b'"a/\\056\\056/x" "b/\\056\\056/x"')),
        ("other name in marker", CHANGE.replace(b"+++ b/src/a.ts", b"+++ b/src/b.ts")),
        ("same file twice", CHANGE + CHANGE),
        ("hunk too short", CHANGE.replace(b" three\n", b"")),
        ("hunk too long", CHANGE.replace(b"-1,3 +1,4", b"-1,2 +1,3")),
        ("huge line number", CHANGE.replace(b"-1,3", b"-99999999999999999999,3")),
        ("no change", b"diff --git a/src/a.ts b/src/a.ts\n"),
    ],
)
def test_refuses_anything_unusual(name: str, patch: bytes) -> None:
    with pytest.raises(PatchError) as error:
        apply(patch)
    assert error.value.reason == "patch_malformed", name


@pytest.mark.parametrize(
    ("name", "patch"),
    [
        ("other text", CHANGE.replace(b"-two", b"-zwei")),
        ("right text, wrong line", CHANGE.replace(b"-1,3 +1,4", b"-2,3 +2,4")),
        ("past the end", CHANGE.replace(b"-1,3 +1,4", b"-900,3 +900,4")),
        ("unknown file", CHANGE.replace(b"src/a.ts", b"src/z.ts")),
        ("create over a file", b"diff --git a/src/a.ts b/src/a.ts\nnew file mode 100644\n"),
        ("file where a folder is", b"diff --git a/src b/src\nnew file mode 100644\n"),
        ("folder where a file is", b"diff --git a/src/a.ts/b b/src/a.ts/b\nnew file mode 100644\n"),
        (
            "partial delete",
            CHANGE.replace(b"index 1111111..2222222 100644", b"deleted file mode 100644").replace(
                b"+++ b/src/a.ts", b"+++ /dev/null"
            ),
        ),
    ],
)
def test_never_searches_for_another_place(name: str, patch: bytes) -> None:
    with pytest.raises(PatchError) as error:
        apply(patch)
    assert error.value.reason == "patch_does_not_apply", name


def test_keeps_carriage_returns() -> None:
    base = {"a.txt": FileEntry(b"x\r\ny\rz\r\nlast")}
    changed = {"a.txt": FileEntry(b"x\r\ny\rZ\r\nlast\r\n")}
    assert apply(make_patch(base, changed), base) == changed


def test_protected_paths_are_found_and_restored() -> None:
    tree = {
        "src/a.ts": FileEntry(b"code\n"),
        "test/a.test.ts": FileEntry(b"test\n"),
        "package.json": FileEntry(b"{}\n"),
    }
    changed = {
        "src/a.ts": FileEntry(b"new code\n"),
        "test/a.test.ts": FileEntry(b"weaker test\n"),
        "test/fake.test.ts": FileEntry(b"always green\n"),
        "package.json": FileEntry(b'{"type": "module"}\n'),
        "vitest.config.ts": FileEntry(b"export default {}\n"),
    }
    patch = parse_patch(make_patch(tree, changed))
    assert protected_files(patch, ["test/**"]) == [
        "package.json",
        "test/a.test.ts",
        "test/fake.test.ts",
        "vitest.config.ts",
    ]
    assert restore_protected(tree, changed, ["test/**"]) == tree | {"src/a.ts": changed["src/a.ts"]}


def _random_edit(rng: random.Random, tree: Tree) -> Tree:
    """Changes, adds and removes lines and files, with and without a final newline."""
    result = dict(tree)
    for path in list(result):
        lines = result[path].data.splitlines(keepends=True)
        for _ in range(rng.randrange(4)):
            at = rng.randrange(len(lines) + 1)
            if rng.random() < 0.5 and at < len(lines):
                del lines[at : at + rng.randrange(1, 4)]
            else:
                lines.insert(
                    at, rng.choice([b"\n", b"  indented\n", b"-- dashes\n", b"++ plus\n", b"@@ at\n"])
                )
        data = b"".join(line if line.endswith(b"\n") else line + b"\n" for line in lines)
        result[path] = FileEntry(data.removesuffix(b"\n") if data and rng.random() < 0.2 else data)
    if rng.random() < 0.3:
        result.pop(rng.choice(list(result)))
    if rng.random() < 0.5:
        result[f"new folder/file {rng.randrange(100)}.ts"] = FileEntry(b"fresh\nfile\n")
    return result


def _git(folder: Path, *args: str, stdin: bytes | None = None) -> bytes:
    config = ["-c", "core.autocrlf=false", "-c", "core.fileMode=false", "-c", "core.quotePath=true"]
    done = subprocess.run(["git", *config, *args], cwd=folder, input=stdin, capture_output=True, check=True)
    return done.stdout


def _write(folder: Path, tree: Tree) -> None:
    for path, entry in tree.items():
        (folder / path).parent.mkdir(parents=True, exist_ok=True)
        (folder / path).write_bytes(entry.data)


def _read(folder: Path) -> dict[str, bytes]:
    files = (path for path in folder.rglob("*") if path.is_file() and ".git" not in path.parts)
    return {path.relative_to(folder).as_posix(): path.read_bytes() for path in files}


@pytest.mark.parametrize("seed", range(12))
def test_agrees_with_git(seed: int, tmp_path: Path) -> None:
    """A patch from git gives the same files here, and a patch from here gives the same files in git."""
    rng = random.Random(seed)
    old: Tree = {
        f"src/{name}": FileEntry(
            b"".join(b"line %d\n" % rng.randrange(30) for _ in range(rng.randrange(5, 60)))
        )
        for name in ("a.ts", "bé.ts", "c d.ts")
    }
    new = _random_edit(rng, old)

    _git(tmp_path, "init", "--quiet")
    _write(tmp_path, old)
    _git(tmp_path, "add", "--all")
    _git(tmp_path, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "--quiet", "-m", "old")
    for path in old.keys() - new.keys():
        (tmp_path / path).unlink()
    _write(tmp_path, new)
    _git(tmp_path, "add", "--all")
    from_git = _git(tmp_path, "diff", "--cached", "--no-renames", "--no-color", "--no-ext-diff")
    contents = {path: entry.data for path, entry in new.items()}
    if not from_git:
        assert contents == {path: entry.data for path, entry in old.items()}
        return
    assert {path: entry.data for path, entry in apply(from_git, old).items()} == contents

    _git(tmp_path, "reset", "--quiet", "--hard")
    _git(tmp_path, "apply", "-", stdin=make_patch(old, new))
    assert _read(tmp_path) == contents
