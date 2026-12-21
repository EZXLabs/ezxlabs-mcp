"""Proxies for CAPTCHA tasks, generated on the spot from an EzProxy credential.

A solving tool can name an EzProxy credential instead of passing a proxy. The
server checks that the credential can carry traffic, generates one connection
string and puts it in the task. The string holds the proxy password: it goes
into the task and, when asked, into result_file, while tool results only ever
show it masked.
"""

from __future__ import annotations

import json
import logging
import time
from collections.abc import Generator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from mcp.server.mcpserver.exceptions import ToolError

from .catalog import TaskSpec
from .errors import ErrorCode, tool_error
from .ezproxy import EzProxyClient, password_of, string_options
from .redact import mask_proxy, redact_text
from .runtime import MissingKeyError, Runtime
from .validation import Issue

logger = logging.getLogger(__name__)

__all__ = [
    "DEFAULT_SESSION_MINUTES",
    "EzProxyArgs",
    "Rotation",
    "TaskProxies",
    "TaskProxy",
    "proxy_context",
]

#: Length of a sticky session when no ttl is given, in minutes (the platform default).
DEFAULT_SESSION_MINUTES = 10
#: Protocols the CAPTCHA service accepts, in order of preference; socks5h is not one yet.
_PROTOCOLS = ("http", "socks5")
#: How long a subscription list is reused; listing subscriptions allows 30 calls a minute.
_CACHE_SECONDS = 30.0

_FAILURE_HINT = (
    "The proxy came from EzProxy. If the failure is proxy related, check the subscription and "
    "the credential with proxy_list_subscriptions (status, remaining traffic, whitelists). "
    "EzProxy also blocks some target domains platform-wide; those cannot be reached through it."
)

# A plain alias, not a ``type`` statement: tool parameters use it, and pydantic
# turns ``type`` aliases into "$ref" definitions.
Rotation = Literal["sticky", "rotating"]

_SUBSCRIPTION_STATES: dict[str, tuple[ErrorCode, str]] = {
    "exhausted": (
        "INSUFFICIENT_BALANCE",
        "The EzProxy subscription has used up its traffic; renew it in the EzProxy console.",
    ),
    "expired": (
        "NOT_ALLOWED",
        "The EzProxy subscription has expired; renew it in the EzProxy console.",
    ),
    "disabled": (
        "NOT_ALLOWED",
        "The EzProxy subscription is frozen; resolve it in the EzProxy console.",
    ),
}


@dataclass(frozen=True, slots=True)
class EzProxyArgs:
    """The ``ezproxy_*`` arguments of a solving tool, as the agent passed them.

    Attributes:
        credential_id: Credential to generate the proxy from.
        rotation: ``sticky`` (the default) or ``rotating``.
        country: Two-letter exit country.
        ttl_minutes: Sticky session length; ``None`` keeps the platform default.
    """

    credential_id: str | None = None
    rotation: Rotation | None = None
    country: str | None = None
    ttl_minutes: int | None = None

    def tunes_the_session(self) -> bool:
        """Return whether any option besides the credential was given."""
        return any(value is not None for value in (self.rotation, self.country, self.ttl_minutes))


@dataclass(frozen=True, slots=True)
class TaskProxy:
    """A connection string generated for one task.

    Attributes:
        connection: Full connection string, password included; never shown to the model.
        layout: EzProxy string format, matching the proxy format of the task type.
        credential_id: Credential the string was generated from.
        protocol: Protocol of the string.
        rotation: Session mode.
        country: Requested exit country, if any.
        session_minutes: Sticky session length; ``None`` for rotating strings.
        generated_at: When the string was generated.
        warnings: Credential settings that may make the task fail.
    """

    connection: str
    layout: str
    credential_id: str
    protocol: str
    rotation: Rotation
    country: str | None
    session_minutes: int | None
    generated_at: datetime
    warnings: tuple[Issue, ...] = ()

    def secrets(self) -> tuple[str | None, ...]:
        """Return the values that must never appear in a message."""
        return (self.connection, password_of(self.connection, self.layout))

    def describe(self, *, full: bool = False) -> dict[str, Any]:
        """Describe the proxy for a tool result.

        Args:
            full: Include the whole connection string; only for result files.
        """
        output: dict[str, Any] = {
            "source": "ezproxy",
            "credential_id": self.credential_id,
            "protocol": self.protocol,
            "rotation": self.rotation,
            "country": self.country,
            "connection": self.connection if full else mask_proxy(self.connection),
        }
        if self.session_minutes is not None:
            expires = self.generated_at + timedelta(minutes=self.session_minutes)
            output["session_minutes"] = self.session_minutes
            output["session_expires_around"] = _iso(expires)
        return output


