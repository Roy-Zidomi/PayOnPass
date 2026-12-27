"""Installs dependencies from the lockfile, once per lockfile, before any repo code runs.

This is the only step with a network. It sees two files, package.json and package-lock.json. It never runs
install scripts, and it only downloads from the public npm registry with an integrity hash
(docs/decisions/0004).
"""

import hashlib
import json
import re
import subprocess
import time
from collections.abc import Mapping
from typing import Any

from .errors import EnvironmentUnavailable, InfrastructureError, SpecError
from .sandbox import DEPS_MARKER, docker
from .snapshot import FileEntry, build_tar

REGISTRY = "https://registry.npmjs.org/"
_INSTALL_TIMEOUT = 900
# npm error codes that mean the same for every verifier, now and later.
_PERMANENT = {"E404", "ETARGET", "EINTEGRITY", "EUSAGE", "EBADPLATFORM", "ENOTSUP", "EJSONPARSE"}

_INSTALL = f"""
set -e
mkdir -p app && cd app && rm -rf node_modules
tar -xf -
npm ci --ignore-scripts --no-audit --no-fund --no-update-notifier --cache /tmp/npm
mkdir -p node_modules/.vite node_modules/.vite-temp
touch {DEPS_MARKER}
"""


def check_lockfile(tree: Mapping[str, FileEntry]) -> tuple[bytes, bytes]:
    """Refuses lockfiles that would make npm fetch from anywhere but the public registry."""
    manifest, lock = tree.get("package.json"), tree.get("package-lock.json")
    if manifest is None or lock is None:
        raise SpecError("the task folder needs package.json and package-lock.json")
    if any(path.startswith("node_modules/") for path in tree):
        raise SpecError("the repo must not contain node_modules")
    try:
        parsed: Any = json.loads(lock.data)
        packages: Any = parsed["packages"]
        entries = [(name, dict(entry)) for name, entry in packages.items() if name]
        json.loads(manifest.data)
    except (ValueError, KeyError, TypeError, AttributeError) as error:
        raise SpecError("package-lock.json must be a valid lockfile, version 2 or 3") from error
    for name, entry in entries:
        resolved = entry.get("resolved")
        if entry.get("inBundle"):
            continue
        if entry.get("link") or not isinstance(resolved, str) or not resolved.startswith(REGISTRY):
            raise SpecError(f"{name}: dependencies must come from {REGISTRY}")
        if not isinstance(entry.get("integrity"), str):
            raise SpecError(f"{name}: the lockfile has no integrity hash")
    return manifest.data, lock.data


def volume_name(image: str, manifest: bytes, lock: bytes) -> str:
    digest = hashlib.sha256()
    for part in (b"v1", image.encode(), manifest, lock):
        digest.update(len(part).to_bytes(8, "big") + part)
    return f"payonpass-deps-{digest.hexdigest()[:32]}"


def install(image: str, manifest: bytes, lock: bytes) -> str:
    """Fills the volume and returns its name. Safe to call from several processes at once."""
    volume = volume_name(image, manifest, lock)
    files = build_tar({"package.json": FileEntry(manifest), "package-lock.json": FileEntry(lock)})
    args = [
        "run",
        "--rm",
        "--interactive",
        # The name doubles as a lock: a second container with the same name cannot start.
        "--name",
        volume.replace("deps", "install"),
        "--label",
        "payonpass=install",
        "--pull",
        "never",
        "--read-only",
        "--user",
        "1000:1000",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--memory",
        "2g",
        "--pids-limit",
        "512",
        "--tmpfs",
        "/tmp:rw,exec,size=1g,mode=1777",  # noqa: S108 - a path inside the container
        # /home/node belongs to user 1000 in the image, and a new volume takes over that owner.
        "--volume",
        f"{volume}:/home/node",
        "--workdir",
        "/home/node",
        "--env",
        "HOME=/tmp",
        "--entrypoint",
        "bash",
        image,
        "-c",
        _INSTALL,
    ]
    deadline = time.monotonic() + _INSTALL_TIMEOUT
    while time.monotonic() < deadline:
        try:
            done = docker(args, stdin=files, timeout=_INSTALL_TIMEOUT)
        except subprocess.TimeoutExpired as error:
            docker(["kill", volume.replace("deps", "install")], timeout=60)
            raise InfrastructureError("installing dependencies took too long") from error
        if done.code == 0:
            return volume
        if done.code == 125 and "is already in use" in done.stderr:
            time.sleep(1)
            if _is_complete(image, volume):
                return volume
            continue
        code = re.search(r"npm (?:error|ERR!) code (\w+)", done.stderr)
        if code and code.group(1) in _PERMANENT:
            raise EnvironmentUnavailable("dependencies_unavailable", done.stderr[:500])
        raise InfrastructureError(f"cannot install dependencies: {done.stderr[:500]}")
    raise InfrastructureError("another process is still installing the same dependencies")


def _is_complete(image: str, volume: str) -> bool:
    check = ["run", "--rm", "--network", "none", "--pull", "never", "--volume", f"{volume}:/home/node:ro"]
    done = docker([*check, "--entrypoint", "test", image, "-f", f"/home/node/app/{DEPS_MARKER}"], timeout=60)
    return done.code == 0
