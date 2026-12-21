"""Spending guardrails: limits on task submissions and a circuit breaker.

The limits count submissions, successful or not: their job is to stop an agent
stuck in a retry loop, and a loop of rejected submissions is still a loop.
"""

from __future__ import annotations

import logging
import time
from collections import deque
from collections.abc import Callable, Generator
from contextlib import contextmanager

from .errors import ErrorCode, tool_error

logger = logging.getLogger(__name__)

__all__ = ["Guard"]

_WINDOW_SECONDS = 60.0


class Guard:
    """Per-process limits and the authentication circuit breaker.

    Args:
        max_tasks: Maximum submissions per process; ``0`` means unlimited.
        max_tasks_per_minute: Maximum submissions per minute; ``0`` means unlimited.
        max_concurrency: Maximum tasks in flight at once.
        clock: Monotonic clock, replaceable in tests.
    """

    def __init__(
        self,
        *,
        max_tasks: int,
        max_tasks_per_minute: int,
        max_concurrency: int,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        """Start with no submissions recorded and the breaker closed."""
        self._max_tasks = max_tasks
        self._max_per_minute = max_tasks_per_minute
        self._max_concurrency = max_concurrency
        self._clock = clock
        self._submitted = 0
        self._recent: deque[float] = deque()
        self._in_flight = 0
        self._tripped_by: str | None = None

    @property
    def submitted(self) -> int:
        """Return how many tasks were submitted in this process."""
        return self._submitted

    @contextmanager
    def submission(self) -> Generator[None, None, None]:
        """Admit one task submission for the duration of the block.

        Raises:
            ToolError: The breaker is open or a limit is reached; nothing is recorded.
        """
        self.check_breaker()
        self._check_limits()
        self._submitted += 1
        self._recent.append(self._clock())
        self._in_flight += 1
        try:
            yield
        finally:
            self._in_flight -= 1

    def check_breaker(self) -> None:
        """Refuse paid calls while an authentication error is unresolved.

        Raises:
            ToolError: The breaker is open.
        """
        if self._tripped_by is None:
            return
        category: ErrorCode = (
            "INSUFFICIENT_BALANCE" if self._tripped_by == "ERROR_ZERO_BALANCE" else "AUTH_FAILED"
        )
        raise tool_error(
            category,
            f"Paid tools are paused after {self._tripped_by}: repeating it would get the key "
            "temporarily blocked. Fix the key or top up the balance, then call get_balance, "
            "which resumes the paid tools when it succeeds.",
            provider_code=self._tripped_by,
        )

    def trip(self, error_code: str) -> None:
        """Open the breaker after an authentication or balance error."""
        logger.warning("pausing paid tools after %s", error_code)
        self._tripped_by = error_code

    def reset(self) -> None:
        """Close the breaker after a successful balance check."""
        if self._tripped_by is not None:
            logger.info("resuming paid tools")
        self._tripped_by = None

    def _check_limits(self) -> None:
        """Raise when a submission would exceed one of the limits."""
        if self._max_tasks and self._submitted >= self._max_tasks:
            raise tool_error(
                "LIMIT_REACHED",
                f"This session reached its limit of {self._max_tasks} task submissions "
                "(EZXLABS_MCP_MAX_TASKS). Ask the user before raising it.",
            )
        now = self._clock()
        while self._recent and now - self._recent[0] >= _WINDOW_SECONDS:
            self._recent.popleft()
        if self._max_per_minute and len(self._recent) >= self._max_per_minute:
            wait = max(1, int(_WINDOW_SECONDS - (now - self._recent[0])) + 1)
            raise tool_error(
                "LIMIT_REACHED",
                f"More than {self._max_per_minute} task submissions in one minute "
                f"(EZXLABS_MCP_MAX_TASKS_PER_MINUTE). Wait {wait} seconds; if you are "
                "retrying the same failure, fix its cause first.",
                retryable=True,
            )
        if self._in_flight >= self._max_concurrency:
            raise tool_error(
                "LIMIT_REACHED",
                f"{self._in_flight} tasks are already in flight "
                f"(EZXLABS_MCP_MAX_CONCURRENCY). Wait for one to finish.",
                retryable=True,
            )
