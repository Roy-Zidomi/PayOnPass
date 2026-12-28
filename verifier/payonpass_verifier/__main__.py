"""Runs a verifier node.

python -m payonpass_verifier            watch jobs and vote
python -m payonpass_verifier withdraw   collect the fees that were earned
"""

import signal
import sys
import threading
from pathlib import Path

from payonpass_client.api import ApiClient
from payonpass_client.chain import Chain
from payonpass_client.settings import ROOT, SettingsError, create_logger, env, read_deployment, take_account
from payonpass_client.storage import PublicStorage

from .judge import Judgement
from .node import Verifier


def main(argv: list[str]) -> int:
    if argv not in ([], ["withdraw"]):
        print(__doc__, file=sys.stderr)
        return 2
    log = create_logger("verifier")
    try:
        account = take_account("PAYONPASS_VERIFIER_KEY")
        chain = Chain(env("PAYONPASS_RPC_URL"), read_deployment(Path(env("PAYONPASS_DEPLOYMENT"))))
        if argv == ["withdraw"]:
            chain.send(account, chain.court.functions.withdraw())
            log.info("fees sent to %s", account.address)
            return 0
        api = ApiClient(
            env("PAYONPASS_API_URL", "http://127.0.0.1:4311"),
            env("PAYONPASS_WEB_ORIGIN", "http://localhost:4310"),
            chain.deployment.chain_id,
            account,
        )
        folder = Path(env("PAYONPASS_STATE_DIR", str(ROOT / ".payonpass/state")))
        verifier = Verifier(
            chain,
            account,
            Judgement(PublicStorage(env("PAYONPASS_STORAGE_URL"))),
            lambda job_id, evidence: _publish(api, job_id, evidence),
            folder / f"verifier-{account.address.lower()}",
            log,
            missing_grace=int(env("PAYONPASS_MISSING_GRACE_SECONDS", "60")),
        )
    except SettingsError as error:
        log.error("%s", error)
        return 1

    stop = threading.Event()
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: stop.set())
    log.info("%s is watching jobs on chain %d", account.address, chain.deployment.chain_id)
    interval = float(env("PAYONPASS_POLL_SECONDS", "2"))
    failures = 0
    while not stop.is_set():
        try:
            verifier.turn()
            failures = 0
        except Exception:
            failures += 1
            log.exception("turn failed, will try again")
        stop.wait(min(30.0, interval * 2**failures))
    verifier.close()
    return 0


def _publish(api: ApiClient, job_id: int, evidence: bytes) -> None:
    api.upload(job_id, "evidence", evidence)


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
