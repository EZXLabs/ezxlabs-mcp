"""Shared helpers for protocol-level tests."""

import json
from typing import Any

from mcp.types import CallToolResult, TextContent

ASYNC_API = "https://api.ez-captcha.com"
SYNC_API = "https://sync.ez-captcha.com"


def structured(result: CallToolResult) -> dict[str, Any]:
    """Return the structured content of a successful tool result."""
    assert not result.is_error, result.content
    content: dict[str, Any] | None = result.structured_content
    assert content is not None
    return content


def error_of(result: CallToolResult) -> dict[str, Any]:
    """Return the error object of a failed tool result."""
    assert result.is_error, result.structured_content
    block = result.content[0]
    assert isinstance(block, TextContent)
    payload: dict[str, Any] = json.loads(block.text.split(": ", 1)[1])
    error: dict[str, Any] = payload["error"]
    return error


def text_of(result: CallToolResult) -> str:
    """Return every text block of a result joined, for leak checks."""
    texts = [block.text for block in result.content if isinstance(block, TextContent)]
    return "\n".join(texts) + json.dumps(result.structured_content)
