"""The loop of the agent: ask the model, do what it says, show it the result (PRD 10.1)."""

import time
from collections.abc import Callable
from typing import Any

from .conversation import Conversation
from .model import InvalidToolCall, Message, Tool
from .proxy_client import Reply, Stopped
from .tools import TOOLS, Workspace, clip
from .trace import Trace

MAX_STEPS = 60
ONE_TOOL = "Answer with exactly one tool call. Call finish when the tests pass, or give_up."

type Ask = Callable[[list[Message], list[Tool]], Reply]


def work(workspace: Workspace, ask: Ask, trace: Trace, talk: Conversation, until: float) -> str:
    """Returns the stop reason. Every request to the model counts as a step, also one that went wrong."""
    while len(trace) < MAX_STEPS:
        started = time.time()
        if started >= until:
            return "time_reached"
        try:
            reply = ask(talk.messages(workspace.patch()), TOOLS)
        except Stopped as stopped:
            return stopped.reason
        except InvalidToolCall as error:
            trace.add(None, {}, f"The model wrote a tool call that cannot be read: {error}", started, "0")
            text = f"Your last tool call could not be read: {error}\n{ONE_TOOL}"
            talk.add([{"role": "user", "content": text}], ["- a tool call that could not be read"])
            continue
        if not reply.calls:
            trace.add(None, {}, reply.text or "The model gave an empty answer.", started, reply.cost)
            answer = {"role": "assistant", "content": clip(reply.text)}
            talk.add([answer, {"role": "user", "content": ONE_TOOL}], ["- an answer without a tool"])
            continue
        messages: list[Message] = [_as_message(reply)]
        notes = []
        cost = reply.cost
        for call in reply.calls:
            result = workspace.use(call.name, call.arguments)
            trace.add(call.name, result.input, result.output, started, cost)
            if result.stop:
                return result.stop
            content = clip(result.output)
            messages.append({"role": "tool", "tool_call_id": call.id, "name": call.name, "content": content})
            notes.append(_note(call.name, result.input, result.output, result.ok))
            # The cost belongs to the answer, so it is only counted once.
            started, cost = time.time(), "0"
        talk.add(messages, notes)
    return "steps_reached"


def _as_message(reply: Reply) -> dict[str, Any]:
    calls = [
        {"id": call.id, "type": "function", "function": {"name": call.name, "arguments": call.arguments}}
        for call in reply.calls
    ]
    text = {"content": clip(reply.text)} if reply.text else {}
    return {"role": "assistant", **text, "tool_calls": calls}


def _note(tool: str, given: dict[str, str], output: str, ok: bool) -> str:
    subject = given.get("path") or given.get("command") or given.get("text") or ""
    first_line = output.partition("\n")[0]
    return f"- {tool} {subject[:100]}: {'ok' if ok else 'failed'}. {first_line[:150]}"
