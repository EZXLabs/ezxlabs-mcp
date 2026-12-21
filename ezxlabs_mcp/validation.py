"""Checks run on task parameters before anything is sent or paid for.

The service validates too, and rejects bad requests before billing. These
checks exist to answer on the spot with a fix the agent can apply, instead of
costing a round trip. Messages never include a proxy value: it carries a
password.
"""

from __future__ import annotations

import difflib
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any, Literal
from urllib.parse import urlsplit

from .catalog import FieldSpec, ProxyFormat, TaskSpec

__all__ = ["Issue", "check_proxy", "has_errors", "validate_params"]

# Protocols the service accepts (API contract, section 4). socks5h is not one of
# them yet, although EzProxy hands it out by default, so it gets its own hint.
_PROXY_PROTOCOLS = frozenset({"http", "https", "socks5"})
# Hosts the service rejects as private addresses (API contract, section 4).
_PRIVATE_PREFIXES = ("127.0", "192.168", "172.16", "10.0")


@dataclass(frozen=True, slots=True)
class Issue:
    """One problem found in the parameters.

    Attributes:
        field: Wire name of the parameter concerned, or ``""`` for the whole object.
        message: What is wrong and how to fix it.
        severity: ``error`` blocks submission; ``warning`` is advice.
    """

    field: str
    message: str
    severity: Literal["error", "warning"] = "error"

    def as_dict(self) -> dict[str, str]:
        """Serialise for a tool result."""
        return asdict(self)


def has_errors(issues: list[Issue]) -> bool:
    """Return whether any issue blocks submission."""
    return any(issue.severity == "error" for issue in issues)


def validate_params(
    spec: TaskSpec, params: Mapping[str, Any], *, default_proxy_available: bool = False
) -> list[Issue]:
    """Check task parameters against the catalog entry of their type.

    Args:
        spec: Catalog entry of the task type.
        params: Parameters keyed by wire name.
        default_proxy_available: Whether the server can fill in its default proxy.

    Returns:
        The problems found, errors first.
    """
    issues: list[Issue] = []
    for field in spec.fields:
        value = params.get(field.wire)
        if value is None:
            if field.required and not (field.wire == "proxy" and default_proxy_available):
                issues.append(_missing(field))
            continue
        problem = _type_problem(field.schema, value)
        if problem is not None:
            issues.append(Issue(field.wire, problem))
        elif field.wire == "proxy":
            proxy_problem = check_proxy(value, spec.proxy_format)
            if proxy_problem is not None:
                issues.append(Issue("proxy", proxy_problem))
        elif _is_url_field(field.wire):
            url_problem = _url_problem(value)
            if url_problem is not None:
                issues.append(Issue(field.wire, url_problem))
    issues.extend(_unknown_fields(spec, params))
    return sorted(issues, key=lambda issue: issue.severity != "error")


def check_proxy(value: str, proxy_format: ProxyFormat) -> str | None:
    """Check a proxy string against the format the service accepts.

    Args:
        value: Proxy string.
        proxy_format: ``normal`` (``protocol://user:pass@host:port``) or ``fun``
            (``protocol://host:port:user:pass``).

    Returns:
        A description of the problem, or ``None`` when the proxy is valid. The
        description never repeats the proxy itself.
    """
    if proxy_format == "fun":
        return _fun_proxy_problem(value)
    return _normal_proxy_problem(value)


def _missing(field: FieldSpec) -> Issue:
    """Describe a missing required parameter."""
    if field.wire == "proxy":
        return Issue(
            "proxy",
            "This task type requires a proxy. Pass params.proxy, pass ezproxy_credential_id to "
            "generate one from EzProxy, or set use_default_proxy=true after configuring "
            "EZXLABS_MCP_PROXY on the server.",
        )
    description = f" ({field.description})" if field.description else ""
    return Issue(field.wire, f"Missing required parameter {field.wire!r}{description}.")


