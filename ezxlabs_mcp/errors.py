"""The single error shape every tool returns, and the error code reference.

A failed tool call carries a JSON object the agent can act on::

    {"error": {"code": "...", "message": "...", "retryable": false, ...}}

``code`` is one of a few stable categories; ``provider_code`` keeps the exact
API error code when there is one. The object travels as the text of an MCP
error result, which every client shows to the model.
"""

from __future__ import annotations

import difflib
import functools
import json
from importlib import resources
from typing import Any, Literal, cast

from ezcapsolver.errors import (
    ApiError,
    EzCaptchaError,
    PollingExhaustedError,
    SolutionDecodeError,
    TransportError,
    UnexpectedResponseError,
    WaitInterruptedError,
)
from mcp.server.mcpserver.exceptions import ToolError

from .redact import redact_text

__all__ = [
    "ErrorCode",
    "error_reference",
    "explain_code",
    "from_ezproxy_error",
    "from_sdk_error",
    "suggest_codes",
    "tool_error",
]

#: Sections of the reference that hold provider codes, in lookup order.
_CODE_SECTIONS = ("captcha", "ezproxy", "ezproxy_connection", "mcp")

type ErrorCode = Literal[
    "INVALID_PARAMS",
    "UNKNOWN_TASK_TYPE",
    "NOT_CONFIGURED",
    "AUTH_FAILED",
    "INSUFFICIENT_BALANCE",
    "NOT_ALLOWED",
    "CONFLICT",
    "RATE_LIMITED",
    "LIMIT_REACHED",
    "TASK_FAILED",
    "TIMEOUT",
    "PROXY_ERROR",
    "NOT_FOUND",
    "UPSTREAM_UNAVAILABLE",
    "INTERNAL",
]

#: How long the service keeps a task result, in minutes.
RESULT_RETENTION_MINUTES = 5


def tool_error(
    code: ErrorCode, message: str, *, retryable: bool = False, **details: Any
) -> ToolError:
    """Build the exception a tool raises to report a failure.

    Args:
        code: Stable category of the failure.
        message: What happened and what to do next.
        retryable: Whether repeating the same call can succeed.
        **details: Extra fields such as ``provider_code`` or ``task_id``;
            ``None`` values are left out.

    Returns:
        A :class:`ToolError` whose message is the JSON error object.
    """
    error: dict[str, Any] = {"code": code, "message": message, "retryable": retryable}
    error.update({key: value for key, value in details.items() if value is not None})
    return ToolError(json.dumps({"error": error}, ensure_ascii=False))


@functools.cache
def error_reference() -> dict[str, Any]:
    """Load the bundled error code reference once per process."""
    text = resources.files("ezxlabs_mcp").joinpath("data/errors.json").read_text("utf-8")
    return cast(dict[str, Any], json.loads(text))


def explain_code(code: str) -> list[dict[str, Any]]:
    """Return every documented meaning of an error code.

    A few codes, such as ``ERROR_REQUEST_PARAMETERS``, exist in both the
    EzCaptcha and the EzProxy API; each meaning names the API it belongs to.
    """
    key = code.strip().upper()
    reference = error_reference()
    return [
        {"api": section, **reference[section][key]}
        for section in _CODE_SECTIONS
        if key in reference.get(section, {})
    ]


def suggest_codes(code: str) -> list[str]:
    """Return documented codes close to a misspelled one."""
    return difflib.get_close_matches(code.strip().upper(), list(_all_codes()), n=3, cutoff=0.6)