class TaskProxies:
    """Generates task proxies, reusing the subscription list for a short while.

    Args:
        runtime: Shared runtime that owns the EzProxy client.
    """

    def __init__(self, runtime: Runtime) -> None:
        """Start with an empty subscription cache."""
        self._runtime = runtime
        self._cache: tuple[float, list[dict[str, Any]]] | None = None

    async def generate(self, spec: TaskSpec, credential_id: str, args: EzProxyArgs) -> TaskProxy:
        """Check a credential and generate one connection string for a task of ``spec``.

        Raises:
            ToolError: The credential cannot carry the traffic, or the EzProxy API failed.
        """
        client = self._client()
        subscription, credential = await self._usable(client, credential_id)
        protocol = _protocol(subscription)
        layout = "host-port-user-pass" if spec.proxy_format == "fun" else "user-pass-at-host-port"
        rotation: Rotation = args.rotation or "sticky"
        options = string_options(1, rotation, protocol, args.country, args.ttl_minutes, layout)
        strings = await client.connection_strings(credential_id, options)
        if not strings or not isinstance(strings[0], str):
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                "EzProxy returned no connection string. Nothing was submitted; try again.",
                retryable=True,
            )
        logger.info(
            "generated an EzProxy proxy from credential %s (%s, %s)",
            credential_id,
            protocol,
            rotation,
        )
        return TaskProxy(
            connection=strings[0],
            layout=layout,
            credential_id=credential_id,
            protocol=str(protocol),
            rotation=rotation,
            country=options.get("country"),
            session_minutes=(args.ttl_minutes or DEFAULT_SESSION_MINUTES)
            if rotation == "sticky"
            else None,
            generated_at=datetime.now(UTC),
            warnings=_whitelist_warnings(credential),
        )

    async def _usable(
        self, client: EzProxyClient, credential_id: str
    ) -> tuple[dict[str, Any], dict[str, Any]]:
        """Find the credential and its subscription, refusing one that cannot carry traffic.

        A cached list only answers when it shows the credential as usable. Anything
        else is decided on a fresh list, so a credential fixed a moment ago is not
        refused.
        """
        if self._cache is not None and time.monotonic() - self._cache[0] < _CACHE_SECONDS:
            found = _find(self._cache[1], credential_id)
            if found is not None and _problem(*found) is None:
                return found
        subscriptions = await client.list_subscriptions()
        self._cache = (time.monotonic(), subscriptions)
        found = _find(subscriptions, credential_id)
        if found is None:
            raise tool_error(
                "NOT_FOUND",
                f"This account has no EzProxy credential with ID {credential_id!r}. Check the ID "
                "with proxy_list_subscriptions or in the EzProxy console.",
            )
        problem = _problem(*found)
        if problem is not None:
            code, message = problem
            raise tool_error(code, f"{message} The task was not submitted.")
        return found

    def _client(self) -> EzProxyClient:
        """Return the EzProxy client or explain how to configure it."""
        try:
            return self._runtime.ezproxy_client()
        except MissingKeyError as exc:
            raise tool_error(
                "NOT_CONFIGURED",
                f"Generating the proxy from EzProxy needs {exc.variable} in this MCP server's "
                "env. Ask the user to add their EzProxy management API key (from the EzProxy "
                "console, not the CAPTCHA key) and restart the server; never ask for the key "
                "in the chat.",
            ) from None


@contextmanager
def proxy_context(proxy: TaskProxy | None) -> Generator[None, None, None]:
    """Add the EzProxy proxy to any tool error raised in the block, masking it on the way."""
    try:
        yield
    except ToolError as exc:
        if proxy is None:
            raise
        raise _with_proxy(exc, proxy) from None


