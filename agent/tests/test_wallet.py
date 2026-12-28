"""The wallet process against a real chain. The API, the storage and the worker are stand-ins."""

import json
import logging
import subprocess
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import httpx
import pytest

from payonpass_agent import wallet
from payonpass_agent.__main__ import PROFILE
from payonpass_agent.ledger import USD
from payonpass_agent.permit import read
from payonpass_agent.proxy_client import Status
from payonpass_agent.wallet import MAX_ATTEMPTS, PARALLEL_JOBS, Agent
from payonpass_client.api import ApiError
from payonpass_client.settings import SettingsError
from payonpass_client.testing import LocalMarket, local_account
from payonpass_runner import canonical
from payonpass_runner.snapshot import build_tar
from samples import SampleTask

ACCOUNT = local_account("agent")
LOG = logging.getLogger("wallet-test")
SECRET = b"a secret for tests"
PRICE = 50_000_000
TASK = SampleTask("cart-discount")
SPEC_HASH = canonical.spec_hash(TASK.spec)
SOLUTION = TASK.patch("solution")

pytestmark = pytest.mark.docker


@pytest.fixture(scope="module")
def market() -> Iterator[LocalMarket]:
    with LocalMarket("test-agent") as running:
        yield running


class Outside:
    """The API, the storage and the LLM proxy, as far as the wallet process sees them."""

    def __init__(self) -> None:
        self.jobs: dict[int, dict[str, Any]] = {}
        self.files = {f"0x{TASK.spec['repo']['snapshotSha256']}": build_tar(TASK.base)}
        self.uploads: list[tuple[str, bytes]] = []
        self.offers: list[tuple[int, dict[str, Any]]] = []
        self.runs: dict[str, dict[str, Any]] = {}
        self.reports: list[dict[str, Any]] = []
        self.agent: dict[str, Any] = {}
        self.down = False
        self.now = Status("test-model", scripted=False, job_limit=USD // 2, left_today=5 * USD)

    # API

    def request(self, method: str, path: str, body: Any = None) -> Any:
        if self.down:
            raise httpx.ConnectError("the API is away")
        match method, path.partition("?")[0].split("/")[2:]:
            case "GET", ["agents", _]:
                if not self.agent:
                    raise ApiError(404, "not_found", "no such agent")
                return {"agent": self.agent}
            case "PUT", ["agents", _]:
                self.agent = body["profile"]
            case "GET", ["jobs"]:
                return {
                    "jobs": [{"jobId": str(n), "provider": job["provider"]} for n, job in self.jobs.items()]
                }
            case "GET", ["jobs", job_id]:
                working = [run for run in self.runs.values() if run["status"] == "working"]
                return self.jobs.get(int(job_id), {}) | {"run": working[-1] if working else None}
            case "POST", ["jobs", job_id, "offers"]:
                self.offers.append((int(job_id), body))
            case "PUT", ["jobs", _, "runs", run_id]:
                if any(run["status"] == "working" for key, run in self.runs.items() if key != run_id):
                    raise ApiError(409, "run_in_progress", "another run is active")
                self.runs[run_id] = {"id": run_id, **body}
                self.reports.append(body)
            case _:
                raise AssertionError(f"unexpected {method} {path}")
        return {}

    def upload(self, _job_id: int, kind: str, data: bytes) -> str:
        if self.down:
            raise httpx.ConnectError("the API is away")
        self.uploads.append((kind, data))
        self.files[canonical.sha256(data)] = data
        return canonical.sha256(data)

    # Storage

    def artifact(self, sha256: str) -> bytes | None:
        return self.files.get(f"0x{sha256.removeprefix('0x')}")

    def spec(self, _spec_hash: str) -> bytes | None:
        return canonical.canonical_json(TASK.spec)

    # LLM proxy

    def status(self) -> Status:
        return self.now

    def spent(self, token: str) -> str:
        permit = read(token, SECRET)
        assert permit
        assert (permit.limit, permit.until) == (0, 0)
        return "0.0123"

    def open_job(self, job_id: int, **changes: Any) -> None:
        self.jobs[job_id] = {"provider": None, "preflight": "passed", "spec": TASK.spec} | changes


class Worker:
    """Leaves the files a real worker would leave, when the test says so."""

    def __init__(self, folder: Path, order: dict[str, Any]) -> None:
        self.folder = folder
        self.order = order
        self.code: int | None = None

    def poll(self) -> int | None:
        return self.code

    def kill(self) -> None:
        self.code = 1

    def show_steps(self, count: int) -> None:
        (self.folder / "trace.json").write_text(json.dumps({"steps": [{}] * count}))

    def finish(self, reason: str, patch: bytes | None = None) -> None:
        self.show_steps(3)
        if patch is not None:
            (self.folder / "patch.diff").write_bytes(patch)
        (self.folder / "result.json").write_text(json.dumps({"stopReason": reason}))
        self.code = 0


class Setup:
    def __init__(self, market: LocalMarket, folder: Path) -> None:
        self.market = market
        self.folder = folder
        self.outside = Outside()
        self.workers: list[Worker] = []

    def agent(self, **options: Any) -> Agent:
        def launch(folder: Path, order: dict[str, Any]) -> Worker:
            self.workers.append(Worker(folder, order))
            return self.workers[-1]

        outside = self.outside
        settings = {
            "secret": SECRET,
            "proxy_url": "http://proxy",
            "price": PRICE,
            "profile": PROFILE,
        } | options
        chain = options.pop("chain", self.market.chain)
        settings.pop("chain", None)
        agent = Agent(
            chain, ACCOUNT, outside, outside, outside, self.folder, LOG, launch=launch, pause=0, **settings
        )
        agent._next_job = self.market.chain.job_count() + 1  # jobs of earlier tests do not matter
        return agent

    def funded(self) -> int:
        job_id = self.market.funded_job(SPEC_HASH)
        self.market.settle_blocks()
        return job_id

    def status(self, job_id: int) -> str:
        return self.market.chain.job(job_id).status


@pytest.fixture
def setup(market: LocalMarket, tmp_path: Path) -> Setup:
    return Setup(market, tmp_path)


def turns(agent: Agent, count: int = 4) -> None:
    for _ in range(count):
        agent._not_before.clear()
        agent.turn()


# ------------------------------------------------------------------- Offers


def test_PNW2_the_contract_accepts_the_signed_offer(setup: Setup) -> None:
    job_id = int(setup.market.call("createJob", SPEC_HASH))
    setup.outside.open_job(job_id)
    turns(setup.agent())
    [(offered_job, offer)] = setup.outside.offers
    assert (offered_job, offer["price"], offer["workSeconds"]) == (job_id, str(PRICE), 3600)
    on_chain = {
        "jobId": job_id,
        "specHash": SPEC_HASH,
        "provider": offer["provider"],
        "price": PRICE,
        "workSeconds": 3600,
        "expiresAt": offer["expiresAt"],
    }
    # The error belongs to the hook, so the ABI of the escrow only shows its number.
    error = setup.market.chain.web3.keccak(text="InvalidOfferSignature()")[:4].hex()
    with pytest.raises(RuntimeError, match=error):
        setup.market.call("acceptOffer", on_chain | {"price": PRICE + 1}, offer["signature"])
    setup.market.call("acceptOffer", on_chain, offer["signature"])
    job = setup.market.chain.job(job_id)
    assert (job.provider, job.budget) == (ACCOUNT.address, PRICE)


def test_PNW1_publishes_its_profile_once(setup: Setup) -> None:
    turns(setup.agent())
    assert setup.outside.agent.pop("signedAt") > 0
    assert setup.outside.agent == PROFILE
    setup.outside.agent["signedAt"] = 1
    turns(setup.agent())
    assert setup.outside.agent["signedAt"] == 1  # nothing has changed, so nothing is signed again


@pytest.mark.parametrize(
    "change",
    [
        {"preflight": "failed"},
        {"preflight": "running"},
        {"provider": "0x" + "11" * 20},
        {"spec": TASK.spec | {"title": "Another task than the one on-chain"}},
        {"spec": None},
    ],
)
def test_makes_no_offer_for_a_job_it_cannot_trust(setup: Setup, change: dict[str, Any]) -> None:
    job_id = int(setup.market.call("createJob", SPEC_HASH))
    setup.outside.open_job(job_id, **change)
    turns(setup.agent())
    assert setup.outside.offers == []


def test_AGN3_makes_no_offer_it_could_not_pay_the_model_for(setup: Setup) -> None:
    setup.outside.open_job(int(setup.market.call("createJob", SPEC_HASH)))
    setup.outside.now = replace(setup.outside.now, left_today=USD // 3)
    agent = setup.agent()
    turns(agent)
    assert setup.outside.offers == []
    setup.outside.now = replace(setup.outside.now, left_today=USD)
    turns(agent)
    assert len(setup.outside.offers) == 1


def test_makes_no_offer_while_it_has_enough_to_do(setup: Setup) -> None:
    agent = setup.agent()
    for _ in range(PARALLEL_JOBS):
        setup.funded()
    turns(agent)
    setup.outside.open_job(int(setup.market.call("createJob", SPEC_HASH)))
    turns(agent)
    assert setup.outside.offers == []
    for worker in setup.workers:
        worker.finish("gave_up")
    turns(agent)
    assert len(setup.outside.offers) == 1


def test_the_scripted_model_only_offers_for_the_samples(setup: Setup) -> None:
    job_id = int(setup.market.call("createJob", SPEC_HASH))
    setup.outside.open_job(
        job_id, spec=TASK.spec | {"repo": TASK.spec["repo"] | {"subdir": "somewhere/else"}}
    )
    setup.outside.now = replace(setup.outside.now, scripted=True)
    turns(setup.agent())
    assert setup.outside.offers == []
    setup.outside.open_job(job_id)
    turns(setup.agent())
    assert len(setup.outside.offers) == 1


def test_the_scripted_model_is_refused_on_a_public_chain(setup: Setup) -> None:
    setup.outside.now = replace(setup.outside.now, scripted=True)
    agent = setup.agent()
    chain = agent._chain
    original = chain.deployment
    try:
        chain.deployment = replace(original, chain_id=84532)
        with pytest.raises(SettingsError, match="local chain only"):
            agent.turn()
    finally:
        chain.deployment = original


# --------------------------------------------------------------------- Work


def test_DNA1_starts_only_when_the_funding_is_safe(setup: Setup) -> None:
    agent = setup.agent()
    job_id = setup.market.funded_job(SPEC_HASH)
    turns(agent)
    assert setup.workers == []
    setup.market.settle_blocks()
    turns(agent)
    [worker] = setup.workers
    assert worker.order["jobId"] == job_id
    assert worker.order["seconds"] == 3600
    permit = read(worker.order["permit"], SECRET)
    assert permit
    assert permit.limit == 10 * USD  # 20% of 50 USDC (PRD 10.2)
    assert canonical.spec_hash(json.loads((worker.folder / "spec.json").read_bytes())) == SPEC_HASH


def test_AGN4_the_patch_is_stored_before_its_hash_is_on_chain(setup: Setup) -> None:
    agent = setup.agent()
    job_id = setup.funded()
    seen = []
    store = setup.outside.upload

    def upload(job: int, kind: str, data: bytes) -> str:
        seen.append((kind, setup.status(job)))
        return store(job, kind, data)

    setup.outside.upload = upload  # type: ignore[method-assign]
    turns(agent)
    setup.workers[0].finish("solved", SOLUTION)
    turns(agent, 6)
    assert seen == [("patch", "funded"), ("trace", "submitted")]
    assert setup.market.chain.round(job_id).deliverable == canonical.sha256(SOLUTION)
    assert len(setup.workers) == 1
    # What the job page shows (AGN-3, AGN-5).
    last = setup.outside.reports[-1]
    assert (last["status"], last["stopReason"]) == ("submitted", "solved")
    assert (last["steps"], last["costUsd"]) == (3, "0.0123")
    assert last["trace"] in setup.outside.files
    assert job_id not in agent._open


def test_AGN4_does_not_submit_a_hash_nobody_can_look_up(setup: Setup) -> None:
    agent = setup.agent()
    job_id = setup.funded()
    turns(agent)
    setup.workers[0].finish("solved", SOLUTION)
    setup.outside.down = True
    turns(agent)
    assert setup.status(job_id) == "funded"
    setup.outside.down = False
    store = setup.outside.upload
    setup.outside.upload = lambda _job, _kind, data: canonical.sha256(data)  # type: ignore[method-assign]
    turns(agent)
    assert setup.status(job_id) == "funded"  # the API said yes, but the file is not there
    setup.outside.upload = store  # type: ignore[method-assign]
    turns(agent)
    assert setup.status(job_id) == "submitted"


@pytest.mark.parametrize("name", ["protected", "nonsense", "missing"])
def test_hands_in_no_patch_that_breaks_the_rules(setup: Setup, name: str) -> None:
    protected = SOLUTION.replace(b"src/cart.ts", b"test/cart.test.ts")
    agent = setup.agent()
    job_id = setup.funded()
    turns(agent)
    setup.workers[0].finish(
        "solved", {"protected": protected, "nonsense": b"rm -rf /", "missing": None}[name]
    )
    turns(agent, 3)
    assert setup.status(job_id) == "funded"
    assert [kind for kind, _ in setup.outside.uploads] == ["trace"]


@pytest.mark.parametrize("reason", ["gave_up", "budget_reached", "steps_reached", "time_reached"])
def test_AGN3_shows_why_it_stopped_and_does_not_start_again(setup: Setup, reason: str) -> None:
    agent = setup.agent()
    job_id = setup.funded()
    turns(agent)
    setup.workers[0].show_steps(2)
    turns(agent, 1)
    assert setup.outside.reports[-1]["steps"] == 2
    setup.workers[0].finish(reason)
    turns(agent, 5)
    last = setup.outside.reports[-1]
    assert (last["status"], last["stopReason"], last["costUsd"]) == ("stopped", reason, "0.0123")
    assert len(setup.workers) == 1
    assert setup.status(job_id) == "funded"


def test_tries_again_when_the_problem_was_not_the_task(setup: Setup) -> None:
    agent = setup.agent()
    setup.funded()
    for attempt in range(1, MAX_ATTEMPTS + 2):
        turns(agent, 5)
        assert len(setup.workers) == min(attempt, MAX_ATTEMPTS)
        setup.workers[-1].finish("provider_error")
    assert len(setup.outside.runs) == MAX_ATTEMPTS
    assert {run["status"] for run in setup.outside.runs.values()} == {"stopped"}


def test_a_worker_that_does_not_stop_is_stopped(setup: Setup, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(wallet, "GRACE_SECONDS", -3600)
    agent = setup.agent()
    setup.funded()
    turns(agent)
    assert setup.workers[0].code == 1
    assert setup.outside.reports[-1]["stopReason"] == "time_reached"


# ----------------------------------------------------------------- Restarts


def test_a_restart_hands_in_what_is_finished(setup: Setup) -> None:
    job_id = setup.funded()
    first = setup.agent()
    first._next_job = job_id
    turns(first)
    setup.workers[0].finish("solved", SOLUTION)
    second = setup.agent()
    second._next_job = job_id
    turns(second)
    assert setup.status(job_id) == "submitted"
    assert len(setup.workers) == 1


def test_a_restart_counts_an_interrupted_run(setup: Setup) -> None:
    job_id = setup.funded()
    for _ in range(MAX_ATTEMPTS + 2):
        agent = setup.agent()
        agent._next_job = job_id
        turns(agent, 5)
    assert len(setup.workers) == MAX_ATTEMPTS
    assert {run["stopReason"] for run in setup.outside.runs.values()} == {"internal_error"}


def test_a_restart_without_its_files_starts_over(setup: Setup, tmp_path: Path) -> None:
    job_id = setup.funded()
    first = setup.agent()
    first._next_job = job_id
    turns(first)
    setup.folder = tmp_path / "empty"
    second = setup.agent()
    second._next_job = job_id
    turns(second)
    assert len(setup.workers) == 2
    lost, current = setup.outside.runs.values()
    assert (lost["status"], lost["stopReason"], current["status"]) == ("stopped", "internal_error", "working")
    setup.workers[1].finish("solved", SOLUTION)
    turns(second)
    assert setup.status(job_id) == "submitted"


def test_stops_working_on_a_job_that_is_over(setup: Setup) -> None:
    agent = setup.agent()
    job_id = setup.funded()
    turns(agent)
    setup.market.warp(3 * 86_400)
    chain = setup.market.chain
    chain.send(local_account("stranger"), chain.commerce.functions.claimRefund(job_id))
    turns(agent)
    assert setup.workers[0].code == 1
    last = setup.outside.reports[-1]
    assert (last["status"], last["stopReason"]) == ("stopped", "time_reached")
    assert job_id not in agent._open


def test_ignores_jobs_of_other_agents(setup: Setup) -> None:
    agent = setup.agent()
    job_id = setup.market.call("fundedJob", SPEC_HASH, local_account("careless_agent").address)
    setup.market.settle_blocks()
    turns(agent)
    assert setup.workers == []
    assert job_id not in agent._open


def test_forgets_abandoned_jobs_after_their_expiry(setup: Setup) -> None:
    """They would take more and more of the requests that a public RPC allows."""
    agent = setup.agent()
    job_id = setup.market.call("createJob", SPEC_HASH)
    turns(agent, 1)
    assert job_id in agent._open
    setup.market.warp(2 * 86_400)
    turns(agent, 1)
    assert job_id not in agent._open


def test_waits_for_files_that_are_not_there_yet(setup: Setup) -> None:
    snapshot = setup.outside.files.copy()
    setup.outside.files.clear()
    agent = setup.agent()
    setup.funded()
    turns(agent)
    assert setup.workers == []
    setup.outside.files |= snapshot
    turns(agent)
    assert len(setup.workers) == 1


def test_AGN2_the_worker_gets_no_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in (
        "PAYONPASS_AGENT_KEY",
        "PAYONPASS_LLM_SECRET",
        "GROQ_API_KEY",
        "PAYONPASS_S3_SECRET_ACCESS_KEY",
    ):
        monkeypatch.setenv(name, "canary-secret")
    started: dict[str, Any] = {}

    class Popen(subprocess.Popen[bytes]):
        def __init__(self, args: list[str], **options: Any) -> None:
            started.update(options, args=args)
            super().__init__([args[0], "-c", "import sys; sys.stdin.read()"], **options)

    monkeypatch.setattr(subprocess, "Popen", Popen)
    process = wallet.start_worker(tmp_path, {"permit": "the-permit"})
    process.kill()
    assert "canary" not in json.dumps(started["env"])
    assert "the-permit" not in json.dumps([started["env"], started["args"]])
