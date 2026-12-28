"""Which files a verifier accepts, and what it says about a real patch."""

import json
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, HTTPServer
from typing import Any

import pytest

from payonpass_client.settings import ROOT, child_environment
from payonpass_runner import canonical
from payonpass_runner.snapshot import build_tar
from payonpass_runner.source import snapshot_commit
from payonpass_verifier.errors import NotYet, StorageUnavailable
from payonpass_verifier.files import PublicStorage
from payonpass_verifier.judge import Judgement


def test_the_runner_sees_no_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("PAYONPASS_VERIFIER_KEY", "secret")
    monkeypatch.setenv("GROQ_API_KEY", "secret")
    monkeypatch.setenv("DATABASE_URL", "postgres://secret")
    environment = child_environment()
    assert "secret" not in "".join(environment.values())
    assert "PATH" in environment


class Files(BaseHTTPRequestHandler):
    content: dict[str, bytes]

    def do_GET(self) -> None:
        data = self.content.get(self.path)
        self.send_response(503 if self.path in self.broken else 200 if data is not None else 404)
        self.end_headers()
        self.wfile.write(data or b"")

    broken: set[str]

    def log_message(self, *_: object) -> None:
        pass


@pytest.fixture
def storage() -> Iterator[tuple[PublicStorage, type[Files]]]:
    class Handler(Files):
        content: dict[str, bytes] = {}  # noqa: RUF012 - a fresh one per test
        broken: set[str] = set()  # noqa: RUF012

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    client = PublicStorage(f"http://127.0.0.1:{server.server_port}")
    yield client, Handler
    client.close()
    server.shutdown()


def sample(name: str) -> tuple[dict[str, Any], bytes, bytes]:
    folder = ROOT / "examples/tasks" / name
    spec = json.loads((folder / "task.json").read_text(encoding="utf-8"))
    repo = spec["repo"]
    base = build_tar(snapshot_commit(repo["url"], repo["baseCommit"], repo["subdir"], mirror=ROOT))
    return spec, base, (folder / "solution.patch").read_bytes()


@pytest.mark.docker
def test_VRF1_judges_a_real_patch(storage: tuple[PublicStorage, type[Files]]) -> None:
    client, files = storage
    spec, base, patch = sample("cart-discount")
    deliverable = canonical.sha256(patch)
    files.content |= {
        f"/specs/{canonical.spec_hash(spec)[2:]}": canonical.canonical_json(spec),
        f"/artifacts/{spec['repo']['snapshotSha256']}": base,
        f"/artifacts/{deliverable[2:]}": patch,
    }
    result = Judgement(client)(canonical.spec_hash(spec), deliverable)
    expected = json.loads((ROOT / "examples/tasks/expected-results.json").read_text(encoding="utf-8"))
    assert canonical.result_hash(result) == expected["cart-discount/solution"]["resultHash"]


def test_tells_a_missing_file_from_a_broken_storage(storage: tuple[PublicStorage, type[Files]]) -> None:
    client, files = storage
    spec, base, patch = sample("cart-discount")
    spec_hash, deliverable = canonical.spec_hash(spec), canonical.sha256(patch)
    spec_path = f"/specs/{spec_hash[2:]}"
    base_path = f"/artifacts/{spec['repo']['snapshotSha256']}"
    judge = Judgement(client)

    files.broken.add(spec_path)
    with pytest.raises(StorageUnavailable):
        judge(spec_hash, deliverable)
    files.broken.clear()
    with pytest.raises(NotYet, match="not published"):
        judge(spec_hash, deliverable)
    files.content[spec_path] = canonical.canonical_json(spec | {"title": "Another task"})
    with pytest.raises(NotYet, match="another specification"):
        judge(spec_hash, deliverable)
    files.content[spec_path] = canonical.canonical_json(spec)

    # Nobody has the snapshot any more: INVALID. A storage that is broken or hands out other bytes: no vote.
    files.broken.add(base_path)
    with pytest.raises(StorageUnavailable):
        judge(spec_hash, deliverable)
    files.broken.clear()
    assert judge(spec_hash, deliverable)["reasons"] == ["snapshot_unavailable"]
    files.content[base_path] = b"something else"
    with pytest.raises(NotYet, match="another snapshot"):
        judge(spec_hash, deliverable)

    files.content[base_path] = base
    result = judge(spec_hash, deliverable)
    assert (result["verdict"], result["reasons"]) == ("fail", ["patch_unavailable"])
