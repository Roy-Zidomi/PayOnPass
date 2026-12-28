"""The verifier: watches jobs, judges patches, locks and opens votes, and publishes the evidence."""

import json
import logging
import time
from collections.abc import Callable
from concurrent.futures import Future, ThreadPoolExecutor
from pathlib import Path
from typing import Any

from eth_account.signers.local import LocalAccount
from web3.exceptions import ContractLogicError, TimeExhausted

from payonpass_client.chain import Chain, Job, Round
from payonpass_client.settings import SettingsError
from payonpass_runner import canonical

from .judge import Evidence, Judge, NotYet
from .votes import Ballot, commitment, make_ballot

NO_HASH = "0x" + "00" * 32
FINAL = ("completed", "rejected", "expired")
RETRY_SECONDS = 15
# Two at a time. One job can take 15 of the 30 minutes, so a second one must not have to wait for it.
PARALLEL_JOBS = 2

type Publish = Callable[[int, bytes], None]


class Verifier:
    """All state that matters is on-chain. The folder only saves running the tests a second time."""

    def __init__(
        self,
        chain: Chain,
        account: LocalAccount,
        judge: Judge,
        publish: Publish,
        folder: Path,
        log: logging.Logger,
        *,
        missing_grace: int = 60,
    ) -> None:
        self._chain = chain
        self._account = account
        self._judge = judge
        self._publish = publish
        self._folder = folder
        self._log = log
        self._missing_grace = missing_grace
        self._next_job = 1
        self._open: set[int] = set()
        self._running: dict[str, Future[Evidence]] = {}
        self._not_before: dict[str, float] = {}
        self._missing_since: dict[str, float] = {}
        self._pool = ThreadPoolExecutor(PARALLEL_JOBS, thread_name_prefix="judge")
        self._panel_size = int(chain.court.functions.panelSize().call())
        folder.mkdir(parents=True, exist_ok=True)
        if not chain.court.functions.isVerifier(account.address).call():
            raise SettingsError(f"{account.address} is not on the panel of this court")

    def close(self) -> None:
        self._pool.shutdown(wait=False, cancel_futures=True)

    def turn(self) -> None:
        """Moves every job one step. A job with a problem does not hold up the others."""
        count = self._chain.job_count()
        self._open |= set(range(self._next_job, count + 1))
        self._next_job = count + 1
        now = self._chain.now() if self._open else 0
        for job_id in sorted(self._open):
            try:
                if self._step(job_id, now):
                    self._open.discard(job_id)
            except (ContractLogicError, TimeExhausted) as error:
                # A deadline passed in between, or the network is slow. The next turn looks again.
                self._log.warning("job %d: %s", job_id, error)

    def _step(self, job_id: int, now: int) -> bool:
        """Returns true when there is nothing left to do for this job."""
        job = self._chain.job(job_id)
        if not self._chain.is_market_job(job):
            return True
        if job.status in ("open", "funded"):
            # After its expiry nobody can pay for a job or hand in a patch, so there will be nothing to judge.
            return job.expired_at <= now
        round_ = self._chain.round(job_id)
        if round_.commit_deadline == 0:
            return True  # It ended before anything was submitted.
        vote = self._chain.vote(job_id, self._account.address)
        if vote.verdict != "none":
            return self._publish_evidence(job_id, job, round_)
        if job.status in FINAL or round_.finalized:
            return True
        everyone_voted = round_.commits == self._panel_size
        if vote.commitment == NO_HASH:
            if everyone_voted or now > round_.commit_deadline:
                self._log.warning("job %d: too late to vote", job_id)
                return True
            self._lock(job_id, round_)
        elif everyone_voted or now > round_.commit_deadline:
            if now > round_.reveal_deadline:
                self._log.warning("job %d: too late to open the vote", job_id)
                return True
            self._open_vote(job_id, round_)
        return False

    def _lock(self, job_id: int, round_: Round) -> None:
        # A vote cannot be taken back, so the submission has to be in a block that will stay.
        if self._chain.round(job_id, "safe").deliverable != round_.deliverable:
            return
        ballot = self._ballot(job_id, round_)
        if not ballot:
            return
        value = commitment(self._chain.deployment, self._account.address, ballot)
        self._chain.send(self._account, self._chain.court.functions.commit(job_id, value))
        self._log.info("job %d: vote locked", job_id)

    def _open_vote(self, job_id: int, round_: Round) -> None:
        ballot = self._ballot(job_id, round_)
        if not ballot:
            return
        self._chain.send(
            self._account,
            self._chain.court.functions.reveal(
                job_id, ballot.verdict_number, ballot.result_bytes, ballot.salt
            ),
        )
        self._log.info("job %d: voted %s", job_id, ballot.verdict)

    def _publish_evidence(self, job_id: int, _job: Job, round_: Round) -> bool:
        """Only after the vote is open. Before that it would tell others what to copy."""
        path = self._path(job_id, round_)
        evidence = self._stored(path)
        if evidence is None or evidence.get("published"):
            return True
        if time.monotonic() < self._not_before.get(path.name, 0):
            return False
        try:
            self._publish(job_id, canonical.canonical_json(evidence["evidence"]))
        except Exception as error:
            # The vote counts either way. Explaining it can wait until the API is back.
            self._not_before[path.name] = time.monotonic() + RETRY_SECONDS
            self._log.info("job %d: evidence not published yet: %s", job_id, error)
            return False
        self._store(path, evidence["evidence"], published=True)
        self._log.info("job %d: evidence published", job_id)
        return True

    def _ballot(self, job_id: int, round_: Round) -> Ballot | None:
        """The vote for a job, or ``None`` while it is being worked out."""
        path = self._path(job_id, round_)
        stored = self._stored(path)
        if stored is None:
            evidence = self._work_out(job_id, path, round_)
            if evidence is None:
                return None
            self._store(path, evidence, published=False)
        else:
            evidence = stored["evidence"]
        return make_ballot(
            self._chain.deployment,
            self._account,
            job_id,
            round_.deliverable,
            evidence["verdict"],
            canonical.result_hash(evidence),
        )

    def _work_out(self, job_id: int, path: Path, round_: Round) -> Evidence | None:
        key = path.name
        running = self._running.get(key)
        if running is None:
            if time.monotonic() >= self._not_before.get(key, 0):
                self._log.info("job %d: running the tests", job_id)
                spec_hash = self._chain.spec_hash(job_id)
                self._running[key] = self._pool.submit(self._judge, spec_hash, round_.deliverable)
            return None
        if not running.done():
            return None
        del self._running[key]
        try:
            evidence = running.result()
        except NotYet as error:
            self._log.warning("job %d: cannot judge yet: %s", job_id, error)
            self._not_before[key] = time.monotonic() + RETRY_SECONDS
            return None
        except Exception:
            self._log.exception("job %d: judging failed", job_id)
            self._not_before[key] = time.monotonic() + RETRY_SECONDS
            return None
        if _is_missing(evidence):
            # Give the storage a moment before calling a file gone.
            since = self._missing_since.setdefault(key, time.monotonic())
            if time.monotonic() - since < self._missing_grace:
                self._not_before[key] = time.monotonic() + min(RETRY_SECONDS, self._missing_grace)
                return None
        return evidence

    def _path(self, job_id: int, round_: Round) -> Path:
        # A reorg can give the number to another job. The deliverable in the name keeps them apart.
        court = self._chain.deployment.court[2:10].lower()
        return self._folder / f"{court}-{job_id}-{round_.deliverable[2:18]}.json"

    def _stored(self, path: Path) -> dict[str, Any] | None:
        try:
            data: dict[str, Any] = json.loads(path.read_text(encoding="utf-8"))
        except (FileNotFoundError, ValueError):
            return None
        return data

    def _store(self, path: Path, evidence: Evidence, *, published: bool) -> None:
        temporary = path.with_suffix(".tmp")
        temporary.write_text(json.dumps({"evidence": evidence, "published": published}), encoding="utf-8")
        temporary.replace(path)


def _is_missing(evidence: Evidence) -> bool:
    return bool({"patch_unavailable", "snapshot_unavailable"} & set(evidence["reasons"]))
