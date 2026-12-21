import json
import re
from pathlib import Path
from typing import Any

import pytest
from mcp import Client
from mcp.types import TextContent, TextResourceContents

from ezxlabs_mcp.guide import GUIDE_TOPICS, read_guide
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import structured

ROOT = Path(__file__).resolve().parent.parent


def server() -> Any:
    return build_server(Settings.from_env({}))


async def read(client: Client, uri: str) -> str:
    result = await client.read_resource(uri)
    content = result.contents[0]
    assert isinstance(content, TextResourceContents)
    return content.text


async def test_resources_are_listed() -> None:
    async with Client(server()) as client:
        static = {str(item.uri) for item in (await client.list_resources()).resources}
        templates = {
            item.uri_template
            for item in (await client.list_resource_templates()).resource_templates
        }

    assert {
        "ezcapsolver://guide",
        "ezcapsolver://errors",
        "ezcapsolver://policy/acceptable-use",
    } <= static
    assert {
        "ezcapsolver://guide/{topic}",
        "ezcapsolver://tasks/{task_type}",
        "ezcapsolver://sdk/{language}",
    } <= templates


async def test_read_resources() -> None:
    async with Client(server()) as client:
        overview = await read(client, "ezcapsolver://guide")
        apply = await read(client, "ezcapsolver://guide/apply")
        schema = json.loads(await read(client, "ezcapsolver://tasks/HCaptcha"))
        errors = json.loads(await read(client, "ezcapsolver://errors"))
        sdk = await read(client, "ezcapsolver://sdk/typescript")
        policy = await read(client, "ezcapsolver://policy/acceptable-use")

    assert overview.startswith("# EzCapSolver agent guide")
    assert "cf-turnstile-response" in apply
    assert schema["task_type"] == "HCaptcha"
    assert "ERROR_ZERO_BALANCE" in errors["captcha"]
    assert "npm install ezcapsolver-js" in sdk
    assert "authorized" in policy


async def test_unknown_resource_values_fail_cleanly() -> None:
    async with Client(server()) as client:
        for uri in (
            "ezcapsolver://guide/nope",
            "ezcapsolver://tasks/Nope",
            "ezcapsolver://sdk/cobol",
        ):
            with pytest.raises(
                Exception, match=r"(?i)no guide topic|unknown task type|unsupported"
            ):
                await client.read_resource(uri)


async def test_prompts() -> None:
    async with Client(server()) as client:
        names = {prompt.name for prompt in (await client.list_prompts()).prompts}
        page = await client.get_prompt(
            "solve_captcha_on_page", {"url": "https://example.com/login", "hints": "Turnstile"}
        )
        code = await client.get_prompt("integrate_into_project", {"language": "go"})

    assert names == {
        "check_setup",
        "solve_captcha_on_page",
        "integrate_into_project",
        "diagnose_failure",
    }
    page_text = page.messages[0].content
    code_text = code.messages[0].content
    assert isinstance(page_text, TextContent)
    assert isinstance(code_text, TextContent)
    assert "https://example.com/login" in page_text.text
    assert "Hints: Turnstile" in page_text.text
    assert "EZCAPSOLVER_API_KEY" in code_text.text


async def test_get_guide_tool() -> None:
    async with Client(server()) as client:
        default = structured(await client.call_tool("get_guide", {}))
        topic = structured(await client.call_tool("get_guide", {"topic": "troubleshooting"}))

    assert default["topic"] == "overview"
    assert default["topics"] == list(GUIDE_TOPICS)
    assert topic["content"] == read_guide("troubleshooting")


async def test_guide_and_skill_mention_only_existing_tools() -> None:
    full = build_server(Settings.from_env({"EZPROXY_API_KEY": "k" * 38}))
    async with Client(full) as client:
        registered = {tool.name for tool in (await client.list_tools()).tools}
    pattern = re.compile(r"\b((?:get|list|solve|create|explain|proxy)_[a-z_]+)\b")
    skill = (ROOT / "skills" / "ezcapsolver" / "SKILL.md").read_text(encoding="utf-8")
    texts = {topic: read_guide(topic) for topic in GUIDE_TOPICS} | {"SKILL.md": skill}

    for name, text in texts.items():
        assert text.lstrip("-").strip(), name
        unknown = set(pattern.findall(text)) - registered
        assert not unknown, (name, unknown)


def test_skill_has_frontmatter() -> None:
    text = (ROOT / "skills" / "ezcapsolver" / "SKILL.md").read_text(encoding="utf-8")

    header = text.split("---", 2)[1]
    assert "name: ezcapsolver" in header
    assert "description:" in header
