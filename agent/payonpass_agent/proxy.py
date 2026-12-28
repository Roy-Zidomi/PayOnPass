"""The LLM proxy: the only process with the API key, and the one that enforces the spending limits.

python -m payonpass_agent.proxy

It is asked by the worker, which reads files of strangers. So a request cannot choose the model, the length
of the answer or its own limit. The permit that comes with it was signed by the wallet process.
"""

import json
import logging
import signal
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import asdict
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

from payonpass_client.settings import ROOT, SettingsError, create_logger, env, take_secret

from .groq import DEFAULT_MODEL, Groq
from .ledger import Ledger, format_usd, parse_usd
from .model import InvalidToolCall, Message, Provider, ProviderError, Tool
from .permit import Permit, read
from .scripted import Scripted

TRIES = 6
MAX_WAIT_SECONDS = 120
MAX_REQUEST_BYTES = 1024 * 1024


class Refused(Exception):
    def __init__(self, status: int, code: str, message: str = "") -> None:
        super().__init__(message)
        self.status = status
        self.code = code


class Proxy:
    def __init__(
        self,
        provider: Provider,
        ledger: Ledger,
        secret: bytes,
        log: logging.Logger,
        *,
        job_limit: int,
        day_limit: int,
        clock: Callable[[], float] = time.time,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._provider = provider
        self._ledger = ledger
        self._secret = secret
        self._log = log
        self._job_limit = job_limit
        self._day_limit = day_limit
        self._clock = clock
        self._sleep = sleep

    def status(self) -> dict[str, Any]:
        spent = self._ledger.spent_since_yesterday(int(self._clock()))
        return {
            "model": self._provider.name,
            "scripted": self._provider.scripted,
            "jobLimitUsd": format_usd(self._job_limit),
            "leftTodayUsd": format_usd(max(0, self._day_limit - spent)),
        }

    def spent(self, token: str) -> dict[str, Any]:
        return {"spentUsd": format_usd(self._ledger.spent_on(self._permit(token).job))}

    def complete(self, token: str, request: Any) -> dict[str, Any]:
        """Books the highest possible cost, asks the model, then books the real cost."""
        permit = self._permit(token)
        messages, tools = _checked(request)
        highest = self._provider.highest_cost(messages, tools)
        limit = min(permit.limit, self._job_limit)
        for attempt in range(TRIES):
            now = self._clock()
            if now >= permit.until:
                raise Refused(403, "time_reached")
            call = self._ledger.reserve(
                permit.job, highest, job_limit=limit, day_limit=self._day_limit, now=int(now)
            )
            if call is None:
                raise Refused(403, "budget_reached")
            try:
                answer = self._provider.complete(permit.run, messages, tools)
            except InvalidToolCall as error:
                raise Refused(422, "invalid_tool_call", str(error)[:500]) from error
            except ProviderError as error:
                self._log.warning("job %s: %s", permit.job, error)
                if not error.charged:
                    self._ledger.settle(call, 0)
                if error.retry_after is None:
                    break
                wait = max(error.retry_after, 2**attempt)
                if wait > MAX_WAIT_SECONDS or self._clock() + wait >= permit.until:
                    break
                self._sleep(wait)
                continue
            if answer.cost is not None:
                self._ledger.settle(call, answer.cost)
            return {
                "text": answer.text,
                "calls": [asdict(call) for call in answer.calls],
                "costUsd": format_usd(highest if answer.cost is None else answer.cost),
            }
        raise Refused(502, "provider_error")

    def _permit(self, token: str) -> Permit:
        permit = read(token, self._secret)
        if permit is None:
            raise Refused(401, "no_permit")
        return permit


def _checked(request: Any) -> tuple[list[Message], list[Tool]]:
    if isinstance(request, dict) and request.keys() == {"messages", "tools"}:
        messages, tools = request["messages"], request["tools"]
        if _is_list_of_objects(messages) and _is_list_of_objects(tools):
            return messages, tools
    raise Refused(400, "invalid_request", "expected messages and tools")


def _is_list_of_objects(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(entry, dict) for entry in value)


class _Handler(BaseHTTPRequestHandler):
    server: "ProxyServer"
    timeout = 30

    def do_GET(self) -> None:
        self._answer({"/v1/status": lambda: self.server.proxy.status(), "/v1/spent": self._spent})

    def do_POST(self) -> None:
        self._answer({"/v1/complete": self._complete})

    def _spent(self) -> dict[str, Any]:
        return self.server.proxy.spent(self._token())

    def _complete(self) -> dict[str, Any]:
        size = int(self.headers.get("content-length") or 0)
        if not 0 < size <= MAX_REQUEST_BYTES:
            raise Refused(413, "invalid_request", "the request is empty or too large")
        try:
            request = json.loads(self.rfile.read(size))
        except ValueError as error:
            raise Refused(400, "invalid_request", "expected JSON") from error
        return self.server.proxy.complete(self._token(), request)

    def _token(self) -> str:
        return (self.headers.get("authorization") or "").removeprefix("Bearer ")

    def _answer(self, routes: dict[str, Callable[[], dict[str, Any]]]) -> None:
        status, body = 200, {}
        try:
            handler = routes.get(self.path)
            if handler is None:
                raise Refused(404, "not_found")
            body = handler()
        except Refused as error:
            status, body = error.status, {"error": {"code": error.code, "message": str(error)}}
        except Exception:
            self.server.log.exception("request failed")
            status, body = 500, {"error": {"code": "provider_error", "message": ""}}
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, *_: object) -> None:
        """Requests are not logged one by one."""


class ProxyServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, port: int, proxy: Proxy, log: logging.Logger) -> None:
        self.proxy = proxy
        self.log = log
        # Only for processes on this machine.
        super().__init__(("127.0.0.1", port), _Handler)

    def handle_error(self, request: object, client_address: object) -> None:
        """Called when a connection breaks, for example because the wallet process stopped the worker."""
        self.log.info("a request ended early: %s", sys.exc_info()[1])


def _provider() -> Provider:
    name = env("PAYONPASS_LLM_PROVIDER", "groq")
    if name == "groq":
        return Groq(take_secret("GROQ_API_KEY"), env("PAYONPASS_LLM_MODEL", DEFAULT_MODEL))
    if name == "scripted":
        return Scripted()
    raise SettingsError("PAYONPASS_LLM_PROVIDER must be groq or scripted")


def main() -> int:
    log = create_logger("llm-proxy")
    try:
        provider = _provider()
        folder = Path(env("PAYONPASS_STATE_DIR", str(ROOT / ".payonpass/state")))
        proxy = Proxy(
            provider,
            Ledger(folder / "llm-ledger.sqlite"),
            take_secret("PAYONPASS_LLM_SECRET").encode(),
            log,
            job_limit=parse_usd(env("PAYONPASS_LLM_JOB_LIMIT_USD", "0.50")),
            day_limit=parse_usd(env("PAYONPASS_LLM_DAY_LIMIT_USD", "5")),
        )
        port = int(env("PAYONPASS_LLM_PORT", "4312"))
    except (SettingsError, ValueError) as error:
        log.error("%s", error)
        return 1
    server = ProxyServer(port, proxy, log)
    for name in (signal.SIGINT, signal.SIGTERM):
        signal.signal(name, lambda *_: threading.Thread(target=server.shutdown).start())
    log.info("%s is available on port %d", provider.name, port)
    server.serve_forever()
    server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
