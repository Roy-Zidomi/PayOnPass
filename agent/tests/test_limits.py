"""The proxy: who may use it, what it may cost, and how it deals with Groq."""

import json
import logging
import threading
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, ClassVar

import httpx
import pytest

from payonpass_agent.groq import MAX_ANSWER_TOKENS, Groq
from payonpass_agent.ledger import DAY, Ledger, format_usd, parse_usd
from payonpass_agent.model import Answer, InvalidToolCall, ProviderError, ToolCall
from payonpass_agent.permit import Permit, read, sign
from payonpass_agent.proxy import Proxy, ProxyServer, Refused
from payonpass_agent.proxy_client import ProxyClient, Stopped
from payonpass_client.settings import SettingsError

SECRET = b"a secret for tests"
LOG = logging.getLogger("proxy-test")
REQUEST = {"messages": [{"role": "user", "content": "hello"}], "tools": []}
CENT = parse_usd("0.01")


def test_amounts_are_exact() -> None:
    assert parse_usd("0.50") == 500_000_000
    shown = [format_usd(value) for value in (0, 330, 500_000_000, 5 * 10**9)]
    assert shown == ["0", "0.00000033", "0.5", "5"]
    for wrong in ("", "-1", "abc", "NaN", "Infinity", "0.0000000001"):
        with pytest.raises(ValueError, match="US dollars"):
            parse_usd(wrong)


# ------------------------------------------------------------------- Ledger


@pytest.fixture
def ledger(tmp_path: Path) -> Iterator[Ledger]:
    book = Ledger(tmp_path / "ledger.sqlite")
    yield book
    book.close()


def test_AGN3_no_reservation_passes_the_limit_of_a_job_or_a_day(ledger: Ledger) -> None:
    limits = {"job_limit": 100, "day_limit": 250}
    assert ledger.reserve("a", 60, now=1000, **limits)
    assert ledger.reserve("a", 41, now=1000, **limits) is None
    assert ledger.reserve("a", 40, now=1000, **limits)
    assert ledger.reserve("b", 100, now=2000, **limits)
    assert ledger.reserve("c", 51, now=2000, **limits) is None  # the day is full
    assert ledger.reserve("c", 51, now=2000 + DAY, **limits)
    assert ledger.reserve("a", 1, now=2000 + DAY, **limits) is None  # a job never gets a new limit


def test_AGN3_requests_at_the_same_time_cannot_share_the_last_cent(ledger: Ledger) -> None:
    def reserve(_: int) -> int | None:
        return ledger.reserve("a", 10, job_limit=100, day_limit=10_000, now=1)

    with ThreadPoolExecutor(16) as pool:
        granted = [call for call in pool.map(reserve, range(64)) if call]
    assert len(granted) == 10
    assert ledger.spent_on("a") == 100


def test_costs_survive_a_crash(tmp_path: Path) -> None:
    first = Ledger(tmp_path / "ledger.sqlite")
    answered = first.reserve("a", 50, job_limit=100, day_limit=100, now=1)
    assert answered
    first.settle(answered, 20)
    first.reserve("a", 50, job_limit=100, day_limit=100, now=1)  # and then the process dies
    first.close()
    second = Ledger(tmp_path / "ledger.sqlite")
    assert second.spent_on("a") == 70
    second.close()


# -------------------------------------------------------------------- Proxy


class Model:
    """Gives prepared answers. An exception in the list is raised."""

    name = "test-model"
    scripted = False

    def __init__(self, *answers: Any, highest: int = CENT) -> None:
        self.answers = list(answers)
        self.highest = highest
        self.calls = 0

    def highest_cost(self, _messages: Any, _tools: Any) -> int:
        return self.highest

    def complete(self, _run: str, _messages: Any, _tools: Any) -> Answer:
        self.calls += 1
        answer = self.answers.pop(0) if self.answers else Answer("done", (), 1000)
        if isinstance(answer, Exception):
            raise answer
        result: Answer = answer
        return result


class Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.waits: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.waits.append(seconds)
        self.now += seconds


def make_proxy(model: Model, ledger: Ledger, clock: Clock, *, day: int = 100 * CENT) -> Proxy:
    return Proxy(
        model, ledger, SECRET, LOG, job_limit=50 * CENT, day_limit=day, clock=clock, sleep=clock.sleep
    )


def permit(limit: int = 50 * CENT, until: int = 5000, secret: bytes = SECRET) -> str:
    return sign(Permit("31337:0xabc:1", "run-1", limit, until), secret)


def test_AGN3_stops_before_a_request_that_could_cost_too_much(ledger: Ledger) -> None:
    model = Model()
    proxy = make_proxy(model, ledger, Clock())
    # The permit allows two and a half cents, one request can cost one, and really costs a thousandth of that.
    token = permit(limit=CENT + 5000)
    for _ in range(6):
        proxy.complete(token, REQUEST)
    with pytest.raises(Refused) as refused:
        proxy.complete(token, REQUEST)
    assert refused.value.code == "budget_reached"
    assert model.calls == 6
    assert proxy.spent(token) == {"spentUsd": "0.000006"}


