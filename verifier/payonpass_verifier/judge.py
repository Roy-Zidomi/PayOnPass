"""Gets the files of a job and lets the runner judge the patch, in a process without any secret."""

import json
import subprocess
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path
from typing import Any

from payonpass_client.settings import child_environment
from payonpass_client.storage import PublicStorage, StorageUnavailable
from payonpass_runner import canonical
from payonpass_runner.process import run

MAX_SECONDS = 30 * 60
MAX_EVIDENCE_BYTES = 4 * 1024 * 1024

type Evidence = dict[str, Any]
type Judge = Callable[[str, str], Evidence]


class NotYet(RuntimeError):
    """There is no vote to cast now. Trying again later may help."""


class Judgement:
    """Decides which files count as missing and starts the runner."""

    def __init__(self, storage: PublicStorage) -> None:
        self._storage = storage

    def __call__(self, spec_hash: str, deliverable: str) -> Evidence:
        """Returns the evidence. Raises ``NotYet`` when this node cannot tell."""
        try:
            return self._judge(spec_hash, deliverable)
        except StorageUnavailable as error:
            raise NotYet(f"the storage is not available: {error}") from error

    def _judge(self, spec_hash: str, deliverable: str) -> Evidence:
        data = self._storage.spec(spec_hash)
        # Without the specification there is no way to say what the job was. If nobody publishes it, the
        # round ends without a verdict and the client gets everything back.
        if data is None:
            raise NotYet("the specification is not published")
        try:
            spec = json.loads(data)
            wanted = str(spec["repo"]["snapshotSha256"])
        except (ValueError, KeyError, TypeError) as error:
            raise NotYet("the storage gave a broken specification") from error
        if canonical.spec_hash(spec) != spec_hash:
            raise NotYet("the storage gave another specification")

        snapshot = self._storage.artifact(wanted)
        if snapshot is not None and canonical.sha256(snapshot)[2:] != wanted:
            # The hash proves that the storage is wrong, not that the snapshot is gone.
            raise NotYet("the storage gave another snapshot")
        # A patch that is missing or has other content counts as not delivered (PRD 6.2). The runner decides.
        patch = self._storage.artifact(deliverable)
        return self._run(spec, snapshot, patch, deliverable)

    def _run(self, spec: Any, snapshot: bytes | None, patch: bytes | None, deliverable: str) -> Evidence:
        with tempfile.TemporaryDirectory(prefix="payonpass-verify-", ignore_cleanup_errors=True) as name:
            folder = Path(name)
            (folder / "spec.json").write_bytes(canonical.canonical_json(spec))
            args = [f"--spec={folder / 'spec.json'}", f"--deliverable={deliverable}"]
            for option, content in (("snapshot", snapshot), ("patch", patch)):
                if content is not None:
                    (folder / option).write_bytes(content)
                    args.append(f"--{option}={folder / option}")
            try:
                done = run(
                    [sys.executable, "-m", "payonpass_runner", "verify", *args],
                    timeout=MAX_SECONDS,
                    max_stdout=MAX_EVIDENCE_BYTES,
                    env=child_environment(),
                    cwd=folder,
                )
            except subprocess.TimeoutExpired as error:
                raise NotYet("the runner took too long") from error
        answer = json.loads(done.stdout) if done.stdout else {}
        if done.code != 0:
            raise NotYet(f"the runner stopped with code {done.code}: {answer.get('error') or done.stderr}")
        evidence: Evidence = answer["evidence"]
        return evidence
