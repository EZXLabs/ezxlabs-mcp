"""Read-only resources: the guide, task schemas, the error reference, SDK pages, the policy."""

from __future__ import annotations

import json

from mcp.server.mcpserver import MCPServer
from mcp.server.mcpserver.exceptions import ResourceNotFoundError

from .catalog import load_catalog
from .errors import error_reference
from .examples import install_instructions, load_index, normalize_language
from .guide import GUIDE_TOPICS, read_guide, read_policy

__all__ = ["register"]

_MARKDOWN = "text/markdown"
_JSON = "application/json"


def register(server: MCPServer[None]) -> None:
    """Register every resource on ``server``."""
    catalog = load_catalog()

    @server.resource(
        "ezcapsolver://guide",
        name="guide",
        title="EzCapSolver agent guide",
        description="How to identify a CAPTCHA, fill in its parameters, solve it and use it.",
        mime_type=_MARKDOWN,
    )
    def guide() -> str:
        """Return the overview of the guide."""
        return read_guide("overview")

    @server.resource(
        "ezcapsolver://guide/{topic}",
        name="guide-topic",
        title="EzCapSolver guide topic",
        description=f"One topic of the guide: {', '.join(GUIDE_TOPICS)}.",
        mime_type=_MARKDOWN,
    )
    def guide_topic(topic: str) -> str:
        """Return one topic of the guide."""
        try:
            return read_guide(topic)
        except KeyError:
            raise ResourceNotFoundError(
                f"No guide topic {topic!r}; topics: {', '.join(GUIDE_TOPICS)}."
            ) from None

    @server.resource(
        "ezcapsolver://tasks/{task_type}",
        name="task-schema",
        title="Task type schema",
        description="Parameters, example and result fields of one task type, as JSON.",
        mime_type=_JSON,
    )
    def task_schema(task_type: str) -> str:
        """Return the catalog entry of one task type."""
        spec = catalog.get(task_type)
        if spec is None:
            raise ResourceNotFoundError(f"Unknown task type {task_type!r}.")
        return json.dumps(spec.detail(), ensure_ascii=False, indent=2)

    @server.resource(
        "ezcapsolver://errors",
        name="errors",
        title="Error code reference",
        description="Every documented EzCaptcha, EzProxy and server error code, as JSON.",
        mime_type=_JSON,
    )
    def errors() -> str:
        """Return the bundled error code reference."""
        return json.dumps(error_reference(), ensure_ascii=False, indent=2)

    @server.resource(
        "ezcapsolver://sdk/{language}",
        name="sdk",
        title="SDK quick reference",
        description="Install command and available examples of one SDK language.",
        mime_type=_MARKDOWN,
    )
    def sdk(language: str) -> str:
        """Return the quick reference of one SDK language."""
        lang = normalize_language(language)
        if lang is None:
            raise ResourceNotFoundError(f"Unsupported SDK language {language!r}.")
        return _sdk_page(lang)

    @server.resource(
        "ezcapsolver://policy/acceptable-use",
        name="acceptable-use",
        title="Acceptable use policy",
        description="Where and how the service may be used.",
        mime_type=_MARKDOWN,
    )
    def policy() -> str:
        """Return the acceptable use policy."""
        return read_policy()


def _sdk_page(language: str) -> str:
    """Render the Markdown quick reference of one SDK."""
    index = load_index()
    source = index["sources"][language]
    entries = index["examples"][language]
    task_types = ", ".join(f"`{name}`" for name in sorted(entries["task_types"]))
    topics = ", ".join(f"`{name}`" for name in sorted(entries["topics"]))
    return (
        f"# EzCapSolver SDK for {language}\n\n"
        f"- Install: `{install_instructions(language)}`\n"
        f"- Repository: {source['repository']} (examples from {source['ref']})\n"
        "- The API key is read from the `EZCAPSOLVER_API_KEY` environment variable or passed "
        "explicitly; never hard-code it.\n\n"
        f"Examples for task types: {task_types}.\n\n"
        f"General examples: {topics}.\n\n"
        "Get one with the `get_sdk_example` tool.\n"
    )
