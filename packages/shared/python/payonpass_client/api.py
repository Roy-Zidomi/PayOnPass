"""Client of the PayOnPass API for processes that hold a wallet."""

import hashlib
from datetime import UTC, datetime
from typing import Any
from urllib.parse import urlsplit

import httpx
from eth_account.messages import encode_defunct
from eth_account.signers.local import LocalAccount


class ApiError(RuntimeError):
    def __init__(self, status: int, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.status = status
        self.code = code


class ApiClient:
    """Signs in when it has to. ``web_origin`` is part of the signed message and comes from our own settings,
    so a wrong API address cannot collect sign-ins for another site."""

    def __init__(self, url: str, web_origin: str, chain_id: int, account: LocalAccount) -> None:
        self._http = httpx.Client(base_url=url, timeout=30)
        self._web_origin = web_origin.rstrip("/")
        self._chain_id = chain_id
        self._account = account

    def close(self) -> None:
        self._http.close()

    def request(self, method: str, path: str, body: Any = None) -> Any:
        """Raises ``ApiError`` for a refusal and ``httpx.HTTPError`` when the API cannot be reached."""
        response = self._http.request(method, path, json=body)
        if response.status_code == 401 and _code(response) == "sign_in_required":
            self._sign_in()
            response = self._http.request(method, path, json=body)
        if response.is_success:
            return response.json()
        if response.status_code >= 500:
            response.raise_for_status()
        message = str(_error(response).get("message", ""))
        raise ApiError(response.status_code, _code(response), message)

    def upload(self, job_id: int, kind: str, data: bytes) -> str:
        """Stores a file under its hash and returns the hash. Doing it twice is harmless."""
        sha256 = f"0x{hashlib.sha256(data).hexdigest()}"
        ticket = self.request(
            "POST", f"/v1/jobs/{job_id}/artifacts", {"kind": kind, "sha256": sha256, "size": len(data)}
        )
        if ticket["needed"]:
            httpx.put(ticket["url"], headers=ticket["headers"], content=data, timeout=60).raise_for_status()
        return sha256

    def _sign_in(self) -> None:
        nonce = self.request("POST", "/v1/auth/nonce")["nonce"]
        issued_at = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        # The text form of EIP-4361.
        message = (
            f"{urlsplit(self._web_origin).netloc} wants you to sign in with your Ethereum account:\n"
            f"{self._account.address}\n\n"
            "Sign in to PayOnPass\n\n"
            f"URI: {self._web_origin}\n"
            "Version: 1\n"
            f"Chain ID: {self._chain_id}\n"
            f"Nonce: {nonce}\n"
            f"Issued At: {issued_at}"
        )
        signature = self._account.sign_message(encode_defunct(text=message)).signature.to_0x_hex()
        # The answer sets the session cookie, which the client keeps.
        self.request("POST", "/v1/auth/verify", {"message": message, "signature": signature})


def _error(response: httpx.Response) -> dict[str, Any]:
    try:
        error = response.json()["error"]
    except (ValueError, KeyError, TypeError):
        return {}
    return error if isinstance(error, dict) else {}


def _code(response: httpx.Response) -> str:
    return str(_error(response).get("code", f"http_{response.status_code}"))
