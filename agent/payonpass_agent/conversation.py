"""Keeps requests to the model small.

Every request repeats the whole conversation, and the smallest Groq plan allows about 8,000 tokens a minute.
So when it grows too long, the oldest steps are replaced by one line each, together with the changes so far.
"""

import json
from dataclasses import dataclass, field

from .model import Message
from .tools import clip

MAX_BYTES = 18_000
MAX_NOTES = 40
MAX_DIFF = 4_000


@dataclass(slots=True)
class _Turn:
    messages: list[Message]
    notes: list[str]


@dataclass(slots=True)
class Conversation:
    rules: str
    task: str
    _turns: list[_Turn] = field(default_factory=list)
    _first: int = 0
    _summary: str = ""

    def add(self, messages: list[Message], notes: list[str]) -> None:
        """One answer of the model and what came back. Only the notes stay when it is dropped."""
        self._turns.append(_Turn(messages, notes))

    def messages(self, patch: bytes) -> list[Message]:
        if self._size() > MAX_BYTES:
            # Make room for several turns at once and write the summary only then. The start of the request
            # stays the same for a while, and Groq charges less for a start it has seen before.
            while self._first < len(self._turns) - 1 and self._size() > MAX_BYTES // 2:
                self._first += 1
            self._summary = self._summarize(patch)
        start = [{"role": "system", "content": self.rules}, {"role": "user", "content": self.task}]
        if self._first:
            start.append({"role": "user", "content": self._summary})
        return start + [message for turn in self._turns[self._first :] for message in turn.messages]

    def _size(self) -> int:
        turns = [turn.messages for turn in self._turns[self._first :]]
        return len(json.dumps([self.rules, self.task, turns], ensure_ascii=False).encode())

    def _summarize(self, patch: bytes) -> str:
        notes = [note for turn in self._turns[: self._first] for note in turn.notes]
        return "\n".join(
            [
                "Your earlier steps, without their output:",
                *notes[-MAX_NOTES:],
                "",
                "Your changes so far:",
                clip(patch.decode("utf-8", "replace"), MAX_DIFF) or "none",
            ]
        )
