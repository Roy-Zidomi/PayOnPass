import io
import subprocess
import tarfile
from pathlib import Path

import pytest

from payonpass_runner.errors import SpecError
from payonpass_runner.paths import is_protected, is_safe_path, matches
from payonpass_runner.snapshot import FileEntry, build_tar, read_tar
from payonpass_runner.source import snapshot_commit

URL = "https://github.com/example/repo"


@pytest.mark.parametrize("path", ["a", "src/a.ts", "a b/c", ".github/workflows/ci.yml", "é/ü.ts"])
def test_safe_paths(path: str) -> None:
    assert is_safe_path(path)


@pytest.mark.parametrize(
    "path", ["", "/a", "../a", "a/../b", "a//b", "a/", "./a", ".git/config", "a\\b", "a\nb"]
)
def test_unsafe_paths(path: str) -> None:
    assert not is_safe_path(path)


def test_star_stays_in_a_folder_and_two_stars_do_not() -> None:
    assert matches("test/a.ts", "test/*")
    assert not matches("test/deep/a.ts", "test/*")
    assert matches("test/deep/a.ts", "test/**")
    assert matches("a.test.ts", "**/*.test.ts")
    assert matches("x/y/a.test.ts", "**/*.test.ts")
    assert not matches("src/a+ts", "src/a.ts")


def test_files_that_configure_the_tests_are_always_protected() -> None:
    for path in ("package.json", "package-lock.json", "vitest.config.mts", ".npmrc", "x/node_modules/y/z.js"):
        assert is_protected(path, [])
    assert not is_protected("src/package.json.ts", [])


def test_equal_files_give_equal_bytes() -> None:
    a = {"b": FileEntry(b"2"), "a": FileEntry(b"1", executable=True)}
    b = {"a": FileEntry(b"1", executable=True), "b": FileEntry(b"2")}
    assert build_tar(a) == build_tar(b)
    assert read_tar(build_tar(a)) == a


def _tar(*members: tuple[tarfile.TarInfo, bytes]) -> bytes:
    buffer = io.BytesIO()
    with tarfile.open(fileobj=buffer, mode="w") as tar:
        for info, data in members:
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buffer.getvalue()


def test_hostile_archives_are_refused() -> None:
    link = tarfile.TarInfo("link")
    link.type, link.linkname = tarfile.SYMTYPE, "/etc/passwd"
    for archive in (
        _tar((tarfile.TarInfo("../escape"), b"x")),
        _tar((tarfile.TarInfo("a"), b"1"), (tarfile.TarInfo("a"), b"2")),
        _tar((link, b"")),
        b"not a tar file",
    ):
        with pytest.raises(SpecError):
            read_tar(archive)
    with pytest.raises(SpecError):
        read_tar(_tar((tarfile.TarInfo("big"), b"x" * 2000)), max_bytes=1000)


class Repo:
    def __init__(self, folder: Path) -> None:
        self.folder = folder
        self.git("init", "--quiet")

    def git(self, *args: str, stdin: bytes | None = None) -> str:
        config = ["-c", "core.autocrlf=false", "-c", "user.name=t", "-c", "user.email=t@example.com"]
        command = ["git", *config, *args]
        done = subprocess.run(command, cwd=self.folder, input=stdin, capture_output=True, check=True)
        return done.stdout.decode().strip()

    def commit(self) -> str:
        self.git("commit", "--quiet", "--allow-empty", "-m", "commit")
        return self.git("rev-parse", "HEAD")


@pytest.fixture
def repo(tmp_path: Path) -> Repo:
    return Repo(tmp_path)


def test_snapshot_reads_one_folder_of_one_commit(repo: Repo) -> None:
    (repo.folder / "app").mkdir()
    (repo.folder / "app" / "a.ts").write_bytes(b"old\r\n")
    (repo.folder / "readme").write_bytes(b"outside")
    repo.git("add", "--all")
    commit = repo.commit()
    (repo.folder / "app" / "a.ts").write_bytes(b"new")
    repo.git("add", "--all")
    repo.commit()
    assert snapshot_commit(URL, commit, "app", repo.folder) == {"a.ts": FileEntry(b"old\r\n")}
    assert set(snapshot_commit(URL, commit, "", repo.folder)) == {"app/a.ts", "readme"}


@pytest.mark.parametrize("mode", ["120000", "160000"])
def test_snapshot_refuses_links_and_submodules(repo: Repo, mode: str) -> None:
    blob = repo.git("hash-object", "-w", "--stdin", stdin=b"/etc/passwd")
    target = blob if mode == "120000" else "1" * 40
    repo.git("update-index", "--add", "--cacheinfo", f"{mode},{target},link")
    with pytest.raises(SpecError, match="links and submodules"):
        snapshot_commit(URL, repo.commit(), "", repo.folder)


def test_snapshot_reports_what_does_not_exist(repo: Repo) -> None:
    commit = repo.commit()
    with pytest.raises(SpecError):
        snapshot_commit(URL, "f" * 40, "", repo.folder)
    with pytest.raises(SpecError):
        snapshot_commit(URL, commit, "missing", repo.folder)


@pytest.mark.parametrize(
    "url",
    [
        "http://github.com/a/b",
        "https://github.com.evil.test/a/b",
        "https://github.com/a/..",
        "https://user:pass@github.com/a/b",
        "file:///etc",
        "ext::sh -c id",
        "https://github.com/a/b\n",
        "--upload-pack=id",
    ],
)
def test_snapshot_only_reads_github(url: str) -> None:
    with pytest.raises(SpecError):
        snapshot_commit(url, "0" * 40)
