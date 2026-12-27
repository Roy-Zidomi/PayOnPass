"""Repo paths and path patterns."""

import re
from collections.abc import Iterable
from functools import lru_cache

MAX_PATH_LENGTH = 300

# Dependencies are installed from these files before the network is closed, and the test runner is
# configured by them. A patch that could change them could change what is being tested.
ALWAYS_PROTECTED = (
    "package.json",
    "package-lock.json",
    "npm-shrinkwrap.json",
    ".npmrc",
    "vitest.config.*",
    "vitest.workspace.*",
    "vite.config.*",
    "**/node_modules/**",
)


def is_safe_path(path: str) -> bool:
    """True for a plain relative POSIX path that stays inside the workspace."""
    if not path or len(path) > MAX_PATH_LENGTH or path.startswith("/") or "\\" in path:
        return False
    if any(ord(char) < 0x20 or ord(char) == 0x7F for char in path):
        return False
    return all(part not in ("", ".", "..") and part.lower() != ".git" for part in path.split("/"))


@lru_cache(maxsize=512)
def _compile(pattern: str) -> re.Pattern[str]:
    out = []
    i = 0
    while i < len(pattern):
        if pattern.startswith("**/", i):
            out.append("(?:[^/]+/)*")
            i += 3
        elif pattern.startswith("**", i):
            out.append(".*")
            i += 2
        elif pattern[i] == "*":
            out.append("[^/]*")
            i += 1
        else:
            out.append(re.escape(pattern[i]))
            i += 1
    return re.compile("".join(out), re.DOTALL)


def matches(path: str, pattern: str) -> bool:
    """``*`` stays inside a folder, ``**`` crosses folders."""
    return _compile(pattern).fullmatch(path) is not None


def is_protected(path: str, patterns: Iterable[str]) -> bool:
    return any(matches(path, pattern) for pattern in (*ALWAYS_PROTECTED, *patterns))
