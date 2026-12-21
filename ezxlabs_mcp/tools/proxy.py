"""EzProxy tools: subscriptions, usage and connection strings (read-only).

The API returns proxy passwords and full connection strings in plain text.
Nothing the model sees contains them: passwords are dropped, connection strings
are masked, and full strings are only ever written to a file the user chose.
"""

from __future__ import annotations

import json
from datetime import UTC, date, datetime, timedelta
from typing import Annotated, Any, Literal, cast
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations
from pydantic import Field

from ..errors import tool_error
from ..ezproxy import EzProxyClient, password_of, string_options
from ..output import write_private_file
from ..redact import redact_text
from ..runtime import MissingKeyError, Runtime

__all__ = ["register"]

_READ_ONLY_WEB = ToolAnnotations(read_only_hint=True, idempotent_hint=True, open_world_hint=True)

# A plain alias, not a ``type`` statement: pydantic turns those into "$ref"
# definitions, which some MCP clients cannot resolve in a tool schema.
Layout = Literal["user-pass-at-host-port", "host-port-user-pass", "user-pass-host-port"]

_MAX_RANGE_DAYS = 31
_MAX_IDS = 100
_MAX_HOSTS = 50

_SUBSCRIPTIONS_DESCRIPTION = """\
List the account's EzProxy subscriptions and their credentials: plan, status, remaining \
traffic, expiry, allowed protocols, pools and task types, credential slots, and per \
credential the limits and whitelists. Passwords are never returned and connection strings \
are masked; use proxy_generate_connection_strings with output_file for usable ones."""

_USAGE_DESCRIPTION = """\
Query EzProxy traffic for a date range (at most 31 days, within the last year), grouped by \
day, credential or target host, with filters, sorting and pages. The total covers the whole \
filtered range: never add up the totals of several pages."""

_STRINGS_DESCRIPTION = """\
Generate connection strings from an existing EzProxy credential: rotating or sticky \
sessions, protocol, exit country and string format. Generating uses no traffic and no \
credential slot. The strings contain the proxy password, so they are only written to \
output_file (permissions 0600); the response shows masked samples. For a CAPTCHA task, \
pass ezproxy_credential_id to solve_task instead: the server generates the proxy itself."""


def register(server: MCPServer[None], runtime: Runtime) -> None:
    """Register the read-only EzProxy tools on ``server``."""

    @server.tool(
        name="proxy_list_subscriptions",
        title="List proxy subscriptions",
        description=_SUBSCRIPTIONS_DESCRIPTION,
        annotations=_READ_ONLY_WEB,
        structured_output=True,
    )
    async def proxy_list_subscriptions() -> dict[str, Any]:
        """List subscriptions with credentials, passwords removed."""
        subscriptions = await _client(runtime).list_subscriptions()
        passwords = [
            str(credential.get("password"))
            for subscription in subscriptions
            for credential in subscription.get("credentials") or []
            if credential.get("password")
        ]
        output = {
            "count": len(subscriptions),
            "subscriptions": [_subscription(item) for item in subscriptions],
        }
        return _scrub(output, passwords)

    @server.tool(
        name="proxy_get_usage",
        title="Get proxy usage",
        description=_USAGE_DESCRIPTION,
        annotations=_READ_ONLY_WEB,
        structured_output=True,
    )
    async def proxy_get_usage(
        start_date: Annotated[str, Field(description="First day, YYYY-MM-DD, included.")],
        end_date: Annotated[str, Field(description="Last day, YYYY-MM-DD, included.")],
        group: Annotated[
            Literal["day", "credential", "domain"],
            Field(description="Group rows by day, by credential or by target host."),
        ] = "day",
        zone: Annotated[
            str | None,
            Field(description="IANA time zone for the day boundaries, such as 'Asia/Shanghai'."),
        ] = None,
        subscription_ids: Annotated[
            list[str] | None, Field(description="Only these subscriptions.")
        ] = None,
        credential_ids: Annotated[
            list[str] | None, Field(description="Only these credentials.")
        ] = None,
        hosts: Annotated[
            list[str] | None,
            Field(
                description="Only these target hosts: domains, IPv4 addresses or 'udp-associate'."
            ),
        ] = None,
        sort_by: Annotated[
            Literal["key", "consumedUnits", "bytesTx", "bytesRx", "eventCount"] | None,
            Field(description="Sort field; the default depends on the grouping."),
        ] = None,
        sort_order: Annotated[
            Literal["asc", "desc"] | None, Field(description="Sort order.")
        ] = None,
        page: Annotated[int, Field(ge=1, description="Page number, from 1.")] = 1,
        limit: Annotated[int, Field(ge=1, le=500, description="Rows per page.")] = 100,
    ) -> dict[str, Any]:
        """Validate the query locally, then fetch one page of usage."""
        query = _usage_query(
            start_date, end_date, group, zone, subscription_ids, credential_ids, hosts
        )
        query.update({"page": page, "limit": limit})
        if sort_by:
            query["sortBy"] = sort_by
        if sort_order:
            query["sortOrder"] = sort_order
        return _usage(await _client(runtime).usage(query))

    @server.tool(
        name="proxy_generate_connection_strings",
        title="Generate proxy connection strings",
        description=_STRINGS_DESCRIPTION,
        annotations=_READ_ONLY_WEB,
        structured_output=True,
    )
    async def proxy_generate_connection_strings(
        credential_id: Annotated[
            str, Field(description="Credential ID from proxy_list_subscriptions.")
        ],
        rotation: Annotated[
            Literal["rotating", "sticky"],
            Field(description="'rotating' changes the exit per connection; 'sticky' keeps it."),
        ],
        output_file: Annotated[
            str | None,
            Field(description="File to write the full strings to, one per line (0600)."),
        ] = None,
        count: Annotated[int, Field(ge=1, le=1000, description="Number of strings.")] = 1,
        protocol: Annotated[
            Literal["http", "socks5", "socks5h"] | None,
            Field(description="Protocol; must be allowed by the subscription."),
        ] = None,
        country: Annotated[
            str | None, Field(description="ISO 3166-1 alpha-2 exit country, such as 'us'.")
        ] = None,
        ttl_minutes: Annotated[
            int | None,
            Field(
                ge=1,
                le=1440,
                description="Sticky session length in minutes, only with 'sticky'. Omit it for "
                "the service default of 10 minutes.",
            ),
        ] = None,
        layout: Annotated[
            Layout, Field(description="String format; the default suits most HTTP clients.")
        ] = "user-pass-at-host-port",
        overwrite: Annotated[bool, Field(description="Allow replacing output_file.")] = False,
    ) -> dict[str, Any]:
        """Generate strings, save them to the file and return masked samples."""
        options = string_options(count, rotation, protocol, country, ttl_minutes, layout)
        strings = await _client(runtime).connection_strings(credential_id.strip(), options)
        passwords = [secret for value in strings if (secret := password_of(value, layout))]
        output: dict[str, Any] = {
            "credential_id": credential_id.strip(),
            "count": len(strings),
            "rotation": rotation,
            "layout": layout,
            "samples": [_mask(value, layout) for value in strings[:3]],
            "output_file": None,
        }
        if output_file:
            path = write_private_file(output_file, "\n".join(strings) + "\n", overwrite=overwrite)
            output["output_file"] = str(path)
        else:
            output["note"] = (
                "The full strings contain the proxy password and are not shown. Call again with "
                "output_file to save them."
            )
        return _scrub(output, passwords)