def from_sdk_error(
    exc: EzCaptchaError,
    *,
    task_id: str | None = None,
    secrets: tuple[str | None, ...] = (),
) -> ToolError:
    """Translate an SDK exception into the tool error shape.

    Args:
        exc: Exception raised by the SDK.
        task_id: Task the failure belongs to, when one was already created.
        secrets: Values that must not appear in the message, such as the proxy.

    Returns:
        The tool error to raise.
    """
    if isinstance(exc, ApiError):
        return _from_api_error(exc, task_id=task_id or exc.task_id, secrets=secrets)
    if isinstance(exc, PollingExhaustedError | WaitInterruptedError):
        return waiting_failed(exc.task_id, str(exc), secrets=secrets)
    if isinstance(exc, TransportError):
        if task_id is not None:
            return waiting_failed(task_id, str(exc), secrets=secrets)
        return tool_error(
            "UPSTREAM_UNAVAILABLE",
            f"Could not reach the EzCaptcha API: {redact_text(str(exc), secrets)}. "
            "If this happened while creating a task, the task may still have been created; "
            "failed tasks are not charged, but a duplicate that succeeds is.",
            retryable=True,
        )
    if isinstance(exc, SolutionDecodeError | UnexpectedResponseError):
        return tool_error(
            "UPSTREAM_UNAVAILABLE",
            f"The API returned an unexpected response: {redact_text(str(exc), secrets)}",
            retryable=task_id is not None,
            task_id=task_id,
        )
    return tool_error("INTERNAL", redact_text(str(exc), secrets), task_id=task_id)


def waiting_failed(task_id: str, reason: str, *, secrets: tuple[str | None, ...] = ()) -> ToolError:
    """Report that a created task could not be waited for, without losing it."""
    return tool_error(
        "TIMEOUT",
        f"Task {task_id} was created but waiting for it failed ({redact_text(reason, secrets)}). "
        f"Do not create a new task: call get_task_result with this task_id within "
        f"{RESULT_RETENTION_MINUTES} minutes of its creation to collect the result.",
        retryable=True,
        task_id=task_id,
    )


def from_ezproxy_error(
    status: int,
    code: str | None,
    message: str,
    *,
    request_id: str | None = None,
    field_errors: dict[str, str] | None = None,
) -> ToolError:
    """Translate an EzProxy management API error into the tool error shape.

    Args:
        status: HTTP status of the response.
        code: ``error`` field of the response body.
        message: ``message`` field, or a description of the failure.
        request_id: ``X-Request-Id`` response header.
        field_errors: ``errors`` field with per-field validation messages.

    Returns:
        The tool error to raise.
    """
    entry = error_reference()["ezproxy"].get(code or "")
    if entry is None:
        retryable = status >= 500 or status == 429
        return tool_error(
            "UPSTREAM_UNAVAILABLE",
            f"EzProxy API error (HTTP {status}): {message}",
            retryable=retryable,
            provider_code=code,
            request_id=request_id,
        )
    return tool_error(
        entry["category"],
        f"{message} {entry['next_steps']}".strip(),
        retryable=bool(entry["retryable"]),
        provider_code=code,
        request_id=request_id,
        field_errors=field_errors or None,
    )


def _from_api_error(
    exc: ApiError, *, task_id: str | None, secrets: tuple[str | None, ...]
) -> ToolError:
    """Translate a business error returned by the API."""
    code = exc.error_code
    entry = error_reference()["captcha"].get(code or "")
    if entry is None:
        # A worker verdict arrives with HTTP 200 and a code outside the documented table.
        entry = error_reference()["task_failed"] if exc.http_status == 200 else None
    description = redact_text(exc.error_description or str(exc), secrets)
    if entry is None:
        return tool_error(
            "UPSTREAM_UNAVAILABLE",
            description,
            retryable=False,
            provider_code=code,
            task_id=task_id,
            request_id=exc.request_id,
        )
    return tool_error(
        entry["category"],
        f"{description} {entry['next_steps']}",
        retryable=bool(entry["retryable"]),
        provider_code=code,
        task_id=task_id,
        request_id=exc.request_id,
        field_errors=dict(exc.errors) if exc.errors else None,
    )


def _all_codes() -> dict[str, dict[str, Any]]:
    """Return every documented code; the first section wins for shared names."""
    reference = error_reference()
    codes: dict[str, dict[str, Any]] = {}
    for section in reversed(_CODE_SECTIONS):
        codes.update(reference.get(section, {}))
    return codes