def test_AGN3_the_proxy_has_its_own_limits_per_job_and_day(ledger: Ledger) -> None:
    clock = Clock()
    model = Model(highest=40 * CENT)
    proxy = make_proxy(model, ledger, clock, day=60 * CENT)
    model.answers = [Answer("", (), 40 * CENT)]
    generous = permit(limit=1000 * CENT)
    proxy.complete(generous, REQUEST)
    with pytest.raises(Refused) as refused:
        proxy.complete(generous, REQUEST)
    assert refused.value.code == "budget_reached"  # 80 cents for one job
    other_job = sign(Permit("31337:0xabc:2", "run-2", 1000 * CENT, 5000), SECRET)
    with pytest.raises(Refused):
        proxy.complete(other_job, REQUEST)  # 80 cents on one day
    assert proxy.status()["leftTodayUsd"] == "0.2"
    assert model.calls == 1


def test_only_a_permit_of_the_wallet_opens_the_proxy(ledger: Ledger) -> None:
    model = Model()
    proxy = make_proxy(model, ledger, Clock())
    good = permit()
    body, _, mac = good.partition(".")
    richer = sign(Permit("31337:0xabc:1", "run-1", 10**12, 5000), b"guess").partition(".")[0]
    for token in ("", "abc", body, f"{richer}.{mac}", permit(secret=b"guess")):
        with pytest.raises(Refused) as refused:
            proxy.complete(token, REQUEST)
        assert refused.value.code == "no_permit"
    with pytest.raises(Refused) as refused:
        proxy.complete(permit(until=1000), REQUEST)
    assert refused.value.code == "time_reached"
    assert model.calls == 0
    assert read(good, SECRET) == Permit("31337:0xabc:1", "run-1", 50 * CENT, 5000)


def test_a_request_cannot_choose_the_model_or_the_length(ledger: Ledger) -> None:
    proxy = make_proxy(Model(), ledger, Clock())
    for request in ({**REQUEST, "model": "expensive"}, {"messages": "x", "tools": []}, [], None):
        with pytest.raises(Refused) as refused:
            proxy.complete(permit(), request)
        assert refused.value.code == "invalid_request"


def test_waits_as_long_as_the_provider_asks(ledger: Ledger) -> None:
    clock = Clock()
    busy = ProviderError("busy", charged=False, retry_after=30)
    proxy = make_proxy(Model(busy, busy), ledger, clock)
    assert proxy.complete(permit(), REQUEST)["text"] == "done"
    assert clock.waits == [30, 30]
    assert proxy.spent(permit())["spentUsd"] == "0.000001"  # requests that were refused cost nothing


@pytest.mark.parametrize("wait", [None, 3600])
def test_gives_up_when_waiting_makes_no_sense(ledger: Ledger, wait: float | None) -> None:
    clock = Clock()
    model = Model(ProviderError("no", charged=False, retry_after=wait))
    with pytest.raises(Refused) as refused:
        make_proxy(model, ledger, clock).complete(permit(), REQUEST)
    assert refused.value.code == "provider_error"
    assert model.calls == 1
    assert clock.waits == []


def test_counts_what_may_have_been_charged(ledger: Ledger) -> None:
    """Every try without an answer keeps its reservation, so a broken connection cannot hide costs."""
    lost = ProviderError("no answer", charged=True, retry_after=1)
    proxy = make_proxy(Model(lost, lost), ledger, Clock())
    proxy.complete(permit(), REQUEST)
    assert proxy.spent(permit())["spentUsd"] == "0.020001"
    unknown = make_proxy(Model(Answer("", (), None)), ledger, Clock())
    assert unknown.complete(permit(), REQUEST)["costUsd"] == "0.01"
    assert proxy.spent(permit())["spentUsd"] == "0.030001"


# --------------------------------------------------------------------- HTTP


@pytest.fixture
def serve() -> Iterator[Any]:
    servers: list[ProxyServer] = []

    def start(proxy: Proxy) -> str:
        server = ProxyServer(0, proxy, LOG)
        threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
        servers.append(server)
        return f"http://127.0.0.1:{server.server_port}"

    yield start
    for server in servers:
        server.shutdown()
        server.server_close()


def test_the_client_and_the_server_understand_each_other(ledger: Ledger, serve: Any) -> None:
    call = ToolCall("call_1", "read_file", '{"path":"a.ts"}')
    model = Model(Answer("", (call,), 5000), InvalidToolCall("<broken>"), RuntimeError("secret detail"))
    url = serve(make_proxy(model, ledger, Clock()))
    client = ProxyClient(url, permit())
    reply = client.complete([], [], 5)
    assert (reply.calls, reply.cost) == ((call,), "0.000005")
    with pytest.raises(InvalidToolCall, match="<broken>"):
        client.complete([], [], 5)
    with pytest.raises(Stopped, match="provider_error"):
        client.complete([], [], 5)
    assert client.status().model == "test-model"
    assert client.status().job_limit == 50 * CENT
    with pytest.raises(Stopped, match="provider_error"):
        ProxyClient(url, "wrong").complete([], [], 5)
    with pytest.raises(Stopped, match="time_reached"):
        ProxyClient(url, permit(until=1)).complete([], [], 5)
    assert httpx.post(f"{url}/v1/complete", content=b"{").status_code == 400
    assert httpx.get(f"{url}/v1/other").json()["error"]["code"] == "not_found"


