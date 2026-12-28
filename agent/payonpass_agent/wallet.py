"""The wallet process: makes offers, starts work once it is paid for, and hands in the result.

It holds the wallet key, so it never runs anything from a repo and never talks to a model. From the worker it
takes a patch, which it checks with the same strict reader the verifiers use (PRD 10.2), and a trace.
"""

import json
import logging
import subprocess
import sys
import time
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Protocol

import httpx
from eth_account.signers.local import LocalAccount
from web3.exceptions import ContractLogicError, TimeExhausted

from payonpass_client.api import ApiError
from payonpass_client.chain import Chain, Job, TransactionReverted
from payonpass_client.settings import LOCAL_CHAIN, ROOT, SettingsError, child_environment
from payonpass_client.storage import StorageUnavailable
from payonpass_runner import canonical
from payonpass_runner.errors import PatchError, SpecError
from payonpass_runner.snapshot import read_tar
from payonpass_runner.spec import Spec, validate_spec
from payonpass_runner.verify import check_patch

from .permit import Permit, sign
from .proxy_client import Status
from .signing import Profile, sign_offer, sign_profile

PARALLEL_JOBS = 2
OFFER_SECONDS = 3600
RENEW_SECONDS = 1200
RETRY_SECONDS = 15
LOOK_AGAIN_SECONDS = 30
# Kept free between the end of the work and the last moment to hand it in.
SPARE_SECONDS = 600
# A worker that is still busy this long after its time is up gets stopped.
GRACE_SECONDS = 300
# These say nothing about the task, so another run may succeed.
WORTH_ANOTHER_RUN = ("provider_error", "internal_error")
MAX_ATTEMPTS = 3
# PRD 10.2: LLM costs of a job stay below 20% of its budget. A base unit of USDC is a millionth of a dollar,
# the ledger counts in billionths.
BUDGET_SHARE_PERCENT = 20
LEDGER_UNITS_PER_BASE_UNIT = 1000

# Anything that can go wrong outside of this process. Later it may work.
OUTSIDE_PROBLEMS = (
    ApiError,
    StorageUnavailable,
    SpecError,
    httpx.HTTPError,
    ContractLogicError,
    TimeExhausted,
    TransactionReverted,
)


class Api(Protocol):
    def request(self, method: str, path: str, body: Any = None) -> Any: ...
    def upload(self, job_id: int, kind: str, data: bytes) -> str: ...


class Storage(Protocol):
    def artifact(self, sha256: str) -> bytes | None: ...
    def spec(self, spec_hash: str) -> bytes | None: ...


class LlmProxy(Protocol):
    def status(self) -> Status: ...
    def spent(self, token: str) -> str: ...


class Process(Protocol):
    def poll(self) -> int | None: ...
    def kill(self) -> None: ...


type Launch = Callable[[Path, dict[str, Any]], Process]


@dataclass(slots=True)
class Run:
    """One run of the worker. Kept in a file, so that a restart goes on where it was."""

    id: str
    attempt: int
    model: str
    scripted: bool
    steps: int = 0
    cost: str = "0"
    stop_reason: str | None = None
    ended_at: float = 0
    trace: str | None = None
    closed: bool = False
    """The API has the last report of this run."""


@dataclass(slots=True)
class Worker:
    process: Process
    stop_at: float


