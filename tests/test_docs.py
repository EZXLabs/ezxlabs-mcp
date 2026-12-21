import re

import httpx
import pytest
import respx
from mcp import Client
from mcp.server.mcpserver.exceptions import ToolError

from ezxlabs_mcp.docs import DocsReader, html_to_markdown, page_path, split_sections
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import error_of, structured

DOCS = "https://docs.ezxlabs.com"

# expressive-code puts one div per line inside <pre>, with no whitespace between them.
JSON_LINES = (
    '<div class="ec-line">{</div><div class="ec-line">  "a": 1</div><div class="ec-line">}</div>'
)

PAGE = f"""
<html><body><nav>Site menu</nav>
<article>
  <h1>ReCaptcha v2 Task API</h1>
  <button>Try it</button>
  <p>Solves <a href="/docs/captcha/api/create-task">createTask</a> requests.
     <span class="material-symbols-outlined">tune</span></p>
  <h2>Body parameters</h2>
  <table>
    <tr><th>Name</th><th>Type</th></tr>
    <tr>
      <td><code>websiteURL</code></td>
      <td><div>string</div></td>
    </tr>
  </table>
  <p>Required: <code>type</code><code>websiteKey</code></p>
  <details><summary><span class="material-symbols-outlined">chevron_right</span>
    ReCaptchaV2TaskProxyless</summary>
    <pre data-language="json"><code>{JSON_LINES}</code></pre>
  </details>
  <h2>Test this endpoint here</h2>
  <p>Interactive console text</p>
  <div data-response-pane="1">response pane</div>
  <h2>Code sample</h2>
  <div data-sample-pane data-language="curl" data-mode="http" data-preset="default">
    <pre data-language="bash"><code><div class="ec-line">curl https://example.com</div></code></pre>
  </div>
  <div data-sample-pane data-language="python" data-mode="sdk" data-preset="default">
    <pre data-language="python"><code><div class="ec-line">import ezcapsolver</div></code></pre>
  </div>
  <div data-sample-pane data-language="curl" data-mode="http" data-preset="S9">
    <pre data-language="bash"><code><div class="ec-line">curl s9</div></code></pre>
  </div>
  <script>window.track()</script>
</article></body></html>
"""

SITEMAP = """<?xml version="1.0"?><urlset>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2</loc></url>
<url><loc>https://docs.ezxlabs.com/zh/docs/captcha/api/recaptcha-v2</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/api/hcaptcha</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/captcha/tutorials/use-developer-appid</loc></url>
<url><loc>https://docs.ezxlabs.com/docs/proxy</loc></url>
<url><loc>https://elsewhere.example.com/docs/evil</loc></url>
</urlset>"""


def test_markdown_keeps_the_article_and_drops_controls() -> None:
    markdown = html_to_markdown(PAGE)

    assert markdown.startswith("# ReCaptcha v2 Task API")
    for noise in ("Site menu", "Try it", "tune", "chevron_right", "window.track", "response pane"):
        assert noise not in markdown
    assert "[createTask](https://docs.ezxlabs.com/docs/captcha/api/create-task)" in markdown


def test_markdown_tables_code_and_details() -> None:
    markdown = html_to_markdown(PAGE)

    assert "| Name | Type |\n| --- | --- |\n| `websiteURL` | string |" in markdown
    assert "`type` `websiteKey`" in markdown
    assert "**ReCaptchaV2TaskProxyless**" in markdown
    assert '```json\n{\n  "a": 1\n}\n```' in markdown


def test_markdown_keeps_only_the_default_curl_sample() -> None:
    markdown = html_to_markdown(PAGE)

    assert "curl https://example.com" in markdown
    assert "import ezcapsolver" not in markdown
    assert "curl s9" not in markdown


def test_interactive_console_section_is_removed() -> None:
    markdown = html_to_markdown(PAGE)

    assert "Test this endpoint here" not in markdown
    assert "Interactive console text" not in markdown
    assert "## Code sample" in markdown


def test_split_sections_ignores_code_blocks() -> None:
    markdown = "# Title\n\n## One\ntext\n```\n# not a heading\n```\n### Sub\n## Two\nend\n"

    sections = split_sections(markdown)

    assert [(item.level, item.title) for item in sections] == [
        (1, "Title"),
        (2, "One"),
        (3, "Sub"),
        (2, "Two"),
    ]
    one = sections[1]
    assert markdown[one.start : one.end].startswith("## One")
    assert "## Two" not in markdown[one.start : one.end]


def test_page_path_resolution() -> None:
    paths = ["/docs/captcha/api/recaptcha-v2", "/zh/docs/captcha/api/recaptcha-v2", "/docs/proxy"]

    assert page_path("recaptcha-v2", "en", paths) == "/docs/captcha/api/recaptcha-v2"
    assert page_path("recaptcha-v2", "zh", paths) == "/zh/docs/captcha/api/recaptcha-v2"
    assert page_path("proxy", "zh", paths) == "/docs/proxy"
    assert page_path("captcha/api/recaptcha-v2", "en", paths) == "/docs/captcha/api/recaptcha-v2"
    assert page_path("nothing", "en", paths) is None


