"""Knowledge tools: free, read-only and usable without an API key."""

from __future__ import annotations

import difflib
import re
from typing import Annotated, Any, Literal

from mcp.server.mcpserver import MCPServer
from mcp.types import ToolAnnotations
from pydantic import Field

from ..catalog import Catalog, TaskSpec, load_catalog
from ..docs import DOCS_ORIGIN, page_path, require_docs_url, split_sections
from ..errors import error_reference, explain_code, suggest_codes, tool_error
from ..examples import (
    LANGUAGES,
    install_instructions,
    load_index,
    normalize_language,
    read_example,
    source_url,
)
from ..guide import GUIDE_TOPICS, GuideTopic, read_guide
from ..runtime import Runtime
from ..validation import has_errors, validate_params

__all__ = ["register", "require_task_type"]

_READ_ONLY_LOCAL = ToolAnnotations(read_only_hint=True, idempotent_hint=True, open_world_hint=False)
_READ_ONLY_WEB = ToolAnnotations(read_only_hint=True, idempotent_hint=True, open_world_hint=True)

_LIST_DESCRIPTION = """\
List the CAPTCHA task types EzCaptcha can solve. Each entry has the family, a one-line \
summary, whether it runs synchronously or is polled, whether it takes a proxy, how the \
result is bound to the solving environment, the result fields and the documentation URL. \
Free, read-only, no API key needed. Call get_task_schema next for the exact parameters."""

_SCHEMA_DESCRIPTION = """\
Return the parameters of one task type as JSON Schema (wire field names exactly as in the \
API docs, with types, defaults and descriptions), example params, the result fields and \
usage notes. Pass `params` to check them before calling solve_task: missing or mistyped \
fields, malformed proxies and misspelled names are reported with fixes. Free, read-only, \
nothing is sent to the API."""

_EXPLAIN_DESCRIPTION = """\
Explain an error code: what it means, whether retrying helps, whether it risks getting the \
key temporarily blocked, and what to do next. Accepts EzCaptcha API codes (ERROR_...), \
EzProxy codes and the codes of this server's tool errors. Failed tasks are never charged. \
Free, read-only."""

_GUIDE_DESCRIPTION = """\
Read the EzCapSolver agent guide: how to identify a CAPTCHA, find its parameters, use the \
result on the page, troubleshoot failures and write integration code. The same content is \
available as the ezcapsolver://guide resources. Free, read-only."""

_DOCS_DESCRIPTION = """\
Read the official EzCaptcha documentation (docs.ezxlabs.com) as Markdown: API reference \
pages for each task type, createTask, getTaskResult and getBalance, the quick start guide, \
tutorials such as finding reCAPTCHA parameters, and the EzProxy page. Returns the table of \
contents and the requested section, in parts for long pages. Omit `page` to list the pages. \
Free, read-only, no API key needed."""

_EXAMPLE_DESCRIPTION = """\
Return an official, runnable SDK example in Python, Go, JavaScript/TypeScript, Rust or Java \
for a task type or a general topic (client setup, concurrency, errors, raw usage), with the \
install command and a link to the file in the SDK repository. Use it when writing \
integration code instead of guessing the SDK API. Omit task_type and topic to list what is \
available. Free, read-only, no API key needed."""