def _client(runtime: Runtime) -> EzProxyClient:
    """Return the EzProxy client or the setup instructions as a tool error."""
    try:
        return runtime.ezproxy_client()
    except MissingKeyError as exc:
        raise tool_error(
            "NOT_CONFIGURED",
            f"{exc.variable} is not set. Ask the user to add their EzProxy management API key "
            "(from the EzProxy console, not the CAPTCHA key) to this MCP server's env and "
            "restart it; never ask for the key in the chat.",
        ) from None


def _subscription(item: dict[str, Any]) -> dict[str, Any]:
    """Describe a subscription without any secret."""
    return {
        "id": item.get("id"),
        "plan": item.get("planName"),
        "status": item.get("effectiveStatus"),
        "remaining": _size(item.get("remainingUnits")),
        "valid_until": _time(item.get("validUntil")),
        "created": _time(item.get("createTime")),
        "renewable": item.get("renewable"),
        "renewal_price": item.get("price"),
        "auto_renew": item.get("autoRenew"),
        "auto_renew_threshold": _size(item.get("autoRenewQuotaThresholdUnits")),
        "credential_slots": {"used": item.get("credentialCount"), "max": item.get("maxSlots")},
        "allow_protocols": item.get("allowProtocols") or [],
        "allow_pools": item.get("allowPools") or [],
        "allow_task_types": item.get("allowTaskTypes") or [],
        "credentials": [_credential(credential) for credential in item.get("credentials") or []],
    }


def _credential(item: dict[str, Any]) -> dict[str, Any]:
    """Describe a credential with its password removed and strings masked."""
    strings = item.get("connectionStrings") or {}
    return {
        "id": item.get("id"),
        "username": item.get("username"),
        "status": item.get("status"),
        "remark": item.get("remark"),
        "expires_at": _time(item.get("expiresAt")),
        "traffic_limit": _size(item.get("trafficLimitBytes")),
        "consumed": _size(item.get("consumedBytes")),
        "task_type_mode": item.get("taskTypeMode"),
        "allow_task_types": item.get("allowTaskTypes") or [],
        "source_ip_whitelist": item.get("sourceIpWhitelist") or [],
        "target_domain_whitelist": item.get("targetDomainWhitelist") or [],
        "created": _time(item.get("createTime")),
        "connection_strings": {
            name: _mask(value, "user-pass-at-host-port")
            for name, value in strings.items()
            if isinstance(value, str)
        },
    }


