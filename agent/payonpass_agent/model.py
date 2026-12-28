"""The one interface between the agent and language models (PRD 10.1)."""

from dataclasses import dataclass
from typing import Any, Protocol

# Messages and tools in the form of the chat completions API, which most providers understand.
type Message = dict[str, Any]
type Tool = dict[str, Any]


@dataclass(frozen=True, slots=True)
class ToolCall:
    id: str
    name: str
    arguments: str
    """As the model wrote it. It should be a JSON object, but nothing guarantees that."""


@dataclass(frozen=True, slots=True)
class Answer:
    text: str
    calls: tuple[ToolCall, ...]
    cost: int | None
    """In billionths of a US dollar. ``None`` if the provider did not say what it used."""


class InvalidToolCall(Exception):
    """The model wrote a tool call that cannot be read. It has to try again."""


class ProviderError(Exception):
    """``charged`` is true when the request may have cost something.

    ``retry_after`` is the number of seconds to wait, or ``None`` if trying again is pointless.
    """

    def __init__(self, message: str, *, charged: bool, retry_after: float | None = None) -> None:
        super().__init__(message)
        self.charged = charged
        self.retry_after = retry_after


class Provider(Protocol):
    @property
    def name(self) -> str:
        """The model, as shown on the job page."""

    @property
    def scripted(self) -> bool:
        """True if the answers are prepared and no model is involved."""

    def highest_cost(self, messages: list[Message], tools: list[Tool]) -> int: ...

    def complete(self, run: str, messages: list[Message], tools: list[Tool]) -> Answer:
        """One request, one answer. Raises ``InvalidToolCall`` or ``ProviderError``."""