def register(server: MCPServer[None], runtime: Runtime) -> None:
    """Register the catalog tools on ``server``."""
    catalog = load_catalog()

    @server.tool(
        name="list_task_types",
        title="List CAPTCHA task types",
        description=_LIST_DESCRIPTION,
        annotations=_READ_ONLY_LOCAL,
        structured_output=True,
    )
    def list_task_types(
        search: Annotated[
            str | None,
            Field(
                description="Only list types whose name or family contains this text, "
                "for example 'recaptcha v3', 'turnstile' or 'classification'."
            ),
        ] = None,
        include_hidden: Annotated[
            bool,
            Field(description="Also list internal types that are not meant to be called directly."),
        ] = False,
    ) -> dict[str, Any]:
        """List task types, optionally filtered by name or family."""
        specs = catalog.listed(include_hidden=include_hidden)
        if search:
            query = search.strip().lower()
            specs = [
                spec
                for spec in specs
                if query in spec.task_type.lower() or query in spec.family.lower()
            ]
        return {"count": len(specs), "task_types": [spec.overview() for spec in specs]}

    @server.tool(
        name="get_task_schema",
        title="Get task parameters",
        description=_SCHEMA_DESCRIPTION,
        annotations=_READ_ONLY_LOCAL,
        structured_output=True,
    )
    def get_task_schema(
        task_type: Annotated[
            str,
            Field(
                description="Task type name, such as 'ReCaptchaV2TaskProxyless'. Case-insensitive."
            ),
        ],
        params: Annotated[
            dict[str, Any] | None,
            Field(description="Optional parameters to check, keyed by API field name."),
        ] = None,
    ) -> dict[str, Any]:
        """Describe one task type and optionally validate parameters for it."""
        spec = require_task_type(catalog, task_type)
        detail = spec.detail()
        if params is not None:
            issues = validate_params(
                spec, params, default_proxy_available=runtime.settings.default_proxy is not None
            )
            detail["validation"] = {
                "valid": not has_errors(issues),
                "issues": [issue.as_dict() for issue in issues],
            }
        return detail

    @server.tool(
        name="explain_error",
        title="Explain an error code",
        description=_EXPLAIN_DESCRIPTION,
        annotations=_READ_ONLY_LOCAL,
        structured_output=True,
    )
    def explain_error(
        code: Annotated[
            str,
            Field(description="Error code, such as 'ERROR_ZERO_BALANCE' or 'LIMIT_REACHED'."),
        ],
    ) -> dict[str, Any]:
        """Look up an error code in the bundled reference."""
        meanings = explain_code(code)
        if meanings:
            return {"code": code.strip().upper(), "documented": True, "meanings": meanings}
        # Codes outside the reference are worker verdicts on a failed task.
        return {
            "code": code.strip(),
            "documented": False,
            "meanings": [{"api": "captcha worker", **error_reference()["task_failed"]}],
            "similar_codes": suggest_codes(code),
        }

    @server.tool(
        name="get_guide",
        title="Read the agent guide",
        description=_GUIDE_DESCRIPTION,
        annotations=_READ_ONLY_LOCAL,
        structured_output=True,
    )
    def get_guide(
        topic: Annotated[GuideTopic, Field(description="Guide topic to read.")] = "overview",
    ) -> dict[str, Any]:
        """Return one topic of the guide."""
        return {"topic": topic, "topics": list(GUIDE_TOPICS), "content": read_guide(topic)}

    @server.tool(
        name="get_docs",
        title="Read the documentation",
        description=_DOCS_DESCRIPTION,
        annotations=_READ_ONLY_WEB,
        structured_output=True,
    )
    async def get_docs(
        page: Annotated[
            str | None,
            Field(
                description="A slug such as 'recaptcha-v2', 'create-task', 'get-result', 'guide' "
                "or 'proxy', a task type such as 'HCaptcha', or a docs.ezxlabs.com URL."
            ),
        ] = None,
        section: Annotated[
            str | None, Field(description="Heading to return, such as 'Body parameters'.")
        ] = None,
        lang: Annotated[
            Literal["en", "zh"] | None,
            Field(description="Language; defaults to the server setting EZXLABS_MCP_DOCS_LANG."),
        ] = None,
        offset: Annotated[int, Field(ge=0, description="Character offset to continue from.")] = 0,
        limit: Annotated[
            int, Field(ge=500, le=20000, description="Maximum number of characters to return.")
        ] = 6000,
    ) -> dict[str, Any]:
        """List the documentation pages, or return one page or section."""
        reader = runtime.docs()
        language = lang or runtime.settings.docs_lang
        paths = await reader.sitemap()
        if not page:
            return _page_list(paths, language)
        url = _resolve_page(catalog, page, language, paths)
        markdown = await reader.page(url)
        return _page_part(url, markdown, section, offset, limit)

    @server.tool(
        name="get_sdk_example",
        title="Get an SDK example",
        description=_EXAMPLE_DESCRIPTION,
        annotations=_READ_ONLY_LOCAL,
        structured_output=True,
    )
    def get_sdk_example(
        language: Annotated[
            str, Field(description="python, go, javascript (or typescript), rust or java.")
        ],
        task_type: Annotated[
            str | None, Field(description="Task type, such as 'CloudFlareTurnstileTask'.")
        ] = None,
        topic: Annotated[
            str | None,
            Field(
                description="General example instead of a task type: client_setup, "
                "concurrency, logging_and_errors or raw_usage (availability varies)."
            ),
        ] = None,
    ) -> dict[str, Any]:
        """Return one bundled SDK example, or list the examples of a language."""
        lang = normalize_language(language)
        if lang is None:
            raise tool_error(
                "INVALID_PARAMS",
                f"Unsupported language {language!r}; choose one of {', '.join(LANGUAGES)}.",
            )
        entries = load_index()["examples"][lang]
        if task_type is None and topic is None:
            return {
                "language": lang,
                "install": install_instructions(lang),
                "task_types": sorted(entries["task_types"]),
                "topics": sorted(entries["topics"]),
                "sdk_version": load_index()["sources"][lang]["ref"],
            }
        if task_type is not None:
            return _task_example(catalog, lang, entries, task_type)
        return _topic_example(lang, entries, topic or "")


