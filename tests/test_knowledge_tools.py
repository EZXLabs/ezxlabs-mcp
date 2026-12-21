from typing import Any

import pytest
from mcp import Client

from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import error_of, structured


@pytest.fixture
def server() -> Any:
    return build_server(Settings.from_env({}))


async def test_knowledge_tools_are_read_only(server: Any) -> None:
    async with Client(server) as client:
        tools = {tool.name: tool for tool in (await client.list_tools()).tools}

    for name in ("list_task_types", "get_task_schema"):
        annotations = tools[name].annotations
        assert annotations is not None
        assert annotations.read_only_hint is True
        assert tools[name].description


async def test_list_task_types(server: Any) -> None:
    async with Client(server) as client:
        everything = structured(await client.call_tool("list_task_types", {}))
        hidden = structured(await client.call_tool("list_task_types", {"include_hidden": True}))
        v3 = structured(await client.call_tool("list_task_types", {"search": "recaptcha v3"}))

    assert everything["count"] == 23
    assert hidden["count"] == 24
    assert v3["count"] == 4
    first = v3["task_types"][0]
    assert set(first) >= {"task_type", "mode", "proxy", "binding_requirements", "doc_url"}


async def test_get_task_schema(server: Any) -> None:
    async with Client(server) as client:
        detail = structured(
            await client.call_tool("get_task_schema", {"task_type": "cloudflareturnstiletask"})
        )

    assert detail["task_type"] == "CloudFlareTurnstileTask"
    assert detail["params_schema"]["required"] == ["websiteURL", "websiteKey"]
    assert detail["example_params"]["websiteURL"].startswith("https://")
    assert "validation" not in detail


async def test_get_task_schema_validates_params(server: Any) -> None:
    async with Client(server) as client:
        detail = structured(
            await client.call_tool(
                "get_task_schema",
                {"task_type": "HCaptcha", "params": {"websiteUrl": "https://a.com/"}},
            )
        )

    validation = detail["validation"]
    assert validation["valid"] is False
    fields = {issue["field"] for issue in validation["issues"]}
    assert {"websiteURL", "websiteKey", "websiteUrl"} <= fields


async def test_unknown_task_type_returns_suggestions(server: Any) -> None:
    async with Client(server) as client:
        result = await client.call_tool("get_task_schema", {"task_type": "Turnstile"})

    error = error_of(result)
    assert error["code"] == "UNKNOWN_TASK_TYPE"
    assert error["suggestions"] == ["CloudFlareTurnstileTask"]
    assert error["retryable"] is False
