import pytest
from mcp import Client

from ezxlabs_mcp import __version__
from ezxlabs_mcp.runtime import USER_AGENT, MissingKeyError, Runtime
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings


async def test_server_starts_without_any_key() -> None:
    server = build_server(Settings.from_env({}))

    async with Client(server) as client:
        result = await client.list_tools()

    assert isinstance(result.tools, list)


def test_server_metadata() -> None:
    server = build_server(Settings.from_env({}))

    assert server.name == "ezxlabs"
    assert server.instructions is not None
    assert "get_task_result" in server.instructions


def test_user_agent_names_both_packages() -> None:
    assert USER_AGENT.startswith(f"ezxlabs-mcp/{__version__} ezcapsolver-py/")


def test_captcha_client_needs_a_key() -> None:
    runtime = Runtime(Settings.from_env({}))

    with pytest.raises(MissingKeyError) as info:
        runtime.captcha_client()

    assert info.value.variable == "EZCAPSOLVER_API_KEY"


async def test_captcha_client_is_reused_and_recreated_after_close() -> None:
    runtime = Runtime(Settings.from_env({"EZCAPSOLVER_API_KEY": "key"}))

    first = runtime.captcha_client()
    assert runtime.captcha_client() is first

    await runtime.aclose()
    assert runtime.captcha_client() is not first
    await runtime.aclose()


@pytest.mark.parametrize(("env", "expected"), [({}, 7), ({"EZCAPSOLVER_APP_ID": "42"}, 42)])
async def test_captcha_client_prefers_the_users_app_id(
    monkeypatch: pytest.MonkeyPatch, env: dict[str, str], expected: int
) -> None:
    monkeypatch.setattr("ezxlabs_mcp.runtime.MCP_APP_ID", 7)
    runtime = Runtime(Settings.from_env({"EZCAPSOLVER_API_KEY": "key", **env}))

    assert runtime.captcha_client().config.app_id == expected
    await runtime.aclose()