def _type_problem(schema: Mapping[str, Any], value: Any) -> str | None:
    """Check a value against a JSON Schema fragment produced by the catalog."""
    if "anyOf" in schema:
        if all(_type_problem(option, value) is not None for option in schema["anyOf"]):
            return "Value does not match any of the accepted types."
        return None
    kind = schema.get("type")
    checks = {
        "string": lambda v: isinstance(v, str),
        "boolean": lambda v: isinstance(v, bool),
        "integer": lambda v: isinstance(v, int) and not isinstance(v, bool),
        "number": lambda v: isinstance(v, int | float) and not isinstance(v, bool),
        "object": lambda v: isinstance(v, Mapping),
        "array": lambda v: isinstance(v, list),
    }
    if kind in checks and not checks[kind](value):
        return f"Expected {kind}, got {_json_type(value)}."
    if "enum" in schema and value not in schema["enum"]:
        choices = ", ".join(repr(choice) for choice in schema["enum"])
        return f"Must be one of {choices}."
    return None


def _json_type(value: Any) -> str:
    """Name the JSON type of a decoded value."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "string"
    if isinstance(value, list):
        return "array"
    return "object"


def _is_url_field(wire: str) -> bool:
    """Return whether a parameter holds a page or resource URL."""
    return wire.lower().endswith("url") or wire == "referer"


def _url_problem(value: str) -> str | None:
    """Require an absolute http(s) URL."""
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return "Must be an absolute http:// or https:// URL."
    return None


def _normal_proxy_problem(value: str) -> str | None:
    """Check the ``protocol://username:password@host:port`` format."""
    expected = "Expected protocol://username:password@host:port"
    if "://" not in value:
        return f"{expected}."
    protocol, rest = value.split("://", 1)
    credentials, separator, address = rest.rpartition("@")
    if not separator:
        return f"{expected}; the proxy must include a username and password."
    username, colon, password = credentials.partition(":")
    if not colon or not username.strip() or not password.strip():
        return f"{expected}; both username and password are required."
    host, colon, port = address.rpartition(":")
    if not colon:
        return f"{expected}; the port is missing."
    return _endpoint_problem(protocol, host, port)


def _fun_proxy_problem(value: str) -> str | None:
    """Check the FunCaptcha ``protocol://host:port:username:password`` format."""
    parts = value.split(":")
    if len(parts) != 5:
        return "Expected protocol://host:port:username:password for this task type."
    protocol, host, port, username, password = parts
    if not username.strip() or not password.strip():
        return "Both username and password are required in protocol://host:port:username:password."
    return _endpoint_problem(protocol, host.removeprefix("//"), port)


def _endpoint_problem(protocol: str, host: str, port: str) -> str | None:
    """Check the protocol, host and port shared by both proxy formats."""
    scheme = protocol.lower()
    if scheme == "socks5h":
        return (
            "The CAPTCHA service does not accept socks5h proxies yet; "
            "use an http or socks5 proxy instead."
        )
    if scheme not in _PROXY_PROTOCOLS:
        return "The proxy protocol must be http, https or socks5."
    if not host:
        return "The proxy host is missing."
    if host.startswith(_PRIVATE_PREFIXES):
        return "The proxy host must be a public address; private and loopback ranges are rejected."
    if not port.isdigit() or not 1 <= int(port) <= 65535:
        return "The proxy port must be a number between 1 and 65535."
    return None


def _unknown_fields(spec: TaskSpec, params: Mapping[str, Any]) -> list[Issue]:
    """Warn about parameters the task type does not model, suggesting fixes."""
    known = {field.wire for field in spec.fields}
    by_attribute = {field.attribute: field.wire for field in spec.fields}
    by_lower = {field.wire.lower(): field.wire for field in spec.fields}
    issues = []
    for key in params:
        if key in known:
            continue
        if key == "proxy":
            issues.append(
                Issue(
                    "proxy",
                    f"{spec.task_type} does not take a proxy parameter; remove it.",
                    severity="warning",
                )
            )
            continue
        suggestion = by_attribute.get(key) or by_lower.get(key.lower())
        if suggestion is None:
            close = difflib.get_close_matches(key.lower(), by_lower, n=1, cutoff=0.7)
            suggestion = by_lower[close[0]] if close else None
        hint = f" Did you mean {suggestion!r}?" if suggestion else ""
        issues.append(
            Issue(
                key,
                f"Unknown parameter {key!r}.{hint} Unknown parameters are sent to the API as-is.",
                severity="warning",
            )
        )
    return issues
