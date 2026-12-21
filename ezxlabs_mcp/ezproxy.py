"""Client for the read-only part of the EzProxy management API.

Only the calls the M1 tools need are implemented: listing subscriptions,
querying usage and generating connection strings. None of them changes
anything on the server, so each may be retried once after a 429. The helpers
at the end build connection string requests and read the strings back; the
proxy tools and the CAPTCHA tasks share them.
"""

from __future__ import annotations

import asyncio
import logging
import re
from typing import Any, cast

import httpx

from .errors import from_ezproxy_error, tool_error
from .redact import redact_text

logger = logging.getLogger(__name__)

__all__ = ["EzProxyClient", "password_of", "string_options"]

_RETRY_DELAY_SECONDS = 1.0
_SAFE_ID = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class EzProxyClient:
    """Asynchronous client for the EzProxy management API.

    Args:
        api_key: EzProxy management API key.
        base_url: API base URL, ``https://api.ezxlabs.com/proxy/v1`` in production.
        user_agent: User-Agent sent with every request.
        timeout: Per-request timeout in seconds.
    """

    def __init__(
        self, api_key: str, *, base_url: str, user_agent: str, timeout: float = 20.0
    ) -> None:
        """Create the HTTP client; redirects are never followed."""
        self._api_key = api_key
        self._base_url = base_url.rstrip("/")
        self._http = httpx.AsyncClient(
            timeout=timeout,
            # Following a redirect would send the Bearer key to another host.
            follow_redirects=False,
            headers={
                "Authorization": f"Bearer {api_key}",
                "Accept": "application/json",
                "User-Agent": user_agent,
            },
        )

    async def list_subscriptions(self) -> list[dict[str, Any]]:
        """Return every subscription of the account with its credentials."""
        return cast(list[dict[str, Any]], await self._request("GET", "/subscriptions"))

    async def usage(self, query: dict[str, Any]) -> dict[str, Any]:
        """Return traffic usage for a date range, grouped as requested."""
        return cast(dict[str, Any], await self._request("POST", "/usage", query))

    async def connection_strings(self, credential_id: str, options: dict[str, Any]) -> list[str]:
        """Generate connection strings from an existing credential."""
        if not _SAFE_ID.match(credential_id):
            raise tool_error("INVALID_PARAMS", f"{credential_id!r} is not a credential ID.")
        path = f"/credentials/{credential_id}/connection-strings"
        return cast(list[str], await self._request("POST", path, options))

    async def aclose(self) -> None:
        """Close the HTTP client."""
        await self._http.aclose()

    async def _request(self, method: str, path: str, body: dict[str, Any] | None = None) -> Any:
        """Send a request and decode the JSON answer, mapping failures to tool errors."""
        url = f"{self._base_url}{path}"
        response = await self._send(method, url, body)
        if response.status_code == 429:
            logger.warning("EzProxy API throttled %s %s, retrying once", method, path)
            await asyncio.sleep(_RETRY_DELAY_SECONDS)
            response = await self._send(method, url, body)
        if response.is_redirect:
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                "The EzProxy API answered with a redirect, which is not followed so that the "
                "API key is never sent elsewhere.",
            )
        if response.is_success:
            return response.json() if response.content else None
        raise self._error(response)

    async def _send(self, method: str, url: str, body: dict[str, Any] | None) -> httpx.Response:
        """Send one request, reporting connection failures as a tool error."""
        try:
            return await self._http.request(method, url, json=body)
        except httpx.HTTPError as exc:
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                f"Could not reach the EzProxy API: {redact_text(str(exc), [self._api_key])}",
                retryable=True,
            ) from None

    def _error(self, response: httpx.Response) -> Exception:
        """Translate an error response into a tool error."""
        try:
            body = response.json()
        except ValueError:
            body = {}
        if not isinstance(body, dict):
            body = {}
        errors = body.get("errors")
        message = str(body.get("message") or response.reason_phrase or "Request failed")
        return from_ezproxy_error(
            response.status_code,
            body.get("error"),
            redact_text(message, [self._api_key]),
            request_id=response.headers.get("x-request-id"),
            field_errors={str(key): str(value) for key, value in errors.items()}
            if isinstance(errors, dict)
            else None,
        )


def string_options(
    count: int,
    rotation: str,
    protocol: str | None,
    country: str | None,
    ttl_minutes: int | None,
    layout: str,
) -> dict[str, Any]:
    """Build a connection string request, checking the option combinations.

    Raises:
        ToolError: A session length without a sticky session, or a malformed country.
    """
    if ttl_minutes is not None and rotation != "sticky":
        raise tool_error(
            "INVALID_PARAMS",
            "The session length only applies to sticky sessions (rotation 'sticky').",
        )
    options: dict[str, Any] = {"count": count, "rotation": rotation, "format": layout}
    if protocol:
        options["protocol"] = protocol
    if country is not None:
        code = country.strip().lower()
        if len(code) != 2 or not code.isalpha():
            raise tool_error(
                "INVALID_PARAMS", "The exit country must be a two-letter ISO code, such as 'us'."
            )
        options["country"] = code
    if ttl_minutes is not None:
        options["ttl"] = ttl_minutes
    return options


def password_of(value: str, layout: str) -> str | None:
    """Extract the password from a connection string in the given layout."""
    _scheme, separator, rest = value.partition("://")
    if not separator:
        return None
    if layout == "user-pass-at-host-port":
        credentials = rest.rpartition("@")[0]
        return credentials.partition(":")[2] or None
    parts = rest.split(":")
    if len(parts) != 4:
        return None
    return parts[3] if layout == "host-port-user-pass" else parts[1]
