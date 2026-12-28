"""What the agent signs besides transactions: its offers (PNW-2) and its profile (PNW-1)."""

from typing import Any, TypedDict

from eth_account.messages import encode_typed_data
from eth_account.signers.local import LocalAccount

from payonpass_client.settings import Deployment

_OFFER = {
    "Offer": [
        {"name": "jobId", "type": "uint256"},
        {"name": "specHash", "type": "bytes32"},
        {"name": "provider", "type": "address"},
        {"name": "price", "type": "uint256"},
        {"name": "workSeconds", "type": "uint256"},
        {"name": "expiresAt", "type": "uint256"},
    ]
}
_PROFILE = {
    "AgentProfile": [
        {"name": "wallet", "type": "address"},
        {"name": "name", "type": "string"},
        {"name": "description", "type": "string"},
        {"name": "capabilities", "type": "string[]"},
        {"name": "signedAt", "type": "uint256"},
    ]
}


class Profile(TypedDict):
    name: str
    description: str
    capabilities: list[str]


def sign_offer(
    account: LocalAccount,
    deployment: Deployment,
    *,
    job_id: int,
    spec_hash: str,
    price: int,
    work_seconds: int,
    expires_at: int,
) -> str:
    """The contract checks this signature when the client accepts, so nobody can change the price."""
    message = {
        "jobId": job_id,
        "specHash": bytes.fromhex(spec_hash.removeprefix("0x")),
        "provider": account.address,
        "price": price,
        "workSeconds": work_seconds,
        "expiresAt": expires_at,
    }
    return _sign(account, _domain(deployment.chain_id, deployment.market_hook), _OFFER, message)


def sign_profile(account: LocalAccount, chain_id: int, profile: Profile, signed_at: int) -> str:
    message = {"wallet": account.address, **profile, "signedAt": signed_at}
    return _sign(account, _domain(chain_id), _PROFILE, message)


def _domain(chain_id: int, contract: str | None = None) -> dict[str, Any]:
    domain: dict[str, Any] = {"name": "PayOnPass", "version": "1", "chainId": chain_id}
    return domain | ({"verifyingContract": contract} if contract else {})


def _sign(account: LocalAccount, domain: Any, types: Any, message: Any) -> str:
    return account.sign_message(encode_typed_data(domain, types, message)).signature.to_0x_hex()
