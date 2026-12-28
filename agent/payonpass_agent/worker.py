"""Works on one job. Started by the wallet process, once per run.

It reads files of strangers and does what a model says, so it knows nothing worth stealing: no wallet key, no
API key, only a permit for a limited number of LLM calls. It reads ``spec.json`` and ``snapshot.tar`` from the
folder it is given, and leaves ``trace.json``, ``result.json`` and, if the work succeeded, ``patch.diff``.
"""

import json
import os
import sys
import threading
import time
from pathlib import Path

from payonpass_client.settings import create_logger
from payonpass_runner.execute import Environment
from payonpass_runner.snapshot import read_tar
from payonpass_runner.spec import validate_spec

from .conversation import Conversation
from .prompt import RULES, describe
from .proxy_client import ProxyClient
from .session import work
from .tools import Workspace
from .trace import Trace


def main(folder: Path) -> int:
    log = create_logger("agent-worker")
    order = json.loads(sys.stdin.buffer.readline())
    threading.Thread(target=_stop_with_parent, daemon=True).start()
    until = time.time() + order["seconds"]
    trace = Trace(folder / "trace.json", order["jobId"], order["run"])
    reason = "internal_error"
    try:
        spec = validate_spec(json.loads((folder / "spec.json").read_bytes()))
        base = read_tar((folder / "snapshot.tar").read_bytes())
        workspace = Workspace(spec, base, Environment(spec, base))
        proxy = ProxyClient(order["proxy"], order["permit"])
        reason = work(
            workspace,
            lambda messages, tools: proxy.complete(messages, tools, max(1, until - time.time())),
            trace,
            Conversation(RULES, describe(spec, workspace.list_files().output)),
            until,
        )
        if reason == "solved":
            (folder / "patch.diff").write_bytes(workspace.patch())
    except Exception:
        log.exception("the run failed")
    temporary = folder / "result.tmp"
    temporary.write_text(json.dumps({"stopReason": reason}), encoding="utf-8")
    temporary.replace(folder / "result.json")
    log.info("the run ended after %d steps: %s", len(trace), reason)
    return 0


def _stop_with_parent() -> None:
    """The wallet process keeps our stdin open. When it is gone, nobody would hand in the work."""
    # Not through sys.stdin: its lock would still be held when Python shuts down, which ends in a crash.
    os.read(0, 1)
    os._exit(1)


if __name__ == "__main__":
    sys.exit(main(Path(sys.argv[1])))
