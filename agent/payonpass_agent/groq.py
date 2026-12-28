"""Groq's chat completions API.

https://console.groq.com/docs/api-reference#chat-create and https://console.groq.com/docs/tool-use, read on
2026-12-28.
"""

import json
from dataclasses import dataclass
from typing import Any

import httpx

from payonpass_client.settings import SettingsError

from .model import Answer, InvalidToolCall, Message, ProviderError, Tool, ToolCall

URL = "https://api.groq.com/openai/v1"
DEFAULT_MODEL = "openai/gpt-oss-120b"
# Reasoning counts as well, so the default of 1024 could be used up before a tool is called.
MAX_ANSWER_TOKENS = 3000
# What Groq adds to a request on its side.
_TEMPLATE_TOKENS = 1000
_BUSY = (498, 500, 502, 503)


@dataclass(frozen=True, slots=True)
class Price:
    """Per token, in billionths of a US dollar. That is the price per million tokens times 1000."""

    input: int
    cached_input: int
    output: int


# https://console.groq.com/docs/model/openai/gpt-oss-120b and .../gpt-oss-20b, read on 2026-12-28.
PRICES = {
    "openai/gpt-oss-120b": Price(330, 170, 710),
    "openai/gpt-oss-20b": Price(170, 90, 360),
}


class Groq:
    scripted = False

    def __init__(self, key: str, model: str = DEFAULT_MODEL, url: str = URL) -> None:
        if model not in PRICES:
            raise SettingsError(f"no price is known for {model}. Choose from: {', '.join(PRICES)}")
        self.name = model
        self._price = PRICES[model]
        self._http = httpx.Client(
            base_url=url,
            headers={"Authorization": f"Bearer {key}"},
            timeout=httpx.Timeout(180, connect=10),
        )

    def close(self) -> None:
        self._http.close()

    def highest_cost(self, messages: list[Message], tools: list[Tool]) -> int:
        # A token is at least one byte, so there are never more tokens than bytes.
        size = len(json.dumps([messages, tools], ensure_ascii=False).encode())
        return (size + _TEMPLATE_TOKENS) * self._price.input + MAX_ANSWER_TOKENS * self._price.output

    def complete(self, run: str, messages: list[Message], tools: list[Tool]) -> Answer:
        request = {
            "model": self.name,
            "messages": messages,
            "tools": tools,
            "max_completion_tokens": MAX_ANSWER_TOKENS,
            "reasoning_effort": "medium",
            "include_reasoning": False,
        }
        try:
            response = self._http.post("/chat/completions", json=request)
        except (httpx.ConnectError, httpx.ConnectTimeout) as error:
            raise ProviderError("Groq cannot be reached", charged=False, retry_after=5) from error
        except httpx.HTTPError as error:
            raise ProviderError("Groq did not answer", charged=True, retry_after=5) from error
        if not response.is_success:
            raise _problem(response)
        try:
            data = response.json()
            message = data["choices"][0]["message"]
            calls = tuple(
                ToolCall(str(call["id"]), str(call["function"]["name"]), str(call["function"]["arguments"]))
                for call in message.get("tool_calls") or []
            )
            # An escaped half of a surrogate pair has no UTF-8 form and could not be sent back.
            text = str(message.get("content") or "").encode("utf-8", "replace").decode()
        except (ValueError, KeyError, IndexError, TypeError, AttributeError) as error:
            raise ProviderError("the answer of Groq has no message", charged=True, retry_after=5) from error
        return Answer(text, calls, self._cost(data.get("usage")))

    def _cost(self, usage: Any) -> int | None:
        try:
            prompt, completion = int(usage["prompt_tokens"]), int(usage["completion_tokens"])
            cached = int((usage.get("prompt_tokens_details") or {}).get("cached_tokens") or 0)
        except (KeyError, TypeError, ValueError, AttributeError):
            return None
        price = self._price
        return (prompt - cached) * price.input + cached * price.cached_input + completion * price.output


def _problem(response: httpx.Response) -> Exception:
    try:
        error: Any = response.json()["error"]
    except (ValueError, KeyError, TypeError):
        error = {}
    if not isinstance(error, dict):
        error = {}
    if "failed_generation" in error:
        return InvalidToolCall(str(error["failed_generation"]))
    status = response.status_code
    if status == 429:
        wait = _seconds(response.headers.get("retry-after"))
        return ProviderError("the rate limit of Groq is reached", charged=False, retry_after=wait or 10)
    if status in _BUSY:
        return ProviderError(f"Groq has a problem (status {status})", charged=True, retry_after=5)
    message = str(error.get("message", ""))[:300]
    return ProviderError(f"Groq refused the request (status {status}): {message}", charged=False)


def _seconds(value: str | None) -> float | None:
    try:
        return float(value) if value else None
    except ValueError:
        return None
