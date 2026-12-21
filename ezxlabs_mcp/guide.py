"""The bundled agent guide and acceptable use policy."""

from __future__ import annotations

from importlib import resources
from typing import Literal, get_args

__all__ = ["GUIDE_TOPICS", "GuideTopic", "read_guide", "read_policy"]

# A plain alias, not ``type``: pydantic inlines it in tool schemas instead of using $ref.
GuideTopic = Literal[
    "overview", "identify", "parameters", "apply", "troubleshooting", "integration"
]

#: Topics of the guide, in reading order.
GUIDE_TOPICS: tuple[str, ...] = get_args(GuideTopic)


def read_guide(topic: str) -> str:
    """Return one topic of the guide as Markdown.

    Raises:
        KeyError: The topic does not exist.
    """
    if topic not in GUIDE_TOPICS:
        raise KeyError(topic)
    return _data("guide", f"{topic}.md")


def read_policy() -> str:
    """Return the acceptable use policy as Markdown."""
    return _data("policy", "acceptable-use.md")


def _data(*parts: str) -> str:
    """Read a bundled text file."""
    return resources.files("ezxlabs_mcp").joinpath("data", *parts).read_text("utf-8")
