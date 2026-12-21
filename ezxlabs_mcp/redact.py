"""Masking of keys, proxy credentials and long secrets in anything shown to the model."""

from __future__ import annotations

import hashlib
import re
from collections.abc import Iterable
from typing import Any

__all__ = ["mask_proxy", "redact_text", "summarize_long_strings"]

# ``scheme://user:password@`` anywhere in a text.
_URL_CREDENTIALS = re.compile(
    r"(?P<head>[a-z][a-z0-9+.-]*://[^\s:@/]+):(?P<password>[^\s@/]+)@", re.I
)


def redact_text(text: str, secrets: Iterable[str | None] = ()) -> str:
    """Mask known secrets and any URL password in a text.

    Args:
        text: Text that may contain credentials, such as an API error message.
        secrets: Exact values to replace wherever they appear.

    Returns:
        The text with each secret replaced by ``***``.
    """
    for secret in secrets:
        if secret:
            text = text.replace(secret, "***")
    return _URL_CREDENTIALS.sub(r"\g<head>:***@", text)


def mask_proxy(proxy: str) -> str:
    """Hide the password of a proxy string in either supported format.

    ``http://user:pass@host:port`` becomes ``http://user:***@host:port`` and
    ``http://host:port:user:pass`` becomes ``http://host:port:user:***``.
    """
    if "@" in proxy:
        return redact_text(proxy)
    head, separator, _password = proxy.rpartition(":")
    return f"{head}:***" if separator and head.count(":") >= 3 else "***"


def summarize_long_strings(value: Any, *, limit: int = 64) -> Any:
    """Replace long strings with their length and a hash prefix, recursively.

    Used when the full value was written to a file: the model gets enough to
    tell results apart without copying a thousand-character token around.
    """
    if isinstance(value, str) and len(value) > limit:
        digest = hashlib.sha256(value.encode("utf-8")).hexdigest()[:12]
        return f"<{len(value)} chars, sha256 {digest}>"
    if isinstance(value, dict):
        return {key: summarize_long_strings(item, limit=limit) for key, item in value.items()}
    if isinstance(value, list):
        return [summarize_long_strings(item, limit=limit) for item in value]
    return value
