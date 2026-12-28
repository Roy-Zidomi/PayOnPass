"""The record of a run that everybody can read afterwards (AGN-5). Format: packages/shared/src/trace.ts."""

import re
import time
from pathlib import Path
from typing import Any

from payonpass_runner import canonical

from .tools import clip

MAX_INPUT = 4_000
HIDDEN = "[hidden]"
# The worker has no secrets of its own. But a repo can contain some, and the trace is public.
_SECRETS = re.compile(
    r"""
    -----BEGIN[ ][A-Z ]*PRIVATE[ ]KEY-----.*?(?:-----END[ ][A-Z ]*PRIVATE[ ]KEY-----|\Z)
    | \b(?:sk|pk|rk|gsk|ghp|gho|ghu|ghs|ghr|glpat|npm|xox[abprs])[-_][A-Za-z0-9_-]{16,}
    | \bgithub_pat_[A-Za-z0-9_]{20,}
    | \b(?:AKIA|ASIA)[A-Z0-9]{16}\b
    | \bAIza[A-Za-z0-9_-]{35}
    | (?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]+
    | \b(?:0x)?[0-9a-fA-F]{64}\b
    | (?<=://)[^\s:/@]+:[^\s/@]+(?=@)
    """,
    re.VERBOSE | re.DOTALL,
)


class Trace:
    """Written to the disk after every step, so that a run that is stopped still leaves its trace."""

    def __init__(self, path: Path, job_id: int, run: str) -> None:
        self._path = path
        self._data: dict[str, Any] = {
            "schemaVersion": "1.0",
            "jobId": str(job_id),
            "runId": run,
            "steps": [],
        }
        self._save()

    def __len__(self) -> int:
        return len(self._data["steps"])

    def add(self, tool: str | None, given: dict[str, str], output: str, started: float, cost: str) -> None:
        self._data["steps"].append(
            {
                "tool": tool,
                "input": {key: clip(hide_secrets(value), MAX_INPUT) for key, value in given.items()},
                # First hidden, then shortened. The other way round could cut a secret in half.
                "output": clip(hide_secrets(output)),
                "startedAt": int(started),
                "durationMs": max(0, int((time.time() - started) * 1000)),
                "costUsd": cost,
            }
        )
        self._save()

    def _save(self) -> None:
        temporary = self._path.with_suffix(".tmp")
        temporary.write_bytes(canonical.canonical_json(self._data))
        temporary.replace(self._path)


def hide_secrets(text: str) -> str:
    return _SECRETS.sub(HIDDEN, text)
