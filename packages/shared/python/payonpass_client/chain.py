"""Reads and changes the market contracts."""

import json
from dataclasses import dataclass
from typing import Any, Literal

from eth_account.signers.local import LocalAccount
from eth_typing import ChecksumAddress
from hexbytes import HexBytes
from web3 import Web3
from web3.contract import Contract
from web3.contract.contract import ContractFunction
from web3.types import TxReceipt

from .settings import ROOT, Deployment, SettingsError

# Order of IAgenticCommerce.JobStatus and IVerificationCourt.Verdict.
STATUSES = ("open", "funded", "submitted", "completed", "rejected", "expired")
VERDICTS = ("none", "pass", "fail", "invalid", "inconclusive")
ROUND = 1
RECEIPT_TIMEOUT = 120
# Ten questions per second, the default of web3.py, would use up what a public RPC allows.
RECEIPT_POLL = 1

type BlockTag = Literal["latest", "safe"]


class TransactionReverted(RuntimeError):
    pass


@dataclass(frozen=True, slots=True)
class Job:
    client: ChecksumAddress
    provider: ChecksumAddress
    budget: int
    expired_at: int
    status: str
    evaluator: ChecksumAddress
    hook: ChecksumAddress


@dataclass(frozen=True, slots=True)
class Round:
    deliverable: str
    commit_deadline: int
    reveal_deadline: int
    commits: int
    finalized: bool


@dataclass(frozen=True, slots=True)
class Vote:
    commitment: str
    verdict: str


class Chain:
    def __init__(self, rpc_url: str, deployment: Deployment) -> None:
        self.web3 = Web3(Web3.HTTPProvider(rpc_url, request_kwargs={"timeout": 15}))
        self.deployment = deployment
        if self.web3.eth.chain_id != deployment.chain_id:
            raise SettingsError(f"the RPC does not serve chain {deployment.chain_id}")
        self.commerce = self._contract("AgenticCommerce", deployment.commerce)
        self.court = self._contract("VerificationCourt", deployment.court)
        self.hook = self._contract("MarketHook", deployment.market_hook)

    def _contract(self, name: str, address: ChecksumAddress) -> Contract:
        abi = json.loads((ROOT / f"packages/shared/abi/{name}.json").read_text(encoding="utf-8"))
        if not self.web3.eth.get_code(address):
            raise SettingsError(f"there is no {name} contract at {address}")
        return self.web3.eth.contract(address=address, abi=abi)

    def now(self) -> int:
        return int(self.web3.eth.get_block("latest")["timestamp"])

    def job_count(self) -> int:
        return int(self.commerce.functions.jobCount().call())

    def job(self, job_id: int, block: BlockTag = "latest") -> Job:
        client, budget, provider, expired_at, status, evaluator, hook = self.commerce.functions.getJob(
            job_id
        ).call(block_identifier=block)
        return Job(client, provider, budget, expired_at, STATUSES[status], evaluator, hook)

    def spec_hash(self, job_id: int, block: BlockTag = "latest") -> str:
        return str(self.commerce.functions.descriptionOf(job_id).call(block_identifier=block))

    def is_market_job(self, job: Job) -> bool:
        """TGS-4: a job with another evaluator or hook is none of our business."""
        return job.evaluator == self.deployment.court and job.hook == self.deployment.market_hook

    def submit_deadline(self, job: Job) -> int:
        return int(self.hook.functions.submitDeadline(job.expired_at).call())

    def round(self, job_id: int, block: BlockTag = "latest") -> Round:
        value = self.court.functions.roundOf(job_id).call(block_identifier=block)
        deliverable, commit_deadline, reveal_deadline, commits, _reveals, finalized, *_ = value
        return Round(_hex(deliverable), commit_deadline, reveal_deadline, commits, finalized)

    def vote(self, job_id: int, verifier: ChecksumAddress) -> Vote:
        commitment, _result, verdict = self.court.functions.voteOf(job_id, verifier).call()
        return Vote(_hex(commitment), VERDICTS[verdict])

    def send(self, account: LocalAccount, call: ContractFunction) -> TxReceipt:
        """Signs, sends and waits. Callers look at the contract first, so a retry never repeats an action.

        Raises ``ContractLogicError`` before anything is sent when the call would fail.
        """
        transaction: Any = call.build_transaction(
            {
                "from": account.address,
                "chainId": self.deployment.chain_id,
                "nonce": self.web3.eth.get_transaction_count(account.address),
            }
        )
        signed = account.sign_transaction(transaction)
        tx_hash = self.web3.eth.send_raw_transaction(signed.raw_transaction)
        receipt = self.web3.eth.wait_for_transaction_receipt(
            tx_hash, timeout=RECEIPT_TIMEOUT, poll_latency=RECEIPT_POLL
        )
        if receipt["status"] != 1:
            raise TransactionReverted(f"{call.fn_name} failed in {tx_hash.to_0x_hex()}")
        return receipt


def _hex(value: bytes) -> str:
    return HexBytes(value).to_0x_hex()
