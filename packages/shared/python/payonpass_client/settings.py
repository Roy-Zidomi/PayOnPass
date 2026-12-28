"""Settings from the environment, and the addresses of a deployment."""

import json
import logging
import os
import sys
from dataclasses import dataclass
from pathlib import Path

from eth_account import Account
from eth_account.signers.local import LocalAccount
from eth_typing import ChecksumAddress
from eth_utils.address import to_checksum_address

ROOT = Path(__file__).resolve().parents[4]
LOCAL_CHAIN = 31337
BASE_SEPOLIA = 84532
# Everything a child process may see. It handles files of strangers, so keys and tokens stay out.
PASSED_ON = (
    "PATH",
    "SYSTEMROOT",
    "WINDIR",
    "TEMP",
    "TMP",
    "TMPDIR",
    "HOME",
    "USERPROFILE",
    "DOCKER_HOST",
    "DOCKER_CONTEXT",
    "PAYONPASS_RUNTIME",
)


class SettingsError(RuntimeError):
    """The process cannot start with these settings. The message never contains a value."""


@dataclass(frozen=True, slots=True)
class Deployment:
    chain_id: int
    start_block: int
    commerce: ChecksumAddress
    court: ChecksumAddress
    market_hook: ChecksumAddress


def env(name: str, default: str | None = None) -> str:
    value = os.environ.get(name) or default
    if not value:
        raise SettingsError(f"{name} is not set. See .env.example.")
    return value


def take_secret(name: str) -> str:
    """Reads a secret and removes it from the environment, so that no child process can see it."""
    value = env(name)
    del os.environ[name]
    return value


def take_account(name: str) -> LocalAccount:
    key = take_secret(name)
    try:
        account: LocalAccount = Account.from_key(key)
    except Exception:
        # The original error could quote the key.
        raise SettingsError(f"{name} is not a valid private key") from None
    return account


def read_deployment(path: Path) -> Deployment:
    data = json.loads(path.read_text(encoding="utf-8"))
    chain_id = int(data["chainId"])
    if chain_id not in (LOCAL_CHAIN, BASE_SEPOLIA):
        raise SettingsError(f"chain {chain_id} is not supported. PayOnPass runs on test networks only.")
    return Deployment(
        chain_id=chain_id,
        start_block=int(data["startBlock"]),
        commerce=to_checksum_address(data["commerce"]),
        court=to_checksum_address(data["court"]),
        market_hook=to_checksum_address(data["marketHook"]),
    )


def child_environment(*python_path: Path) -> dict[str, str]:
    """The environment for a process that works with repo files."""
    passed = {name: value for name in PASSED_ON if (value := os.environ.get(name))}
    folders = python_path or (ROOT / "runner",)
    return passed | {"PYTHONPATH": os.pathsep.join(map(str, folders)), "PYTHONUTF8": "1"}


def create_logger(service: str) -> logging.Logger:
    handler = logging.StreamHandler(sys.stdout)
    handler.setFormatter(_JsonLines(service))
    logger = logging.getLogger(service)
    logger.handlers = [handler]
    logger.setLevel(os.environ.get("LOG_LEVEL", "info").upper())
    logger.propagate = False
    return logger


class _JsonLines(logging.Formatter):
    """One JSON object per line, like the TypeScript services write them."""

    def __init__(self, service: str) -> None:
        super().__init__()
        self._service = service

    def format(self, record: logging.LogRecord) -> str:
        line = {
            "level": record.levelname.lower(),
            "time": int(record.created * 1000),
            "service": self._service,
            "msg": record.getMessage(),
        }
        if record.exc_info:
            line["err"] = self.formatException(record.exc_info)
        return json.dumps(line, ensure_ascii=False)