def _usage_query(
    start_date: str,
    end_date: str,
    group: str,
    zone: str | None,
    subscription_ids: list[str] | None,
    credential_ids: list[str] | None,
    hosts: list[str] | None,
) -> dict[str, Any]:
    """Build the usage query after checking the API's documented limits."""
    start, end = _date(start_date, "start_date"), _date(end_date, "end_date")
    if end < start:
        raise tool_error("INVALID_PARAMS", "end_date must not be earlier than start_date.")
    if (end - start).days >= _MAX_RANGE_DAYS:
        raise tool_error(
            "INVALID_PARAMS",
            f"A query covers at most {_MAX_RANGE_DAYS} days; split the range into parts.",
        )
    today = datetime.now(_zone(zone)).date()
    earliest = _one_year_before(today) + timedelta(days=1 if zone else 0)
    if start < earliest:
        raise tool_error(
            "INVALID_PARAMS", f"start_date must be within the last year (on or after {earliest})."
        )
    query: dict[str, Any] = {
        "startDate": start.isoformat(),
        "endDate": end.isoformat(),
        "group": group,
    }
    if zone:
        query["zone"] = zone
    for name, key, values, maximum in (
        ("subscription_ids", "subscriptionIds", subscription_ids, _MAX_IDS),
        ("credential_ids", "credentialIds", credential_ids, _MAX_IDS),
        ("hosts", "hosts", hosts, _MAX_HOSTS),
    ):
        if values:
            unique = list(dict.fromkeys(value.strip() for value in values if value.strip()))
            if len(unique) > maximum:
                raise tool_error("INVALID_PARAMS", f"{name} accepts at most {maximum} values.")
            query[key] = unique
    return query


def _usage(data: dict[str, Any]) -> dict[str, Any]:
    """Describe a usage page with sizes in bytes and readable units."""
    page, limit, total_rows = data.get("page", 1), data.get("limit", 0), data.get("totalRows", 0)
    has_more = isinstance(page, int) and isinstance(limit, int) and page * limit < total_rows
    return {
        "zone": data.get("zone"),
        "start_date": data.get("startDate"),
        "end_date": data.get("endDate"),
        "group": data.get("group"),
        "total": _traffic(data),
        "rows": [{"key": row.get("key"), **_traffic(row)} for row in data.get("rows") or []],
        "page": page,
        "limit": limit,
        "total_rows": total_rows,
        "next_page": page + 1 if has_more else None,
        "note": "total covers the whole filtered range; do not add up totals across pages.",
    }


def _traffic(data: dict[str, Any]) -> dict[str, Any]:
    """Extract the four usage metrics of a row or of the totals."""
    events = data.get("eventCount")
    return {
        "consumed": _size(data.get("consumedUnits")),
        "upload": _size(data.get("bytesTx")),
        "download": _size(data.get("bytesRx")),
        "events": int(events) if events is not None else None,
    }


def _mask(value: str, layout: str) -> str:
    """Replace the password in a connection string with ``***``."""
    password = password_of(value, layout)
    if not password:
        return "***"
    scheme, _, rest = value.partition("://")
    if layout == "user-pass-at-host-port":
        return redact_text(value)
    parts = rest.split(":")
    parts[3 if layout == "host-port-user-pass" else 1] = "***"
    return f"{scheme}://{':'.join(parts)}"


def _scrub(output: dict[str, Any], secrets: list[str]) -> dict[str, Any]:
    """Guarantee that no known password survives anywhere in a tool result."""
    secrets = [secret for secret in secrets if len(secret) >= 4]
    if not secrets or not any(secret in json.dumps(output) for secret in secrets):
        return output
    return cast(dict[str, Any], json.loads(redact_text(json.dumps(output), secrets)))


def _size(value: Any) -> dict[str, Any] | None:
    """Describe a byte count, given as a number or a numeric string."""
    if value is None or value == "":
        return None
    count = int(value)
    return {"bytes": count, "readable": _readable(count)}


def _readable(count: int) -> str:
    """Format a byte count with decimal units, as EzProxy bills them."""
    size = float(count)
    for unit in ("B", "KB", "MB", "GB", "TB"):
        if abs(size) < 1000 or unit == "TB":
            return f"{size:.0f} {unit}" if unit == "B" else f"{size:.2f} {unit}"
        size /= 1000
    return f"{size:.2f} TB"


def _time(value: Any) -> str | None:
    """Convert a UTC millisecond timestamp to ISO 8601."""
    if value is None:
        return None
    return datetime.fromtimestamp(int(value) / 1000, UTC).isoformat().replace("+00:00", "Z")


def _date(value: str, name: str) -> date:
    """Parse a ``YYYY-MM-DD`` date."""
    try:
        return date.fromisoformat(value.strip())
    except ValueError:
        raise tool_error("INVALID_PARAMS", f"{name} must be a date in YYYY-MM-DD form.") from None


def _zone(name: str | None) -> ZoneInfo:
    """Return the time zone used to check the one-year window."""
    if not name:
        return ZoneInfo("UTC")
    try:
        return ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        raise tool_error("INVALID_PARAMS", f"{name!r} is not an IANA time zone.") from None


def _one_year_before(day: date) -> date:
    """Return the same calendar day one year earlier (28 February for 29 February)."""
    try:
        return day.replace(year=day.year - 1)
    except ValueError:
        return day.replace(year=day.year - 1, day=28)
