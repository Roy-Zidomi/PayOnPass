"""How a vote is locked (PRD 8.2)."""

import hmac
from dataclasses import dataclass

from eth_abi.abi import encode
from eth_account.signers.local import LocalAccount
from eth_utils.crypto import keccak

from payonpass_client.chain import ROUND, VERDICTS
from payonpass_client.settings import Deployment


@dataclass(frozen=True, slots=True)
class Ballot:
    """One vote, with everything needed to open it later."""

    job_id: int
    verdict: str
    result_hash: str
    salt: bytes

    @property
    def verdict_number(self) -> int:
        return VERDICTS.index(self.verdict)

    @property
    def result_bytes(self) -> bytes:
        return bytes.fromhex(self.result_hash.removeprefix("0x"))


def make_ballot(
    deployment: Deployment, account: LocalAccount, job_id: int, deliverable: str, verdict: str, result: str
) -> Ballot:
    """The salt depends only on the key and the job. After a crash the same vote can be opened again."""
    context = encode(
        ["string", "uint256", "address", "uint256", "uint256", "bytes32"],
        [
            "payonpass.salt.v1",
            deployment.chain_id,
            deployment.court,
            job_id,
            ROUND,
            bytes.fromhex(deliverable.removeprefix("0x")),
        ],
    )
    salt = hmac.digest(bytes(account.key), context, "sha256")
    return Ballot(job_id, verdict, result, salt)


def commitment(deployment: Deployment, verifier: str, ballot: Ballot) -> bytes:
    """Same value as ``VerificationCourt.commitmentOf``.

    Calculated here on purpose. Asking an RPC for it would tell its operator the vote before it is opened.
    """
    return keccak(
        encode(
            ["uint256", "address", "uint256", "uint256", "address", "uint8", "bytes32", "bytes32"],
            [
                deployment.chain_id,
                deployment.court,
                ballot.job_id,
                ROUND,
                verifier,
                ballot.verdict_number,
                ballot.result_bytes,
                ballot.salt,
            ],
        )
    )