def _with_proxy(error: ToolError, proxy: TaskProxy) -> ToolError:
    """Return the error with the proxy described in it and masked wherever it was repeated."""
    text = redact_text(str(error), proxy.secrets())
    try:
        payload = json.loads(text)
        payload["error"]["ezproxy"] = {**proxy.describe(), "hint": _FAILURE_HINT}
    except (ValueError, KeyError, TypeError):
        return ToolError(text)
    return ToolError(json.dumps(payload, ensure_ascii=False))


def _find(
    subscriptions: list[dict[str, Any]], credential_id: str
) -> tuple[dict[str, Any], dict[str, Any]] | None:
    """Return the subscription and the credential with the given ID, if the account has it."""
    for subscription in subscriptions:
        for credential in subscription.get("credentials") or []:
            if str(credential.get("id")) == credential_id:
                return subscription, credential
    return None


def _problem(
    subscription: dict[str, Any], credential: dict[str, Any]
) -> tuple[ErrorCode, str] | None:
    """Return why the credential cannot carry traffic, or ``None`` when it can."""
    status = subscription.get("effectiveStatus")
    if status != "active":
        return _SUBSCRIPTION_STATES.get(
            str(status),
            ("NOT_ALLOWED", f"The EzProxy subscription is not active (status {status!r})."),
        )
    if credential.get("status") != "active":
        return (
            "NOT_ALLOWED",
            "The EzProxy credential is disabled; enable it in the EzProxy console.",
        )
    expires_at = _number(credential.get("expiresAt"))
    if expires_at is not None and expires_at <= time.time() * 1000:
        expired = _iso(datetime.fromtimestamp(expires_at / 1000, UTC))
        return "NOT_ALLOWED", f"The EzProxy credential expired at {expired}."
    limit = _number(credential.get("trafficLimitBytes"))
    if limit is not None and (_number(credential.get("consumedBytes")) or 0) >= limit:
        return "INSUFFICIENT_BALANCE", "The EzProxy credential has reached its traffic limit."
    if _protocol(subscription) is None:
        if "socks5h" in (subscription.get("allowProtocols") or []):
            return (
                "NOT_ALLOWED",
                "The EzProxy plan only allows socks5h, which the CAPTCHA service does not accept "
                "yet. Use a plan that includes http or socks5.",
            )
        return (
            "NOT_ALLOWED",
            "The EzProxy plan includes neither http nor socks5, the protocols the CAPTCHA "
            "service accepts.",
        )
    return None


def _protocol(subscription: dict[str, Any]) -> str | None:
    """Pick the first protocol the plan allows that the CAPTCHA service accepts."""
    allowed = subscription.get("allowProtocols") or []
    return next((protocol for protocol in _PROTOCOLS if protocol in allowed), None)


def _whitelist_warnings(credential: dict[str, Any]) -> tuple[Issue, ...]:
    """Warn about credential whitelists that may stop the CAPTCHA worker from using the proxy."""
    warnings: list[Issue] = []
    if credential.get("sourceIpWhitelist"):
        warnings.append(
            Issue(
                "proxy",
                "The EzProxy credential has a source IP whitelist. If the task fails with a proxy "
                "error, the CAPTCHA worker's address may not be on it; a credential without one "
                "avoids this.",
                severity="warning",
            )
        )
    if credential.get("targetDomainWhitelist"):
        warnings.append(
            Issue(
                "proxy",
                "The EzProxy credential can only reach the domains on its target domain "
                "whitelist. Solving also loads the CAPTCHA provider's own domains, so the task "
                "fails if one of them is missing.",
                severity="warning",
            )
        )
    return tuple(warnings)


def _number(value: Any) -> int | None:
    """Read an integer the API sends as a number or a numeric string; ``None`` if absent."""
    if value is None or value == "":
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _iso(moment: datetime) -> str:
    """Format a UTC time as ISO 8601 to the second, with a ``Z`` suffix."""
    return moment.replace(microsecond=0).isoformat().replace("+00:00", "Z")
