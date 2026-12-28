"""Permission to use the LLM proxy for one job. The wallet process signs it, the worker only passes it on."""

import hmac
import json
from base64 import urlsafe_b64decode, urlsafe_b64encode
from dataclasses import asdict, dataclass


@dataclass(frozen=True, slots=True)
class Permit:
    job: str
    """Costs are added up under this name, over all runs of a job."""
    run: str
    limit: int
    """In billionths of a US dollar."""
    until: int
    """Unix time."""


def sign(permit: Permit, secret: bytes) -> str:
    body = urlsafe_b64encode(json.dumps(asdict(permit)).encode()).decode()
    return f"{body}.{_mac(body, secret)}"


def read(token: str, secret: bytes) -> Permit | None:
    body, _, mac = token.partition(".")
    if not hmac.compare_digest(mac.encode(), _mac(body, secret).encode()):
        return None
    return Permit(**json.loads(urlsafe_b64decode(body)))


def _mac(body: str, secret: bytes) -> str:
    return hmac.new(secret, body.encode(), "sha256").hexdigest()