@respx.mock
async def test_reader_caches_pages_and_filters_the_sitemap() -> None:
    respx.get(f"{DOCS}/sitemap-0.xml").mock(return_value=httpx.Response(200, text=SITEMAP))
    page = respx.get(f"{DOCS}/docs/captcha/api/recaptcha-v2").mock(
        return_value=httpx.Response(200, text=PAGE)
    )
    reader = DocsReader("test-agent")

    paths = await reader.sitemap()
    first = await reader.page(f"{DOCS}/docs/captcha/api/recaptcha-v2")
    second = await reader.page(f"{DOCS}/docs/captcha/api/recaptcha-v2")
    await reader.aclose()

    assert "/docs/evil" not in paths
    assert "/docs/proxy" in paths
    assert first == second
    assert page.call_count == 1
    assert page.calls.last.request.headers["user-agent"] == "test-agent"


@respx.mock
async def test_reader_follows_redirects_only_within_the_docs_host() -> None:
    respx.get(f"{DOCS}/docs/old").mock(
        return_value=httpx.Response(301, headers={"location": "/docs/captcha/api"})
    )
    respx.get(f"{DOCS}/docs/captcha/api").mock(return_value=httpx.Response(200, text=PAGE))
    respx.get(f"{DOCS}/docs/leak").mock(
        return_value=httpx.Response(302, headers={"location": "https://evil.example.com/x"})
    )
    evil = respx.get("https://evil.example.com/x")
    reader = DocsReader("test-agent")

    assert "ReCaptcha v2" in await reader.page(f"{DOCS}/docs/old")
    with pytest.raises(ToolError, match=re.escape("Only https://docs.ezxlabs.com")):
        await reader.page(f"{DOCS}/docs/leak")
    await reader.aclose()

    assert not evil.called


@respx.mock
async def test_missing_page_is_not_found() -> None:
    respx.get(f"{DOCS}/docs/gone").mock(return_value=httpx.Response(404))
    reader = DocsReader("test-agent")

    with pytest.raises(ToolError, match="NOT_FOUND"):
        await reader.page(f"{DOCS}/docs/gone")
    await reader.aclose()


@respx.mock
async def test_get_docs_tool() -> None:
    respx.get(f"{DOCS}/sitemap-0.xml").mock(return_value=httpx.Response(200, text=SITEMAP))
    respx.get(f"{DOCS}/docs/captcha/api/recaptcha-v2").mock(
        return_value=httpx.Response(200, text=PAGE)
    )

    async with Client(build_server(Settings.from_env({}))) as client:
        listing = structured(await client.call_tool("get_docs", {}))
        by_type = structured(
            await client.call_tool("get_docs", {"page": "ReCaptchaV2TaskProxyless"})
        )
        section = structured(
            await client.call_tool(
                "get_docs", {"page": "recaptcha-v2", "section": "body", "limit": 500}
            )
        )
        bad_section = error_of(
            await client.call_tool("get_docs", {"page": "recaptcha-v2", "section": "nope"})
        )
        foreign = error_of(
            await client.call_tool("get_docs", {"page": "https://evil.example.com/docs"})
        )
        no_page = error_of(await client.call_tool("get_docs", {"page": "HCaptchaClassification"}))

    assert {"page": "proxy", "url": f"{DOCS}/docs/proxy"} in listing["pages"]
    assert by_type["title"] == "ReCaptcha v2 Task API"
    assert section["content"].startswith("## Body parameters")
    assert bad_section["code"] == "NOT_FOUND"
    assert foreign["code"] == "INVALID_PARAMS"
    assert no_page["code"] == "NOT_FOUND"


@respx.mock
async def test_get_docs_paginates() -> None:
    paragraphs = "".join(f"<p>Paragraph {index} {'x' * 40}</p>" for index in range(80))
    long_page = f"<article><h1>Long page</h1>{paragraphs}</article>"
    respx.get(f"{DOCS}/sitemap-0.xml").mock(return_value=httpx.Response(200, text=SITEMAP))
    respx.get(f"{DOCS}/docs/captcha/api/recaptcha-v2").mock(
        return_value=httpx.Response(200, text=long_page)
    )

    async with Client(build_server(Settings.from_env({}))) as client:
        first = structured(
            await client.call_tool("get_docs", {"page": "recaptcha-v2", "limit": 500})
        )
        rest = structured(
            await client.call_tool(
                "get_docs",
                {"page": "recaptcha-v2", "limit": 500, "offset": first["next_offset"] or 0},
            )
        )

    markdown = html_to_markdown(long_page)
    assert first["total_chars"] == len(markdown) > 1000
    assert first["next_offset"] == 500
    assert first["content"] + rest["content"] == markdown[:1000]
