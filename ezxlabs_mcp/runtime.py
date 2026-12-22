"""Shared state for the tools of one server process.

The API clients are created lazily: the server must start without any key so
that the documentation tools work before the user has signed up, and a client
closed at the end of one session is recreated for the next.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass, field

import ezcapsolver
from ezcapsolver import AsyncEzCapSolverClient
from ezcapsolver.config import PollingConfig

from . import __version__
from .docs import DocsReader
from .ezproxy import EzProxyClient
from .guard import Guard
from .settings import Settings

logger = logging.getLogger(__name__)

__all__ = ["MCP_APP_ID", "USER_AGENT", "MissingKeyError", "Runtime"]

#: Developer ``appId`` that marks traffic coming from this MCP server. A user's own
#: appId in ``EZCAPSOLVER_APP_ID`` replaces it, since a task carries only one.
#: TODO: fill in once EZXLabs issues the dedicated appId; ``None`` sends nothing.
MCP_APP_ID: int | None = None

#: User-Agent for every API request, so the service can count MCP traffic.
USER_AGENT = f"ezxlabs-mcp/{__version__} ezcapsolver-py/{ezcapsolver.__version__}"


class MissingKeyError(RuntimeError):
    """A tool needs a key that is not configured.

    Attributes:
        variable: Name of the environment variable that must be set.
    """

    def __init__(self, variable: str) -> None:
        """Record which environment variable is missing."""
        super().__init__(f"{variable} is not set")
        self.variable = variable


@dataclass(slots=True)
class Runtime:
    """Settings, guardrails and lazily created API clients shared by all tools.

    Attributes:
        settings: Validated server settings.
        polling: Interval and attempts used while waiting for a polled task.
        guard: Spending guardrails built from ``settings``.
    """

    settings: Settings
    polling: PollingConfig = field(default_factory=PollingConfig)
    guard: Guard = field(init=False)
    _captcha: AsyncEzCapSolverClient | None = field(default=None, init=False, repr=False)
    _docs: DocsReader | None = field(default=None, init=False, repr=False)
    _ezproxy: EzProxyClient | None = field(default=None, init=False, repr=False)

    def __post_init__(self) -> None:
        """Build the guardrails from the settings."""
        self.guard = Guard(
            max_tasks=self.settings.max_tasks,
            max_tasks_per_minute=self.settings.max_tasks_per_minute,
            max_concurrency=self.settings.max_concurrency,
        )

    def captcha_client(self) -> AsyncEzCapSolverClient:
        """Return the EzCaptcha client, creating it on first use.

        Raises:
            MissingKeyError: ``EZCAPSOLVER_API_KEY`` is not configured.
        """
        if self.settings.api_key is None:
            raise MissingKeyError("EZCAPSOLVER_API_KEY")
        if self._captcha is None:
            app_id = self.settings.app_id if self.settings.app_id is not None else MCP_APP_ID
            self._captcha = AsyncEzCapSolverClient(
                self.settings.api_key,
                async_base_url=self.settings.async_base_url,
                sync_base_url=self.settings.sync_base_url,
                app_id=app_id,
                user_agent=USER_AGENT,
            )
            logger.debug("created EzCaptcha client with appId %s", app_id)
        return self._captcha

    def ezproxy_client(self) -> EzProxyClient:
        """Return the EzProxy client, creating it on first use.

        Raises:
            MissingKeyError: ``EZPROXY_API_KEY`` is not configured.
        """
        if self.settings.ezproxy_api_key is None:
            raise MissingKeyError("EZPROXY_API_KEY")
        if self._ezproxy is None:
            self._ezproxy = EzProxyClient(
                self.settings.ezproxy_api_key,
                base_url=self.settings.ezproxy_base_url,
                user_agent=USER_AGENT,
            )
        return self._ezproxy

    def docs(self) -> DocsReader:
        """Return the documentation reader, creating it on first use."""
        if self._docs is None:
            self._docs = DocsReader(USER_AGENT)
        return self._docs

    async def aclose(self) -> None:
        """Close every client that was created; later calls create fresh ones."""
        if self._captcha is not None:
            await self._captcha.aclose()
            self._captcha = None
        if self._docs is not None:
            await self._docs.aclose()
        if self._ezproxy is not None:
            await self._ezproxy.aclose()
            self._ezproxy = None
