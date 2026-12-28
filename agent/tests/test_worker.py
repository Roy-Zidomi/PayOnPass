"""The worker as a real process, with a real sandbox and a real proxy. Only the model is a stand-in."""

import json
import logging
import threading
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from payonpass_agent.ledger import Ledger
from payonpass_agent.model import Answer, Provider, ToolCall
from payonpass_agent.permit import Permit, sign
from payonpass_agent.proxy import Proxy, ProxyServer
from payonpass_agent.scripted import Scripted
from payonpass_agent.wallet import start_worker
from payonpass_runner import canonical
from payonpass_runner.snapshot import build_tar
from payonpass_runner.verify import verify
from samples import SampleTask

LOG = logging.getLogger("worker-test")
SECRET = b"a secret for tests"

pytestmark = pytest.mark.docker


class Model:
    name = "test-model"
    scripted = True

    def __init__(self, *commands: str) -> None:
        self.commands = list(commands)
        self.asked = threading.Event()
        self.answer = threading.Event()
        self.answer.set()

    def highest_cost(self, _messages: Any, _tools: Any) -> int:
        return 1000

    def complete(self, _run: str, _messages: Any, _tools: Any) -> Answer:
        self.asked.set()
        self.answer.wait(60)
        command = self.commands.pop(0) if self.commands else None
        name, given = ("run_command", {"command": command}) if command else ("give_up", {"reason": "done"})
        return Answer("", (ToolCall("call_1", name, json.dumps(given)),), 1000)


class Office:
    """Starts a proxy for each model, and workers that use it."""

    def __init__(self, folder: Path, task: SampleTask) -> None:
        self._folder = folder
        self._task = task
        self._servers: list[ProxyServer] = []

    def start(self, model: Provider) -> tuple[Any, Path, int]:
        folder = self._folder / f"run-{len(self._servers)}"
        folder.mkdir()
        ledger = Ledger(folder / "ledger.sqlite")
        proxy = Proxy(model, ledger, SECRET, LOG, job_limit=10**9, day_limit=10**9)
        server = ProxyServer(0, proxy, LOG)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        self._servers.append(server)
        (folder / "spec.json").write_bytes(canonical.canonical_json(self._task.spec))
        (folder / "snapshot.tar").write_bytes(build_tar(self._task.base))
        run = "5a0e5a4c-3f3d-4d7b-9f6e-0a4f3f1c2b1d"
        permit = Permit("31337:test:7", run, 10**9, int(time.time()) + 300)
        order = {
            "jobId": 7,
            "run": run,
            "seconds": 300,
            "proxy": f"http://127.0.0.1:{server.server_port}",
            "permit": sign(permit, SECRET),
        }
        return start_worker(folder, order), folder, server.server_port

    def close(self) -> None:
        for server in self._servers:
            server.shutdown()
            server.server_close()


@pytest.fixture
def office(tmp_path: Path, cart: SampleTask) -> Iterator[Office]:
    running = Office(tmp_path, cart)
    yield running
    running.close()


def outputs(folder: Path) -> list[str]:
    trace = json.loads((folder / "trace.json").read_text(encoding="utf-8"))
    return [step["output"] for step in trace["steps"]]


def test_AGN4_a_finished_run_leaves_a_patch_that_verifies(office: Office, cart: SampleTask) -> None:
    process, folder, _ = office.start(Scripted())
    assert process.wait(timeout=90) == 0, (folder / "worker.log").read_text()
    assert json.loads((folder / "result.json").read_text()) == {"stopReason": "solved"}
    patch = (folder / "patch.diff").read_bytes()
    evidence = verify(cart.spec, cart.base, patch, canonical.sha256(patch))
    assert evidence["verdict"] == "pass"
    total = len(evidence["tests"])
    before, after = (text.splitlines()[0] for text in outputs(folder) if "required tests pass." in text)
    assert before != after == f"{total} of {total} required tests pass."


def test_AGN2_every_command_gets_a_new_sandbox_without_secrets(
    office: Office, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name in ("PAYONPASS_AGENT_KEY", "PAYONPASS_LLM_SECRET", "GROQ_API_KEY", "DATABASE_URL"):
        monkeypatch.setenv(name, "canary-secret")
    model = Model(
        "env; cat /proc/*/environ | tr '\\0' '\\n'; echo MARK | tee /tmp/left src/left; ls src",
        "ls -A /tmp src; grep -r MARK /tmp src; echo looked",
        """
        for port in PORT 4311 2375; do
          for host in host.docker.internal 172.17.0.1 127.0.0.1; do
            timeout 2 bash -c "exec 3<>/dev/tcp/$host/$port" 2>/dev/null && echo reached
          done
        done
        echo tried
        """,
    )
    process, folder, port = office.start(model)
    model.commands[-1] = model.commands[-1].replace("PORT", str(port))
    assert process.wait(timeout=90) == 0, (folder / "worker.log").read_text()
    first, second, third, _ = outputs(folder)
    assert "HOME=/tmp" in first
    assert "left" in first
    everything = "".join(path.read_text(errors="replace") for path in folder.glob("*.json"))
    assert "canary" not in everything + (folder / "worker.log").read_text()
    assert "MARK" not in second
    assert "left" not in second
    assert second.endswith("looked\n")
    assert third.splitlines()[1:] == ["tried"]


def test_a_worker_ends_together_with_the_wallet_process(office: Office) -> None:
    model = Model()
    model.answer.clear()
    process, folder, _ = office.start(model)
    assert model.asked.wait(60)
    assert process.poll() is None
    process.stdin.close()
    assert process.wait(timeout=10) == 1
    assert not (folder / "result.json").exists()
    model.answer.set()
