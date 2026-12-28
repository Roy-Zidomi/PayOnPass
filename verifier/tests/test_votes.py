"""How votes reach a real chain. The judge is a stand-in here, see test_judge.py for the real one."""

import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from payonpass_client.settings import SettingsError
from payonpass_client.testing import LocalMarket, local_account
from payonpass_runner import canonical
from payonpass_verifier.judge import NotYet
from payonpass_verifier.node import Verifier
from payonpass_verifier.votes import commitment, make_ballot

SPEC_HASH = "0x" + "5e" * 32
PATCH_HASH = "0x" + "d1" * 32
ACCOUNT = local_account("verifier")
LOG = logging.getLogger("verifier-test")


@pytest.fixture(scope="module")
def market() -> Iterator[LocalMarket]:
    with LocalMarket("test-verifier") as running:
        yield running


def evidence(verdict: str = "pass", reasons: tuple[str, ...] = ()) -> dict[str, Any]:
    return {
        "schemaVersion": "1.0",
        "specHash": SPEC_HASH,
        "deliverable": PATCH_HASH,
        "verdict": verdict,
        "reasons": list(reasons),
        "patch": None,
        "runs": 3,
        "tests": [],
    }


class Judge:
    """Gives prepared answers and counts how often it was asked."""

    def __init__(self, *answers: Any) -> None:
        self.answers = list(answers)
        self.calls = 0

    def __call__(self, _spec_hash: str, _deliverable: str) -> dict[str, Any]:
        self.calls += 1
        answer = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        if isinstance(answer, Exception):
            raise answer
        result: dict[str, Any] = answer
        return result


class Published(list[tuple[int, bytes]]):
    def __call__(self, job_id: int, data: bytes) -> None:
        self.append((job_id, data))


def start(market: LocalMarket, folder: Path, judge: Any, published: Any = None, **options: Any) -> Verifier:
    publish = Published() if published is None else published
    return Verifier(market.chain, ACCOUNT, judge, publish, folder, LOG, missing_grace=0, **options)


def run(verifier: Verifier, turns: int = 8) -> None:
    for _ in range(turns):
        verifier.turn()
        verifier._pool.submit(lambda: None).result()  # wait for the judge
        verifier._not_before.clear()


def submitted_job(market: LocalMarket) -> int:
    job_id = market.funded_job(SPEC_HASH)
    market.submit(job_id, PATCH_HASH)
    market.settle_blocks()
    return job_id


def verdict_of(market: LocalMarket, job_id: int) -> str:
    return market.chain.vote(job_id, ACCOUNT.address).verdict


@pytest.mark.docker
def test_VRF2_the_commitment_is_the_one_the_contract_expects(market: LocalMarket) -> None:
    chain = market.chain
    ballot = make_ballot(chain.deployment, ACCOUNT, 7, PATCH_HASH, "invalid", "0x" + "ab" * 32)
    expected = chain.court.functions.commitmentOf(
        7, ACCOUNT.address, ballot.verdict_number, ballot.result_bytes, ballot.salt
    ).call()
    assert commitment(chain.deployment, ACCOUNT.address, ballot) == expected
    other_job = make_ballot(chain.deployment, ACCOUNT, 8, PATCH_HASH, "invalid", "0x" + "ab" * 32)
    assert other_job.salt != ballot.salt


@pytest.mark.docker
@pytest.mark.parametrize("verdict", ["pass", "fail", "invalid"])
def test_VRF1_votes_what_the_tests_say_and_then_explains_it(
    market: LocalMarket, tmp_path: Path, verdict: str
) -> None:
    job_id = submitted_job(market)
    published = Published()
    verifier = start(market, tmp_path, Judge(evidence(verdict)), published)
    seen = []
    for _ in range(8):
        before = len(published)
        run(verifier, 1)
        seen.append((verdict_of(market, job_id), len(published) - before))
    assert verdict_of(market, job_id) == verdict
    data = canonical.canonical_json(evidence(verdict))
    assert published == [(job_id, data)]
    # Nothing is published while the vote is still closed.
    assert all(count == 0 for state, count in seen if state == "none")
    vote = market.chain.court.functions.voteOf(job_id, ACCOUNT.address).call()
    assert "0x" + vote[1].hex() == canonical.result_hash(evidence(verdict)) == canonical.sha256(data)


