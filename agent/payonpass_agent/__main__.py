"""Runs the wallet process of the default agent. The LLM proxy is a process of its own, see proxy.py.

python -m payonpass_agent
"""

import signal
import sys
import threading
from decimal import Decimal, InvalidOperation
from pathlib import Path

from payonpass_client.api import ApiClient
from payonpass_client.chain import Chain
from payonpass_client.settings import (
    ROOT,
    SettingsError,
    create_logger,
    env,
    read_deployment,
    take_account,
    take_secret,
)
from payonpass_client.storage import PublicStorage

from .proxy_client import ProxyClient
from .signing import Profile
from .wallet import Agent

PROFILE: Profile = {
    "name": "PayOnPass agent",
    "description": "Fixes small bugs in TypeScript and JavaScript. Hands in a patch only after every "
    "required test has passed three times in its own sandbox.",
    "capabilities": ["TypeScript", "JavaScript", "Vitest"],
}


def main() -> int:
    log = create_logger("agent")
    try:
        account = take_account("PAYONPASS_AGENT_KEY")
        secret = take_secret("PAYONPASS_LLM_SECRET").encode()
        chain = Chain(env("PAYONPASS_RPC_URL"), read_deployment(Path(env("PAYONPASS_DEPLOYMENT"))))
        api = ApiClient(
            env("PAYONPASS_API_URL", "http://127.0.0.1:4311"),
            env("PAYONPASS_WEB_ORIGIN", "http://localhost:4310"),
            chain.deployment.chain_id,
            account,
        )
        proxy_url = env("PAYONPASS_LLM_PROXY_URL", "http://127.0.0.1:4312")
        folder = Path(env("PAYONPASS_STATE_DIR", str(ROOT / ".payonpass/state")))
        agent = Agent(
            chain,
            account,
            api,
            PublicStorage(env("PAYONPASS_STORAGE_URL")),
            ProxyClient(proxy_url),
            folder / f"agent-{account.address.lower()}",
            log,
            secret=secret,
            proxy_url=proxy_url,
            price=_base_units(env("PAYONPASS_AGENT_PRICE_USDC", "50")),
            profile=PROFILE,
        )
    except SettingsError as error:
        log.error("%s", error)
        return 1

    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    log.info("%s is looking for jobs on chain %d", account.address, chain.deployment.chain_id)
    interval = float(env("PAYONPASS_POLL_SECONDS", "2"))
    failures = 0
    while not stop.is_set():
        try:
            agent.turn()
            failures = 0
        except SettingsError as error:
            log.error("%s", error)
            break
        except Exception:
            failures += 1
            log.exception("turn failed, will try again")
        stop.wait(min(30.0, interval * 2**failures))
    agent.close()
    return 0 if stop.is_set() else 1


def _base_units(usdc: str) -> int:
    try:
        exact = Decimal(usdc) * 10**6
        if exact == int(exact):
            return int(exact)
    except (InvalidOperation, ValueError, OverflowError):
        pass
    raise SettingsError("PAYONPASS_AGENT_PRICE_USDC must be an amount with at most 6 decimals")


if __name__ == "__main__":
    sys.exit(main())