class Agent:
    def __init__(
        self,
        chain: Chain,
        account: LocalAccount,
        api: Api,
        storage: Storage,
        llm: LlmProxy,
        folder: Path,
        log: logging.Logger,
        *,
        secret: bytes,
        proxy_url: str,
        price: int,
        profile: Profile,
        launch: Launch | None = None,
        pause: float = 60,
    ) -> None:
        self._chain = chain
        self._account = account
        self._api = api
        self._storage = storage
        self._llm = llm
        self._folder = folder
        self._log = log
        self._secret = secret
        self._proxy_url = proxy_url
        self._price = price
        self._profile = profile
        self._launch = launch or start_worker
        self._pause = pause
        self._next_job = 1
        self._open: set[int] = set()
        self._to_do: set[int] = set()
        self._workers: dict[int, Worker] = {}
        self._look_again: dict[int, float] = {}
        self._not_before: dict[str, float] = {}
        self._complaints: dict[str, str] = {}
        self._profile_published = False
        max_budget = int(chain.hook.functions.maxBudget().call())
        if not 0 < price <= max_budget:
            raise SettingsError(f"the price must be above zero and at most {max_budget} base units")

    def close(self) -> None:
        for worker in self._workers.values():
            worker.process.kill()

    def turn(self) -> None:
        """Paid work comes first, and does not need the API to go on."""
        count = self._chain.job_count()
        self._open |= set(range(self._next_job, count + 1))
        self._next_job = count + 1
        now = self._chain.now() if self._open else 0
        for job_id in sorted(self._open):
            try:
                if self._step(job_id, now):
                    self._open.discard(job_id)
                    self._to_do.discard(job_id)
            except OUTSIDE_PROBLEMS as error:
                self._complain(f"job {job_id}", str(error))
        try:
            self._look_for_jobs()
        except OUTSIDE_PROBLEMS as error:
            self._complain("offers", f"none at the moment: {error}")

    # ------------------------------------------------------------------- Offers

    def _look_for_jobs(self) -> None:
        self._publish_profile()
        status = self._llm_status()
        if status.left_today < status.job_limit:
            self._complain("offers", "none, the LLM budget of today is nearly used up")
            return
        if len(self._to_do) >= PARALLEL_JOBS:
            return
        now = self._chain.now()
        for summary in self._api.request("GET", "/v1/jobs?status=open&limit=100")["jobs"]:
            job_id = int(summary["jobId"])
            if summary["provider"] or self._look_again.get(job_id, 0) > now:
                continue
            self._look_again[job_id] = now + LOOK_AGAIN_SECONDS
            try:
                self._look_again[job_id] = self._offer(job_id, now, status.scripted)
            except OUTSIDE_PROBLEMS as error:
                self._complain(f"job {job_id}", f"no offer: {error}")

    def _offer(self, job_id: int, now: int, scripted: bool) -> float:
        """Returns when to look at this job again."""
        later = now + LOOK_AGAIN_SECONDS
        detail = self._api.request("GET", f"/v1/jobs/{job_id}")
        if detail["preflight"] != "passed":
            return later
        spec = validate_spec(detail["spec"])
        if scripted and not spec["repo"]["subdir"].startswith("examples/tasks/"):
            return float("inf")  # The script knows no other tasks.
        job = self._chain.job(job_id)
        spec_hash = canonical.spec_hash(spec)
        fits = self._chain.submit_deadline(job) - now >= spec["workSeconds"]
        ours = self._chain.is_market_job(job) and self._chain.spec_hash(job_id) == spec_hash
        if job.status != "open" or not fits or not ours:
            return later
        # Offers are short, because an older one stays valid until it expires (docs/decisions/0008).
        expires_at = now + OFFER_SECONDS
        signature = sign_offer(
            self._account,
            self._chain.deployment,
            job_id=job_id,
            spec_hash=spec_hash,
            price=self._price,
            work_seconds=spec["workSeconds"],
            expires_at=expires_at,
        )
        offer = {
            "provider": self._account.address,
            "price": str(self._price),
            "workSeconds": spec["workSeconds"],
            "expiresAt": expires_at,
            "signature": signature,
        }
        self._api.request("POST", f"/v1/jobs/{job_id}/offers", offer)
        self._log.info("job %d: offered to do it for %d base units", job_id, self._price)
        return expires_at - RENEW_SECONDS

    def _publish_profile(self) -> None:
        if self._profile_published:
            return
        path = f"/v1/agents/{self._account.address}"
        try:
            known = self._api.request("GET", path)["agent"]
        except ApiError as error:
            if error.status != 404:
                raise
            known = {}
        if any(known.get(key) != value for key, value in self._profile.items()):
            signed_at = int(time.time())
            signature = sign_profile(self._account, self._chain.deployment.chain_id, self._profile, signed_at)
            profile = {**self._profile, "signedAt": signed_at}
            self._api.request("PUT", path, {"profile": profile, "signature": signature})
            self._log.info("profile published")
        self._profile_published = True

    # --------------------------------------------------------------------- Work

    def _step(self, job_id: int, now: int) -> bool:
        """Moves one job forward. Returns true when there is nothing left to do for it."""
        job = self._chain.job(job_id)
        if not self._chain.is_market_job(job):
            return True
        if job.status == "open":
            return job.expired_at <= now  # Nobody can pay for it any more.
        if job.provider != self._account.address:
            return self._chain.job(job_id, "safe").provider == job.provider
        run = self._load(job_id)
        if job.status == "funded":
            self._to_do.add(job_id)
            if not self._work(job_id, job, run, now):
                self._to_do.discard(job_id)
            return False
        if worker := self._workers.pop(job_id, None):
            worker.process.kill()
        self._to_do.discard(job_id)
        if run is None:
            return True
        submitted = self._chain.round(job_id).commit_deadline > 0
        if not submitted and run.stop_reason in (None, "solved"):
            run.stop_reason = "time_reached"
        return self._close(job_id, run, "submitted" if submitted else "stopped")

    def _work(self, job_id: int, job: Job, run: Run | None, now: int) -> bool:
        """Returns false when this agent will do nothing more for a job that it is still paid for."""
        if now > self._chain.submit_deadline(job) and job_id not in self._workers:
            if run is None:
                return False
            if run.stop_reason in (None, "solved"):
                self._end(job_id, run, "time_reached")
            return not self._close(job_id, run, "stopped")
        if run is None:
            self._start(job_id, job, attempt=1)
        elif job_id in self._workers:
            self._watch(job_id, run)
        elif run.stop_reason is None:
            # An earlier process started it. Its worker ended together with it, perhaps after the last step.
            self._end(job_id, run, self._result(run) or "internal_error")
        elif run.stop_reason == "solved":
            self._hand_in(job_id, run)
        elif self._close(job_id, run, "stopped"):
            if run.stop_reason not in WORTH_ANOTHER_RUN or run.attempt >= MAX_ATTEMPTS:
                return False
            if time.time() >= run.ended_at + self._pause * run.attempt:
                self._start(job_id, job, run.attempt + 1)
        return True

    def _start(self, job_id: int, job: Job, attempt: int) -> None:
        if len(self._workers) >= PARALLEL_JOBS or not self._is_settled(job_id):
            return
        left = self._chain.submit_deadline(job) - self._chain.now()
        spec, snapshot = self._files(job_id)
        seconds = min(spec["workSeconds"], left - min(SPARE_SECONDS, left // 5))
        if seconds <= 0:
            return
        status = self._llm_status()
        run = Run(str(uuid.uuid4()), attempt, status.model, status.scripted)
        folder = self._run_folder(run)
        folder.mkdir(parents=True)
        (folder / "spec.json").write_bytes(canonical.canonical_json(spec))
        (folder / "snapshot.tar").write_bytes(snapshot)
        limit = job.budget * LEDGER_UNITS_PER_BASE_UNIT * BUDGET_SHARE_PERCENT // 100
        permit = Permit(self._ledger_name(job_id), run.id, limit, int(time.time()) + seconds)
        order = {
            "jobId": job_id,
            "run": run.id,
            "seconds": seconds,
            "proxy": self._proxy_url,
            "permit": sign(permit, self._secret),
        }
        # Saved first. If this process dies now, the restart counts it as an attempt instead of forgetting it.
        self._save(job_id, run)
        self._workers[job_id] = Worker(
            self._launch(folder, order), time.monotonic() + seconds + GRACE_SECONDS
        )
        self._log.info("job %d: run %d started with %s", job_id, attempt, status.model)
        self._report(job_id, run)

    def _is_settled(self, job_id: int) -> bool:
        """DNA-1: LLM calls cannot be taken back, so the funding must be in a block that will stay."""
        safe = self._chain.job(job_id, "safe")
        return (
            safe.status == "funded"
            and safe.provider == self._account.address
            and self._chain.spec_hash(job_id, "safe") == self._chain.spec_hash(job_id)
        )

    def _watch(self, job_id: int, run: Run) -> None:
        worker = self._workers[job_id]
        reason = None
        if worker.process.poll() is not None:
            reason = self._result(run) or "internal_error"
        elif time.monotonic() > worker.stop_at:
            worker.process.kill()
            reason = "time_reached"
        before = (run.steps, run.cost)
        self._measure(job_id, run)
        if reason:
            del self._workers[job_id]
            self._end(job_id, run, reason)
        elif (run.steps, run.cost) != before:
            self._save(job_id, run)
            self._report(job_id, run)

    def _end(self, job_id: int, run: Run, reason: str) -> None:
        self._measure(job_id, run)
        run.stop_reason = reason
        run.ended_at = time.time()
        self._save(job_id, run)
        self._log.info("job %d: run ended after %d steps: %s", job_id, run.steps, reason)

    def _hand_in(self, job_id: int, run: Run) -> None:
        """AGN-4: the patch is stored before its hash goes on-chain."""
        try:
            patch = (self._run_folder(run) / "patch.diff").read_bytes()
            spec, snapshot = self._files(job_id)
            check_patch(spec, read_tar(snapshot), patch)
        except (OSError, PatchError) as error:
            self._log.error("job %d: the patch of the worker is not usable: %s", job_id, error)
            self._end(job_id, run, "internal_error")
            return
        deliverable = self._api.upload(job_id, "patch", patch)
        if self._storage.artifact(deliverable) != patch:
            raise StorageUnavailable("the patch has not arrived yet")
        submit = self._chain.commerce.functions.submit(job_id, bytes.fromhex(deliverable[2:]), b"")
        self._chain.send(self._account, submit)
        self._log.info("job %d: handed in %s", job_id, deliverable)

    # ------------------------------------------------------------------ Reports

    def _report(self, job_id: int, run: Run) -> None:
        """Progress for the job page. A report that gets lost does not matter, the next one replaces it."""
        try:
            self._put(job_id, run, "working")
        except (ApiError, httpx.HTTPError) as error:
            self._complain(f"job {job_id}", f"progress not reported: {error}")

    def _close(self, job_id: int, run: Run, status: str) -> bool:
        """Publishes the trace and the last report. The money does not wait for it, so it can be retried."""
        if run.closed:
            return True
        if time.monotonic() < self._not_before.get(run.id, 0):
            return False
        try:
            path = self._run_folder(run) / "trace.json"
            if run.trace is None and path.exists():
                run.trace = self._api.upload(job_id, "trace", path.read_bytes())
            self._put(job_id, run, status)
        except (ApiError, httpx.HTTPError) as error:
            self._not_before[run.id] = time.monotonic() + RETRY_SECONDS
            self._complain(f"job {job_id}", f"the end of the run is not reported yet: {error}")
            return False
        run.closed = True
        self._save(job_id, run)
        (self._run_folder(run) / "snapshot.tar").unlink(missing_ok=True)
        return True

    def _put(self, job_id: int, run: Run, status: str) -> None:
        report = {
            "model": run.model,
            "scripted": run.scripted,
            "status": status,
            "stopReason": None if status == "working" else run.stop_reason,
            "steps": run.steps,
            "costUsd": run.cost,
            "trace": run.trace,
        }
        path = f"/v1/jobs/{job_id}/runs/{run.id}"
        try:
            self._api.request("PUT", path, report)
        except ApiError as error:
            if error.code == "run_finished" and status != "working":
                return  # The answer to an earlier try got lost.
            if error.code != "run_in_progress":
                raise
            # The files of an earlier run are gone, so nobody ever reported its end.
            lost = self._api.request("GET", f"/v1/jobs/{job_id}")["run"]
            end = {"status": "stopped", "stopReason": "internal_error"}
            kept = {key: lost[key] for key in ("model", "scripted", "steps", "costUsd", "trace")}
            self._api.request("PUT", f"/v1/jobs/{job_id}/runs/{lost['id']}", kept | end)
            self._api.request("PUT", path, report)

    def _measure(self, job_id: int, run: Run) -> None:
        try:
            trace = json.loads((self._run_folder(run) / "trace.json").read_bytes())
            run.steps = len(trace["steps"])
        except (OSError, ValueError):
            pass  # The worker has not started yet.
        try:
            # A permit without money or time is enough to read what a job has cost.
            permit = Permit(self._ledger_name(job_id), run.id, limit=0, until=0)
            run.cost = self._llm.spent(sign(permit, self._secret))
        except httpx.HTTPError as error:
            self._complain("LLM proxy", str(error))

    # ------------------------------------------------------------------ Helpers

    def _llm_status(self) -> Status:
        status = self._llm.status()
        if status.scripted and self._chain.deployment.chain_id != LOCAL_CHAIN:
            raise SettingsError("the scripted model is for the local chain only")
        return status

    def _files(self, job_id: int) -> tuple[Spec, bytes]:
        """The specification and the snapshot of a job, checked against the hash on-chain."""
        spec_hash = self._chain.spec_hash(job_id)
        data = self._storage.spec(spec_hash)
        spec = validate_spec(json.loads(data)) if data else None
        if spec is None or canonical.spec_hash(spec) != spec_hash:
            raise StorageUnavailable("the specification is not there")
        sha256 = spec["repo"]["snapshotSha256"]
        snapshot = self._storage.artifact(sha256)
        if snapshot is None or canonical.sha256(snapshot)[2:] != sha256:
            raise StorageUnavailable("the snapshot is not there")
        return spec, snapshot

    def _result(self, run: Run) -> str | None:
        try:
            data = json.loads((self._run_folder(run) / "result.json").read_text(encoding="utf-8"))
            return str(data["stopReason"])
        except (OSError, ValueError, KeyError):
            return None

    def _ledger_name(self, job_id: int) -> str:
        deployment = self._chain.deployment
        return f"{deployment.chain_id}:{deployment.commerce}:{job_id}"

    def _run_folder(self, run: Run) -> Path:
        return self._folder / "runs" / run.id

    def _path(self, job_id: int) -> Path:
        # A reorg can give the number to another job. The specification in the name keeps them apart.
        commerce = self._chain.deployment.commerce[2:10].lower()
        return self._folder / f"{commerce}-{job_id}-{self._chain.spec_hash(job_id)[2:18]}.json"

    def _load(self, job_id: int) -> Run | None:
        try:
            return Run(**json.loads(self._path(job_id).read_text(encoding="utf-8")))
        except (FileNotFoundError, ValueError, TypeError):
            return None

    def _save(self, job_id: int, run: Run) -> None:
        path = self._path(job_id)
        path.parent.mkdir(parents=True, exist_ok=True)
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps(asdict(run)), encoding="utf-8")
        temporary.replace(path)

    def _complain(self, about: str, message: str) -> None:
        """Logs a problem once, not on every turn."""
        if self._complaints.get(about) != message:
            self._complaints[about] = message
            self._log.warning("%s: %s", about, message)


def start_worker(folder: Path, order: dict[str, Any]) -> Process:
    """AGN-2: a new process per run, which sees a few harmless variables of our environment and no key."""
    with (folder / "worker.log").open("wb") as log:
        process = subprocess.Popen(
            [sys.executable, "-m", "payonpass_agent.worker", str(folder)],
            stdin=subprocess.PIPE,
            stdout=log,
            stderr=log,
            cwd=folder,
            env=child_environment(ROOT / "runner", ROOT / "packages/shared/python", ROOT / "agent"),
        )
    assert process.stdin
    # The pipe stays open. When this process ends, it closes and the worker stops as well.
    process.stdin.write(json.dumps(order).encode() + b"\n")
    process.stdin.flush()
    return process
