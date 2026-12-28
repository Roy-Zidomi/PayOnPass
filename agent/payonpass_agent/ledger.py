"""What LLM calls cost and what may still be spent (docs/decisions/0007).

Amounts are integers in billionths of a US dollar. The price of one token is a whole number of them, so
nothing is ever rounded.
"""

import sqlite3
import threading
from decimal import Decimal, InvalidOperation
from pathlib import Path

USD = 10**9
DAY = 86_400


def parse_usd(text: str) -> int:
    try:
        exact = Decimal(text) * USD
        amount = int(exact)
    except (InvalidOperation, ValueError, OverflowError):
        amount = -1
    if amount < 0 or exact != amount:
        raise ValueError(f"{text!r} is not an amount in US dollars")
    return amount


def format_usd(amount: int) -> str:
    whole, part = divmod(amount, USD)
    return f"{whole}.{part:09d}".rstrip("0").rstrip(".")


class Ledger:
    """Books the highest possible cost before a request is sent, and the real cost after the answer.

    A request that was never answered keeps its first amount. So whatever happens, a crash included, the sum
    is never lower than the bill.
    """

    def __init__(self, path: Path) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()
        self._db = sqlite3.connect(path, check_same_thread=False, isolation_level=None, timeout=10)
        self._db.execute(
            "create table if not exists calls"
            " (id integer primary key, job text not null, at integer not null, cost integer not null) strict"
        )

    def close(self) -> None:
        self._db.close()

    def reserve(self, job: str, cost: int, *, job_limit: int, day_limit: int, now: int) -> int | None:
        """Returns a number for ``settle``, or ``None`` if the cost would pass one of the limits."""
        with self._lock, self._db:
            self._db.execute("begin immediate")
            if self._of_job(job) + cost > job_limit or self._of_day(now) + cost > day_limit:
                return None
            row = self._db.execute("insert into calls (job, at, cost) values (?, ?, ?)", (job, now, cost))
            return row.lastrowid

    def settle(self, call: int, cost: int) -> None:
        with self._lock:
            self._db.execute("update calls set cost = ? where id = ?", (cost, call))

    def spent_on(self, job: str) -> int:
        with self._lock:
            return self._of_job(job)

    def spent_since_yesterday(self, now: int) -> int:
        with self._lock:
            return self._of_day(now)

    def _of_job(self, job: str) -> int:
        return self._sum("select coalesce(sum(cost), 0) from calls where job = ?", job)

    def _of_day(self, now: int) -> int:
        return self._sum("select coalesce(sum(cost), 0) from calls where at > ?", now - DAY)

    def _sum(self, query: str, value: str | int) -> int:
        return int(self._db.execute(query, (value,)).fetchone()[0])