@pytest.mark.docker
def test_waits_until_the_submission_is_in_a_safe_block(market: LocalMarket, tmp_path: Path) -> None:
    job_id = market.funded_job(SPEC_HASH)
    market.settle_blocks()
    market.submit(job_id, PATCH_HASH)
    judge = Judge(evidence())
    verifier = start(market, tmp_path, judge)
    run(verifier, 3)
    assert judge.calls == 0
    market.settle_blocks()
    run(verifier)
    assert verdict_of(market, job_id) == "pass"


@pytest.mark.docker
def test_does_not_vote_while_it_cannot_tell(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    judge = Judge(NotYet("the storage is away"), NotYet("the storage is away"), evidence("fail"))
    verifier = start(market, tmp_path, judge)
    run(verifier, 3)
    assert market.chain.round(job_id).commits == 0
    run(verifier)
    assert verdict_of(market, job_id) == "fail"


@pytest.mark.docker
def test_gives_the_storage_time_before_calling_a_patch_missing(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    judge = Judge(evidence("fail", ("patch_unavailable",)), evidence("pass"))
    verifier = Verifier(market.chain, ACCOUNT, judge, Published(), tmp_path, LOG, missing_grace=60)
    run(verifier)
    assert verdict_of(market, job_id) == "pass"


@pytest.mark.docker
def test_opens_the_same_vote_after_losing_everything(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    first = start(market, tmp_path / "first", Judge(evidence()))
    for _ in range(6):
        run(first, 1)
        if market.chain.round(job_id).commits == 1:
            break
    assert verdict_of(market, job_id) == "none"
    # A new process, without the notes of the old one. It has to run the tests again.
    judge = Judge(evidence())
    run(start(market, tmp_path / "second", judge))
    assert judge.calls == 1
    assert verdict_of(market, job_id) == "pass"


@pytest.mark.docker
def test_does_not_run_the_tests_again_after_a_restart(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    first = start(market, tmp_path, Judge(evidence()))
    for _ in range(6):
        run(first, 1)
        if market.chain.round(job_id).commits == 1:
            break
    judge = Judge(evidence())
    run(start(market, tmp_path, judge))
    assert judge.calls == 0
    assert verdict_of(market, job_id) == "pass"


@pytest.mark.docker
def test_publishes_the_evidence_once_the_api_is_back(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    attempts = []

    def flaky(job: int, _data: bytes) -> None:
        attempts.append(job)
        if len(attempts) < 3:
            raise ConnectionError("the API is away")

    run(start(market, tmp_path, Judge(evidence()), flaky), 10)
    assert verdict_of(market, job_id) == "pass"
    assert attempts == [job_id] * 3


@pytest.mark.docker
def test_VRF3_gives_up_when_the_time_to_vote_is_over(market: LocalMarket, tmp_path: Path) -> None:
    job_id = submitted_job(market)
    market.warp(31 * 60)
    judge = Judge(evidence())
    run(start(market, tmp_path, judge))
    assert judge.calls == 0
    assert market.chain.round(job_id).commits == 0


@pytest.mark.docker
@pytest.mark.parametrize("method", ["createJob", "fundedJob"])
def test_forgets_abandoned_jobs_after_their_expiry(market: LocalMarket, tmp_path: Path, method: str) -> None:
    """They would take more and more of the requests that a public RPC allows."""
    job_id = market.call(method, SPEC_HASH)
    verifier = start(market, tmp_path, Judge(evidence()))
    run(verifier, 1)
    assert job_id in verifier._open
    market.warp(2 * 86_400)
    run(verifier, 1)
    assert job_id not in verifier._open


@pytest.mark.docker
def test_refuses_to_start_without_a_seat_on_the_panel(market: LocalMarket, tmp_path: Path) -> None:
    with pytest.raises(SettingsError, match="not on the panel"):
        Verifier(market.chain, local_account("stranger"), Judge(evidence()), Published(), tmp_path, LOG)