def _page_list(paths: list[str], lang: str) -> dict[str, Any]:
    """List the documentation pages of one language."""
    english = [path for path in paths if path.startswith("/docs/")]
    pages = []
    for path in english:
        chosen = f"/zh{path}" if lang == "zh" and f"/zh{path}" in paths else path
        pages.append({"page": path.removeprefix("/docs/"), "url": f"{DOCS_ORIGIN}{chosen}"})
    return {
        "pages": pages,
        "hint": "Pass a page's slug, or its last path segment such as 'recaptcha-v2', as `page`.",
    }


def _resolve_page(catalog: Catalog, page: str, lang: Literal["en", "zh"], paths: list[str]) -> str:
    """Turn a slug, task type or URL into a docs.ezxlabs.com URL."""
    if page.startswith(("http://", "https://")):
        require_docs_url(page)
        return page
    spec = catalog.get(page)
    if spec is not None:
        if spec.doc_slug is None:
            raise tool_error(
                "NOT_FOUND",
                f"{spec.task_type} has no documentation page; get_task_schema describes it.",
            )
        page = spec.doc_slug
    path = page_path(page, lang, paths)
    if path is None:
        slugs = [item.rsplit("/", 1)[-1] for item in paths if item.startswith("/docs/")]
        close = difflib.get_close_matches(page.strip().lower(), slugs, n=3, cutoff=0.5)
        hint = f" Did you mean {', '.join(close)}?" if close else ""
        raise tool_error(
            "NOT_FOUND", f"No documentation page {page!r}.{hint} Omit `page` to list the pages."
        )
    return f"{DOCS_ORIGIN}{path}"


def _page_part(
    url: str, markdown: str, section: str | None, offset: int, limit: int
) -> dict[str, Any]:
    """Cut the requested section and slice of a page."""
    sections = split_sections(markdown)
    content = markdown
    if section:
        wanted = section.strip().lower()
        match = next((item for item in sections if item.title.lower() == wanted), None) or next(
            (item for item in sections if wanted in item.title.lower()), None
        )
        if match is None:
            titles = ", ".join(item.title for item in sections)
            raise tool_error("NOT_FOUND", f"No section {section!r}. Sections: {titles}.")
        content = markdown[match.start : match.end]
    chunk = content[offset : offset + limit]
    more = offset + limit < len(content)
    return {
        "url": url,
        "title": next((item.title for item in sections if item.level == 1), None),
        "toc": [{"level": item.level, "title": item.title} for item in sections],
        "section": section,
        "content": chunk,
        "offset": offset,
        "next_offset": offset + limit if more else None,
        "total_chars": len(content),
    }


def _task_example(
    catalog: Catalog, lang: str, entries: dict[str, Any], task_type: str
) -> dict[str, Any]:
    """Return the example of a task type, or the closest one of the same family."""
    spec = require_task_type(catalog, task_type)
    path = entries["task_types"].get(spec.task_type)
    note = None
    if path is None:
        sibling = next(
            (
                other.task_type
                for other in catalog.listed()
                if other.family == spec.family and other.task_type in entries["task_types"]
            ),
            None,
        )
        if sibling is None:
            raise tool_error("NOT_FOUND", f"No {lang} example covers {spec.task_type} yet.")
        path = entries["task_types"][sibling]
        note = f"No {lang} example for {spec.task_type}; this {sibling} example is the closest."
    return _example_result(lang, path, task_type=spec.task_type, note=note)


def _topic_example(lang: str, entries: dict[str, Any], topic: str) -> dict[str, Any]:
    """Return the example of a general topic."""
    key = re.sub(r"[^a-z0-9]+", "_", topic.strip().lower()).strip("_")
    path = entries["topics"].get(key)
    if path is None:
        available = ", ".join(sorted(entries["topics"]))
        raise tool_error("INVALID_PARAMS", f"No {lang} topic {topic!r}. Available: {available}.")
    return _example_result(lang, path, topic=key)


def _example_result(lang: str, path: str, **extra: str | None) -> dict[str, Any]:
    """Assemble an example with its install command and source link."""
    result: dict[str, Any] = {
        "language": lang,
        **{key: value for key, value in extra.items() if value is not None},
        "file": path,
        "install": install_instructions(lang),
        "sdk_version": load_index()["sources"][lang]["ref"],
        "source_url": source_url(lang, path),
        "code": read_example(lang, path),
    }
    return result


def require_task_type(catalog: Catalog, task_type: str) -> TaskSpec:
    """Look up a task type or raise the unknown-type tool error with suggestions.

    Args:
        catalog: Task catalog.
        task_type: Name as given by the agent.

    Returns:
        The catalog entry.

    Raises:
        ToolError: The type is unknown.
    """
    spec = catalog.get(task_type)
    if spec is not None:
        return spec
    suggestions = catalog.suggest(task_type)
    hint = f" Did you mean {', '.join(suggestions)}?" if suggestions else ""
    raise tool_error(
        "UNKNOWN_TASK_TYPE",
        f"Unknown task type {task_type!r}.{hint} Call list_task_types to see every type.",
        suggestions=suggestions or None,
    )
