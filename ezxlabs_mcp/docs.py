"""Reading docs.ezxlabs.com pages as Markdown.

Pages are server-rendered HTML of several hundred kilobytes, mostly code
samples in six languages and an interactive console. Only the ``<article>`` is
kept, converted to Markdown: the console and the controls are dropped, and of
the code sample panes only the default curl one stays, since get_sdk_example
serves the SDK code.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass
from html.parser import HTMLParser
from typing import Literal
from urllib.parse import urljoin, urlsplit

import httpx

from .errors import tool_error

logger = logging.getLogger(__name__)

__all__ = ["DOCS_HOST", "DocsReader", "Section", "html_to_markdown", "split_sections"]

DOCS_HOST = "docs.ezxlabs.com"
DOCS_ORIGIN = f"https://{DOCS_HOST}"

_CACHE_SECONDS = 3600.0
_MAX_REDIRECTS = 3
_MAX_BYTES = 4_000_000
_DROPPED_SECTIONS = ("test this endpoint here",)

_SKIP_TAGS = frozenset(
    {"script", "style", "svg", "button", "input", "select", "textarea", "form", "nav",
     "noscript", "template", "dialog", "figcaption", "label"}
)  # fmt: skip
_SKIP_ROLES = frozenset({"tablist", "tab", "listbox", "option", "status"})
_VOID_TAGS = frozenset(
    {"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"}
)
_BLOCK_TAGS = frozenset(
    {"p", "div", "section", "ul", "ol", "table", "details", "dl", "blockquote", "header"}
)
_SITEMAP_LOC = re.compile(r"<loc>\s*([^<\s]+)\s*</loc>")


@dataclass(frozen=True, slots=True)
class Section:
    """A heading and the span of Markdown it covers.

    Attributes:
        level: Heading level, 1 to 6.
        title: Heading text.
        start: Offset of the heading line.
        end: Offset where the next heading of the same or a higher level starts.
    """

    level: int
    title: str
    start: int
    end: int


class _MarkdownBuilder(HTMLParser):
    """Convert the HTML of a documentation article into Markdown."""

    def __init__(self) -> None:
        """Start with an empty document."""
        super().__init__(convert_charrefs=True)
        self._out: list[str] = []
        self._stack: list[tuple[str, bool]] = []
        self._skip_depth = 0
        self._pre_language: str | None = None
        self._pre_lines: list[str] | None = None
        self._heading: tuple[int, list[str]] | None = None
        self._row: list[str] | None = None
        self._cell: list[str] | None = None
        self._header_row = False
        self._table_has_separator = False
        self._list_depth = 0
        self._table_depth = 0
        self._link: str | None = None

    def markdown(self) -> str:
        """Return the converted document with whitespace tidied up."""
        text = "".join(self._out)
        text = re.sub(r"[ \t]+\n", "\n", text)
        return re.sub(r"\n{3,}", "\n\n", text).strip() + "\n"

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        """Open an element, deciding whether its whole subtree is skipped."""
        attributes = {key: value or "" for key, value in attrs}
        skipped = self._skip_depth > 0 or self._is_noise(tag, attributes)
        if tag not in _VOID_TAGS:
            self._stack.append((tag, skipped))
            if skipped:
                self._skip_depth += 1
        if skipped:
            return
        self._open(tag, attributes)

    def handle_endtag(self, tag: str) -> None:
        """Close the innermost open element with this name."""
        if tag in _VOID_TAGS:
            return
        while self._stack:
            open_tag, skipped = self._stack.pop()
            if skipped:
                self._skip_depth -= 1
            elif self._skip_depth == 0:
                self._close(open_tag)
            if open_tag == tag:
                break

    def handle_data(self, data: str) -> None:
        """Route text to the code block, heading, table cell or body being built."""
        if self._skip_depth:
            return
        if self._pre_lines is not None:
            self._pre_lines[-1] += data
            return
        text = re.sub(r"\s+", " ", data)
        if self._table_depth and self._cell is None and not text.strip():
            return
        if self._heading is not None:
            self._heading[1].append(text)
        elif self._cell is not None:
            self._cell.append(text)
        else:
            self._out.append(text)

    @staticmethod
    def _is_noise(tag: str, attributes: dict[str, str]) -> bool:
        """Return whether an element is a control, a console or a redundant sample."""
        if tag in _SKIP_TAGS or attributes.get("role") in _SKIP_ROLES:
            return True
        classes = attributes.get("class", "")
        if (
            "data-response-pane" in attributes
            or "sr-only" in classes
            or "material-symbols" in classes
        ):
            return True
        if "data-sample-pane" in attributes:
            keep = attributes.get("data-language") == "curl"
            return not (keep and attributes.get("data-preset", "default") == "default")
        return False

    def _open(self, tag: str, attributes: dict[str, str]) -> None:
        """Emit the Markdown that starts an element."""
        if tag == "pre":
            self._pre_language = attributes.get("data-language", "")
            self._pre_lines = [""]
        elif self._pre_lines is not None:
            # expressive-code renders one div per line; start a new line for each.
            is_line = tag == "div" and "ec-line" in attributes.get("class", "")
            if is_line and self._pre_lines[-1]:
                self._pre_lines.append("")
        elif re.fullmatch(r"h[1-6]", tag):
            self._heading = (int(tag[1]), [])
        elif tag in ("summary", "dt"):
            # Level 0 marks a bold line rather than a heading.
            self._heading = (0, [])
        elif tag == "tr":
            self._row = []
            self._header_row = False
        elif tag in ("td", "th"):
            self._cell = []
            self._header_row = self._header_row or tag == "th"
        elif tag == "table":
            self._table_depth += 1
            self._table_has_separator = False
            self._out.append("\n\n")
        elif tag in ("ul", "ol"):
            self._list_depth += 1
        elif tag == "li":
            self._out.append("\n" + "  " * max(self._list_depth - 1, 0) + "- ")
        elif tag == "code":
            # Keep adjacent code spans apart: `a` `b`, not `a``b`.
            self._emit(" `" if self._last_char() == "`" else "`")
        elif tag == "a":
            self._link = attributes.get("href")
            self._emit("[")
        elif tag in ("strong", "b"):
            self._emit("**")
        elif tag == "br":
            self._emit("\n")
        elif tag in _BLOCK_TAGS and self._row is None:
            self._out.append("\n\n")

    def _close(self, tag: str) -> None:
        """Emit the Markdown that ends an element."""
        if tag == "pre" and self._pre_lines is not None:
            code = "\n".join(line.rstrip() for line in self._pre_lines).strip("\n")
            self._out.append(f"\n\n```{self._pre_language or ''}\n{code}\n```\n\n")
            self._pre_lines = None
        elif self._pre_lines is not None:
            return
        elif (re.fullmatch(r"h[1-6]", tag) or tag in ("summary", "dt")) and self._heading:
            level, parts = self._heading
            title = re.sub(r"\s+", " ", "".join(parts)).strip()
            if title:
                marker = f"**{title}**" if level == 0 else f"{'#' * level} {title}"
                self._out.append(f"\n\n{marker}\n\n")
            self._heading = None
        elif tag in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append("".join(self._cell).strip().replace("|", "\\|"))
            self._cell = None
        elif tag == "tr" and self._row is not None:
            self._out.append("| " + " | ".join(self._row) + " |\n")
            if self._header_row and not self._table_has_separator:
                self._out.append("|" + " --- |" * len(self._row) + "\n")
                self._table_has_separator = True
            self._row = None
        elif tag == "table":
            self._table_depth = max(self._table_depth - 1, 0)
            self._out.append("\n")
        elif tag in ("ul", "ol"):
            self._list_depth = max(self._list_depth - 1, 0)
            self._out.append("\n")
        elif tag == "code":
            self._emit("`")
        elif tag == "a":
            href = self._link or ""
            target = urljoin(DOCS_ORIGIN, href) if href and not href.startswith("#") else ""
            self._emit(f"]({target})" if target else "]")
            self._link = None
        elif tag in ("strong", "b"):
            self._emit("**")
        elif tag in _BLOCK_TAGS and self._row is None:
            self._out.append("\n\n")

    def _last_char(self) -> str:
        """Return the last character of whatever is being built."""
        target = self._target()
        for chunk in reversed(target):
            if chunk:
                return chunk[-1]
        return ""

    def _target(self) -> list[str]:
        """Return the buffer inline text currently goes to."""
        if self._heading is not None:
            return self._heading[1]
        if self._cell is not None:
            return self._cell
        return self._out

    def _emit(self, text: str) -> None:
        """Append inline markup to whatever is being built."""
        self._target().append(text)


def html_to_markdown(page_html: str) -> str:
    """Convert a documentation page to Markdown, keeping only its article.

    Args:
        page_html: Full HTML of the page.

    Returns:
        Markdown of the article, or of the whole body when there is no article.
    """
    match = re.search(r"<article\b[^>]*>(.*)</article>", page_html, re.S | re.I)
    builder = _MarkdownBuilder()
    builder.feed(match.group(1) if match else page_html)
    builder.close()
    return _drop_sections(builder.markdown(), _DROPPED_SECTIONS)


def split_sections(markdown: str) -> list[Section]:
    """Return every heading with the span it covers, ignoring code blocks."""
    headings: list[tuple[int, str, int]] = []
    offset = 0
    in_fence = False
    for line in markdown.splitlines(keepends=True):
        if line.startswith("```"):
            in_fence = not in_fence
        elif not in_fence and (match := re.match(r"(#{1,6}) (.+)", line)):
            headings.append((len(match.group(1)), match.group(2).strip(), offset))
        offset += len(line)
    sections = []
    for index, (level, title, start) in enumerate(headings):
        end = next(
            (other for lvl, _, other in headings[index + 1 :] if lvl <= level), len(markdown)
        )
        sections.append(Section(level, title, start, end))
    return sections


def _drop_sections(markdown: str, titles: tuple[str, ...]) -> str:
    """Remove the sections whose heading matches one of ``titles``."""
    for section in reversed(split_sections(markdown)):
        if section.title.lower() in titles:
            markdown = markdown[: section.start] + markdown[section.end :]
    return markdown


class DocsReader:
    """Fetch and cache documentation pages from docs.ezxlabs.com only.

    Args:
        user_agent: User-Agent sent with every request.
        timeout: Per-request timeout in seconds.
    """

    def __init__(self, user_agent: str, *, timeout: float = 20.0) -> None:
        """Prepare the cache; the HTTP client is created on first use."""
        self._user_agent = user_agent
        self._timeout = timeout
        self._client: httpx.AsyncClient | None = None
        self._cache: dict[str, tuple[float, str]] = {}

    async def page(self, url: str) -> str:
        """Return a page as Markdown, from the cache when it is fresh."""
        cached = self._cache.get(url)
        if cached and time.monotonic() - cached[0] < _CACHE_SECONDS:
            return cached[1]
        markdown = html_to_markdown(await self._get(url))
        self._cache[url] = (time.monotonic(), markdown)
        return markdown

    async def sitemap(self) -> list[str]:
        """Return the paths of every documentation page, from the cache when fresh."""
        key = "sitemap"
        cached = self._cache.get(key)
        if cached and time.monotonic() - cached[0] < _CACHE_SECONDS:
            return cached[1].split("\n")
        xml = await self._get(f"{DOCS_ORIGIN}/sitemap-0.xml")
        paths = [
            urlsplit(loc).path.rstrip("/") or "/"
            for loc in _SITEMAP_LOC.findall(xml)
            if urlsplit(loc).hostname == DOCS_HOST
        ]
        self._cache[key] = (time.monotonic(), "\n".join(paths))
        return paths

    async def aclose(self) -> None:
        """Close the HTTP client; a later call creates a new one."""
        if self._client is not None:
            await self._client.aclose()
            self._client = None

    async def _get(self, url: str) -> str:
        """GET a docs URL, following redirects only within the docs host."""
        if self._client is None:
            self._client = httpx.AsyncClient(
                timeout=self._timeout,
                follow_redirects=False,
                headers={"User-Agent": self._user_agent},
            )
        current = url
        for _ in range(_MAX_REDIRECTS + 1):
            require_docs_url(current)
            try:
                response = await self._client.get(current)
            except httpx.HTTPError as exc:
                raise tool_error(
                    "UPSTREAM_UNAVAILABLE", f"Could not load {current}: {exc}", retryable=True
                ) from None
            if response.is_redirect:
                current = urljoin(current, response.headers.get("location", ""))
                continue
            if response.status_code == 404:
                raise tool_error("NOT_FOUND", f"{current} does not exist.")
            if response.status_code != 200:
                raise tool_error(
                    "UPSTREAM_UNAVAILABLE",
                    f"{current} answered HTTP {response.status_code}.",
                    retryable=True,
                )
            if len(response.content) > _MAX_BYTES:
                raise tool_error("UPSTREAM_UNAVAILABLE", f"{current} is unexpectedly large.")
            return response.text
        raise tool_error("UPSTREAM_UNAVAILABLE", f"Too many redirects from {url}.")


def require_docs_url(url: str) -> None:
    """Reject any URL outside https://docs.ezxlabs.com.

    Raises:
        ToolError: The URL points elsewhere.
    """
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.hostname != DOCS_HOST:
        raise tool_error("INVALID_PARAMS", f"Only {DOCS_ORIGIN} pages can be read, not {url}.")


def page_path(slug: str, lang: Literal["en", "zh"], paths: list[str]) -> str | None:
    """Find the sitemap path of a page slug in the requested language.

    Args:
        slug: Last path segment (``recaptcha-v2``), a longer suffix
            (``tutorials/use-developer-appid``) or a full path.
        lang: Preferred language.
        paths: Sitemap paths.

    Returns:
        The best matching path, or ``None``.
    """
    wanted = slug.strip().strip("/").lower().removeprefix("zh/")
    english = [path for path in paths if not path.startswith("/zh/")]
    match = next((path for path in english if path.lower().strip("/") == wanted), None) or next(
        (path for path in english if path.lower().endswith("/" + wanted)), None
    )
    if match is None:
        return None
    if lang == "zh" and f"/zh{match}" in paths:
        return f"/zh{match}"
    return match
