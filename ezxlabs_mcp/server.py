"""Assembly of the MCP server: metadata, instructions and tool groups."""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from contextlib import asynccontextmanager

from mcp.server.mcpserver import MCPServer

from . import __version__, prompts, resources
from .runtime import Runtime
from .settings import Settings
from .tools import core, knowledge, proxy

logger = logging.getLogger(__name__)

__all__ = ["INSTRUCTIONS", "build_server"]

#: Sent to the client when it connects. Kept short: it is read on every session.
INSTRUCTIONS = """\
EzCapSolver solves CAPTCHAs through the EzCaptcha API.
- Look up the task type and its parameters first (list_task_types, get_task_schema), \
then call solve_task.
- Never ask the user to paste an API key, a proxy password or a proxy connection string \
into the chat. Keys are configured as environment variables, and secrets can be written \
to a file instead.
- Use a result the way its binding_requirements say (same IP, User-Agent or TLS \
fingerprint), use tokens in the same page session, and check that the website accepted \
them: page_acceptance is always "unknown".
- Only successful tasks are charged; failed and timed-out tasks are refunded. If waiting \
fails, recover the result with get_task_result instead of creating a new task.
"""


def build_server(settings: Settings, runtime: Runtime | None = None) -> MCPServer[None]:
    """Create the MCP server with the tool groups enabled in ``settings``.

    Args:
        settings: Validated settings.
        runtime: Shared state; tests pass their own to control the clients.

    Returns:
        A server ready to run on any transport.
    """
    state = runtime or Runtime(settings)

    @asynccontextmanager
    async def lifespan(_server: MCPServer[None]) -> AsyncGenerator[None, None]:
        """Close the API clients when the session ends."""
        try:
            yield None
        finally:
            await state.aclose()

    server: MCPServer[None] = MCPServer(
        name="ezxlabs",
        title="EZXLabs",
        description="Solve CAPTCHAs with EzCaptcha and manage EzProxy proxies from AI agents.",
        instructions=INSTRUCTIONS,
        website_url="https://ezxlabs.com",
        version=__version__,
        # Logging is configured by the entry point, always on stderr.
        log_level=None,
        lifespan=lifespan,
    )
    logger.debug("building server with tool groups %s", sorted(settings.tool_groups))
    if "knowledge" in settings.tool_groups:
        knowledge.register(server, state)
        resources.register(server)
        prompts.register(server)
    if "core" in settings.tool_groups:
        core.register(server, state)
    if "proxy" in settings.tool_groups:
        proxy.register(server, state)
    return server
