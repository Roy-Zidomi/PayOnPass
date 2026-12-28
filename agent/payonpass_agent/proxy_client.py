"""How the wallet process and the worker talk to the LLM proxy."""

from dataclasses import dataclass
from typing import Any

import httpx

from .ledger import parse_usd
from .model import InvalidToolCall, Message, Tool, ToolCall

LIMITS = ("budget_reached", "time_reached")


class Stopped(Exception):
    """The proxy gives no more answers for this run. ``reason`` is what the job page shows."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


@dataclass(frozen=True, slots=True)
class Status:
    model: str
    scripted: bool
    job_limit: int
    left_today: int


@dataclass(frozen=True, slots=True)
class Reply:
    text: str
    calls: tuple[ToolCall, ...]
    cost: str
    """In US dollars."""


class ProxyClient:
    def __init__(self, url: str, token: str = "") -> None:
        self._http = httpx.Client(base_url=url, timeout=10)
        self._token = token

    def close(self) -> None:
        self._http.close()

    def status(self) -> Status:
        """Raises ``httpx.HTTPError`` when the proxy is not running."""
        data = self._http.get("/v1/status").raise_for_status().json()
        return Status(
            data["model"], data["scripted"], parse_usd(data["jobLimitUsd"]), parse_usd(data["leftTodayUsd"])
        )

    def spent(self, token: str) -> str:
        response = self._http.get("/v1/spent", headers=_bearer(token)).raise_for_status()
        return str(response.json()["spentUsd"])

    def complete(self, messages: list[Message], tools: list[Tool], seconds: float) -> Reply:
        """Raises ``InvalidToolCall``, or ``Stopped`` when there is no point in asking again."""
        try:
            response = self._http.post(
                "/v1/complete",
                json={"messages": messages, "tools": tools},
                headers=_bearer(self._token),
                timeout=httpx.Timeout(seconds, connect=10),
            )
            data: Any = response.json()
        except httpx.ReadTimeout as error:
            raise Stopped("time_reached") from error
        except (httpx.HTTPError, ValueError) as error:
            raise Stopped("provider_error") from error
        if response.is_success:
            return Reply(data["text"], tuple(ToolCall(**call) for call in data["calls"]), data["costUsd"])
        code = data["error"]["code"]
        if code == "invalid_tool_call":
            raise InvalidToolCall(data["error"]["message"])
        raise Stopped(code if code in LIMITS else "provider_error")


def _bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}
