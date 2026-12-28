"""A local chain with the market on it, for tests. Driven by packages/shared/testing/cli.ts."""

import json
import subprocess
from pathlib import Path
from typing import Any, Self

from eth_account import Account
from eth_account.signers.local import LocalAccount

from .chain import Chain
from .settings import ROOT, read_deployment

# The phrase every Anvil chain uses unless told otherwise. Public, so these accounts are worthless elsewhere.
_PHRASE = "test test test test test test test test test test test junk"
_ROLES = ("deployer", "client", "agent", "verifier", "keeper", "careless_agent", "stranger")


def local_account(role: str) -> LocalAccount:
    Account.enable_unaudited_hdwallet_features()
    account: LocalAccount = Account.from_mnemonic(
        _PHRASE, account_path=f"m/44'/60'/0'/0/{_ROLES.index(role)}"
    )
    return account


class LocalMarket:
    """Calls the TypeScript driver, so that both languages test against the same chain and deploy script."""

    def __init__(self, name: str) -> None:
        verifier = local_account("verifier").address
        self._process = subprocess.Popen(
            ["node", str(ROOT / "packages/shared/testing/cli.ts"), name, verifier],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            text=True,
            encoding="utf-8",
        )
        ready = self._read()
        self.rpc_url: str = ready["rpcUrl"]
        self.deployment_file = Path(ready["deploymentFile"])
        self.chain = Chain(self.rpc_url, read_deployment(self.deployment_file))

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        assert self._process.stdin
        self._process.stdin.close()
        self._process.wait(timeout=60)

    def call(self, method: str, *args: Any) -> Any:
        """Integers go to TypeScript as bigint. A Python float becomes a plain number there."""
        assert self._process.stdin
        self._process.stdin.write(json.dumps({"method": method, "args": list(map(_encode, args))}) + "\n")
        self._process.stdin.flush()
        answer = self._read()
        if "error" in answer:
            raise RuntimeError(answer["error"])
        return _decode(answer["result"])

    def funded_job(self, spec_hash: str) -> int:
        return int(self.call("fundedJob", spec_hash))

    def submit(self, job_id: int, deliverable: str) -> None:
        self.call("submit", job_id, deliverable)

    def warp(self, seconds: float) -> None:
        self.call("warp", float(seconds))

    def settle_blocks(self) -> None:
        """Mines until everything so far is in a safe block."""
        self.call("settleBlocks")

    def _read(self) -> Any:
        assert self._process.stdout
        line = self._process.stdout.readline()
        if not line:
            raise RuntimeError(f"the local chain did not start (code {self._process.wait(timeout=60)})")
        return json.loads(line)


def _encode(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _encode(part) for key, part in value.items()}
    return f"{value}n" if isinstance(value, int) and not isinstance(value, bool) else value


def _decode(value: Any) -> Any:
    if isinstance(value, str) and value.endswith("n") and value[:-1].isdigit():
        return int(value[:-1])
    return value