def test_a_proxy_that_is_gone_ends_the_run() -> None:
    with pytest.raises(Stopped, match="provider_error"):
        ProxyClient("http://127.0.0.1:9", "x").complete([], [], 5)


# --------------------------------------------------------------------- Groq


class FakeGroq(BaseHTTPRequestHandler):
    answers: ClassVar[list[tuple[int, dict[str, str], Any]]] = []
    requests: ClassVar[list[dict[str, Any]]] = []

    def do_POST(self) -> None:
        body = json.loads(self.rfile.read(int(self.headers["content-length"])))
        authorization = self.headers["authorization"]
        self.requests.append({"path": self.path, "authorization": authorization, "body": body})
        status, headers, answer = self.answers.pop(0)
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(json.dumps(answer).encode())

    def log_message(self, *_: object) -> None:
        pass


@pytest.fixture(scope="module")
def running_groq() -> Iterator[Groq]:
    server = HTTPServer(("127.0.0.1", 0), FakeGroq)
    threading.Thread(target=server.serve_forever, args=(0.02,), daemon=True).start()
    client = Groq("gsk_test", url=f"http://127.0.0.1:{server.server_port}/openai/v1")
    yield client
    client.close()
    server.shutdown()
    server.server_close()


@pytest.fixture
def groq(running_groq: Groq) -> Groq:
    FakeGroq.answers.clear()
    FakeGroq.requests.clear()
    return running_groq


def test_groq_request_and_answer(groq: Groq) -> None:
    function = {"name": "read_file", "arguments": '{"path":"a.ts"}'}
    message = {
        "role": "assistant",
        "tool_calls": [{"id": "call_1", "type": "function", "function": function}],
    }
    usage = {
        "prompt_tokens": 1000,
        "completion_tokens": 100,
        "prompt_tokens_details": {"cached_tokens": 400},
    }
    FakeGroq.answers.append((200, {}, {"choices": [{"message": message}], "usage": usage}))
    tools = [{"type": "function", "function": {"name": "read_file"}}]
    answer = groq.complete("run", [{"role": "user", "content": "hi"}], tools)
    assert answer.calls == (ToolCall("call_1", "read_file", '{"path":"a.ts"}'),)
    assert answer.cost == 600 * 330 + 400 * 170 + 100 * 710
    assert FakeGroq.requests == [
        {
            "path": "/openai/v1/chat/completions",
            "authorization": "Bearer gsk_test",
            "body": {
                "model": "openai/gpt-oss-120b",
                "messages": [{"role": "user", "content": "hi"}],
                "tools": tools,
                "max_completion_tokens": MAX_ANSWER_TOKENS,
                "reasoning_effort": "medium",
                "include_reasoning": False,
            },
        }
    ]


def test_groq_cost_is_unknown_without_usage(groq: Groq) -> None:
    for usage in (None, {}, {"prompt_tokens": 5}):
        FakeGroq.answers.append((200, {}, {"choices": [{"message": {"content": "hi"}}], "usage": usage}))
        assert groq.complete("run", [], []) == Answer("hi", (), None)


@pytest.mark.parametrize(
    ("status", "headers", "body", "charged", "retry_after"),
    [
        (429, {"retry-after": "7"}, {"error": {"message": "slow down"}}, False, 7),
        (429, {}, {}, False, 10),
        (503, {}, {}, True, 5),
        (500, {}, "not json", True, 5),
        (401, {}, {"error": {"message": "Invalid API Key"}}, False, None),
        (413, {}, {"error": {"message": "too large"}}, False, None),
        (200, {}, {"choices": []}, True, 5),
    ],
)
def test_groq_problems(
    groq: Groq,
    status: int,
    headers: dict[str, str],
    body: Any,
    charged: bool,
    retry_after: float | None,
) -> None:
    FakeGroq.answers.append((status, headers, body))
    with pytest.raises(ProviderError) as problem:
        groq.complete("run", [], [])
    assert (problem.value.charged, problem.value.retry_after) == (charged, retry_after)
    assert "gsk_test" not in str(problem.value)


def test_groq_reports_a_tool_call_it_could_not_read(groq: Groq) -> None:
    error = {"message": "Failed to call a function", "failed_generation": "<function=edit"}
    FakeGroq.answers.append((400, {}, {"error": error}))
    with pytest.raises(InvalidToolCall, match="<function=edit"):
        groq.complete("run", [], [])


def test_groq_needs_a_known_price() -> None:
    with pytest.raises(SettingsError, match="no price is known"):
        Groq("gsk_test", "some/other-model")


def test_the_highest_cost_is_never_too_low(groq: Groq) -> None:
    """One token per byte is more than any tokenizer produces, also for text that is not English."""
    messages = [{"role": "user", "content": "日本語のテキスト" * 100}]
    assert groq.highest_cost(messages, []) > 2400 * 330 + MAX_ANSWER_TOKENS * 710
