"""CAPTCHA tasks whose proxy the server generates from an EzProxy credential."""

import json
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from ezcapsolver.config import PollingConfig
from mcp import Client

from ezxlabs_mcp.runtime import Runtime
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import ASYNC_API, error_of, structured, text_of

EZPROXY_API = "https://api.ezxlabs.com/proxy/v1"
PASSWORD = "k7M9q2X4pL3n"
STICKY = f"http://ez_k7m9q2x4-session-a1b2c3d4e5f6:{PASSWORD}@proxy.ezxlabs.com:39080"
MASKED = "http://ez_k7m9q2x4-session-a1b2c3d4e5f6:***@proxy.ezxlabs.com:39080"
RECAPTCHA = {"websiteURL": "https://example.com/login", "websiteKey": "site-key"}
SOLVE = {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}


def make_server(**env: str) -> Any:
    settings = Settings.from_env(
        {"EZCAPSOLVER_API_KEY": "test-key", "EZPROXY_API_KEY": "k" * 38, **env}
    )
    runtime = Runtime(settings, polling=PollingConfig(interval=0.001, max_attempts=3))
    return build_server(settings, runtime)


def account(
    subscription: dict[str, Any] | None = None, credential: dict[str, Any] | None = None
) -> list[dict[str, Any]]:
    """Return a subscription list with one credential, ID 30001, changed as given."""
    return [
        {
            "id": "10001",
            "effectiveStatus": "active",
            "allowProtocols": ["http", "socks5h"],
            **(subscription or {}),
            "credentials": [
                {
                    "id": "30001",
                    "username": "ez_k7m9q2x4",
                    "password": PASSWORD,
                    "status": "active",
                    "expiresAt": None,
                    "trafficLimitBytes": None,
                    "consumedBytes": "0",
                    "sourceIpWhitelist": [],
                    "targetDomainWhitelist": [],
                    **(credential or {}),
                }
            ],
        }
    ]


def mock_ezproxy(
    listing: list[dict[str, Any]] | None = None, strings: list[str] | None = None
) -> tuple[respx.Route, respx.Route]:
    """Mock listing the subscriptions and generating strings for credential 30001."""
    listed = respx.get(f"{EZPROXY_API}/subscriptions").mock(
        return_value=httpx.Response(200, json=listing or account())
    )
    generated = respx.post(f"{EZPROXY_API}/credentials/30001/connection-strings").mock(
        return_value=httpx.Response(200, json=strings or [STICKY])
    )
    return listed, generated


def mock_solved(solution: dict[str, Any] | None = None) -> respx.Route:
    """Mock a polled task that is solved on the first poll."""
    created = respx.post(f"{ASYNC_API}/createTask").mock(
        return_value=httpx.Response(200, json={"errorId": 0, "taskId": "t-1"})
    )
    respx.post(f"{ASYNC_API}/getTaskResult").mock(
        return_value=httpx.Response(
            200,
            json={
                "errorId": 0,
                "status": "ready",
                "solution": solution or {"gRecaptchaResponse": "token"},
            },
        )
    )
    return created


def sent_task(route: respx.Route) -> dict[str, Any]:
    task: dict[str, Any] = json.loads(route.calls.last.request.content)["task"]
    return task


@respx.mock
async def test_task_gets_a_sticky_http_proxy_from_the_credential() -> None:
    _, generated = mock_ezproxy()
    created = mock_solved()

    async with Client(make_server()) as client:
        result = await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})

    assert PASSWORD not in text_of(result)
    assert sent_task(created)["proxy"] == STICKY
    assert json.loads(generated.calls.last.request.content) == {
        "count": 1,
        "rotation": "sticky",
        "format": "user-pass-at-host-port",
        "protocol": "http",
    }
    proxy = structured(result)["proxy"]
    assert proxy["source"] == "ezproxy"
    assert proxy["credential_id"] == "30001"
    assert proxy["protocol"] == "http"
    assert proxy["connection"] == MASKED
    assert proxy["session_minutes"] == 10
    assert proxy["session_expires_around"].endswith("Z")


@respx.mock
async def test_session_options_are_passed_on() -> None:
    _, generated = mock_ezproxy()
    mock_solved()
    arguments = {
        **SOLVE,
        "ezproxy_credential_id": "30001",
        "ezproxy_country": "US",
        "ezproxy_ttl_minutes": 30,
    }

    async with Client(make_server()) as client:
        sticky = structured(await client.call_tool("solve_task", arguments))
        rotating = structured(
            await client.call_tool(
                "solve_task",
                {**SOLVE, "ezproxy_credential_id": "30001", "ezproxy_rotation": "rotating"},
            )
        )

    first, second = (json.loads(call.request.content) for call in generated.calls)
    assert first["country"] == "us"
    assert first["ttl"] == 30
    assert sticky["proxy"]["session_minutes"] == 30
    assert second["rotation"] == "rotating"
    assert "session_minutes" not in rotating["proxy"]


@respx.mock
async def test_funcaptcha_gets_the_fun_format() -> None:
    fun = f"http://proxy.ezxlabs.com:39080:ez_k7m9q2x4:{PASSWORD}"
    _, generated = mock_ezproxy(strings=[fun])
    created = mock_solved({"token": "token"})
    arguments = {
        "task_type": "FuncaptchaTaskProxyless",
        "params": {"websiteURL": "https://example.com/", "websiteKey": "public-key"},
        "ezproxy_credential_id": "30001",
    }

    async with Client(make_server()) as client:
        result = await client.call_tool("solve_task", arguments)

    assert json.loads(generated.calls.last.request.content)["format"] == "host-port-user-pass"
    assert sent_task(created)["proxy"] == fun
    assert (
        structured(result)["proxy"]["connection"]
        == "http://proxy.ezxlabs.com:39080:ez_k7m9q2x4:***"
    )
    assert PASSWORD not in text_of(result)


@respx.mock
async def test_socks5_is_used_when_the_plan_has_no_http() -> None:
    _, generated = mock_ezproxy(account({"allowProtocols": ["socks5h", "socks5"]}))
    mock_solved()

    async with Client(make_server()) as client:
        structured(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        )

    assert json.loads(generated.calls.last.request.content)["protocol"] == "socks5"


@pytest.mark.parametrize(
    ("subscription", "credential", "code", "message"),
    [
        ({"effectiveStatus": "exhausted"}, {}, "INSUFFICIENT_BALANCE", "used up its traffic"),
        ({"effectiveStatus": "expired"}, {}, "NOT_ALLOWED", "has expired"),
        ({"effectiveStatus": "disabled"}, {}, "NOT_ALLOWED", "frozen"),
        ({}, {"status": "disabled"}, "NOT_ALLOWED", "credential is disabled"),
        ({}, {"expiresAt": 1_000}, "NOT_ALLOWED", "credential expired at"),
        (
            {},
            {"trafficLimitBytes": "100", "consumedBytes": "100"},
            "INSUFFICIENT_BALANCE",
            "traffic limit",
        ),
        ({"allowProtocols": ["socks5h"]}, {}, "NOT_ALLOWED", "only allows socks5h"),
    ],
)
@respx.mock
async def test_unusable_credentials_are_refused_before_anything_is_sent(
    subscription: dict[str, Any], credential: dict[str, Any], code: str, message: str
) -> None:
    _, generated = mock_ezproxy(account(subscription, credential))
    created = mock_solved()

    async with Client(make_server()) as client:
        error = error_of(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        )

    assert error["code"] == code
    assert message in error["message"]
    assert not generated.called
    assert not created.called


@respx.mock
async def test_unknown_credential_is_reported() -> None:
    mock_ezproxy()

    async with Client(make_server()) as client:
        error = error_of(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "99999"})
        )

    assert error["code"] == "NOT_FOUND"
    assert "proxy_list_subscriptions" in error["message"]


@respx.mock
async def test_whitelists_only_warn() -> None:
    whitelists = {"sourceIpWhitelist": ["203.0.113.10"], "targetDomainWhitelist": ["example.com"]}
    mock_ezproxy(account(credential=whitelists))
    mock_solved()

    async with Client(make_server()) as client:
        result = structured(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        )

    messages = [warning["message"] for warning in result["warnings"]]
    assert any("source IP whitelist" in message for message in messages)
    assert any("target domain whitelist" in message for message in messages)


@respx.mock
async def test_ip_bound_results_keep_the_full_string_in_the_file(tmp_path: Path) -> None:
    listed, _ = mock_ezproxy()
    mock_solved({"cf_clearance": "clearance", "user_agent": "UA"})
    arguments = {
        "task_type": "CloudFlare5STask",
        "params": {"websiteURL": "https://example.com/"},
        "ezproxy_credential_id": "30001",
    }
    target = tmp_path / "result.json"

    async with Client(make_server()) as client:
        refused = error_of(await client.call_tool("solve_task", arguments))
        assert not listed.called
        result = await client.call_tool("solve_task", {**arguments, "result_file": str(target)})

    assert refused["code"] == "INVALID_PARAMS"
    assert "result_file" in refused["message"]
    assert PASSWORD not in text_of(result)
    assert structured(result)["proxy"]["connection"] == MASKED
    assert "result_file" in structured(result)["proxy"]["note"]
    saved = json.loads(target.read_text(encoding="utf-8"))
    assert saved["proxy"]["connection"] == STICKY
    assert saved["solution"]["cf_clearance"] == "clearance"


@respx.mock
async def test_create_task_hands_out_only_the_masked_proxy() -> None:
    mock_ezproxy()
    created = mock_solved()

    async with Client(make_server()) as client:
        result = await client.call_tool("create_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        ip_bound = error_of(
            await client.call_tool(
                "create_task",
                {
                    "task_type": "CloudFlare5STask",
                    "params": {"websiteURL": "https://example.com/"},
                    "ezproxy_credential_id": "30001",
                },
            )
        )

    assert sent_task(created)["proxy"] == STICKY
    assert structured(result)["proxy"]["connection"] == MASKED
    assert PASSWORD not in text_of(result)
    assert "solve_task" in ip_bound["message"]


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        (
            {**SOLVE, "params": {**RECAPTCHA, "proxy": "http://u:p@1.2.3.4:80"}},
            "only one of",
        ),
        ({**SOLVE, "use_default_proxy": True}, "only one of"),
        (
            {
                "task_type": "AkamaiWEBTaskProxyless",
                "params": {"pageUrl": "https://a.com/", "v3Url": "https://a.com/x", "ua": "UA"},
            },
            "does not take a proxy",
        ),
    ],
)
@respx.mock
async def test_conflicting_or_impossible_requests_are_refused(
    arguments: dict[str, Any], message: str
) -> None:
    listed, _ = mock_ezproxy()

    async with Client(make_server()) as client:
        error = error_of(
            await client.call_tool("solve_task", {**arguments, "ezproxy_credential_id": "30001"})
        )

    assert error["code"] == "INVALID_PARAMS"
    assert message in error["message"]
    assert not listed.called


async def test_session_options_need_an_ezproxy_proxy() -> None:
    async with Client(make_server()) as client:
        error = error_of(await client.call_tool("solve_task", {**SOLVE, "ezproxy_country": "us"}))

    assert error["code"] == "INVALID_PARAMS"
    assert "only apply to a proxy from EzProxy" in error["message"]


@respx.mock
async def test_default_credential_from_the_environment() -> None:
    mock_ezproxy()
    created = mock_solved()

    async with Client(make_server(EZXLABS_MCP_EZPROXY_CREDENTIAL="30001")) as client:
        structured(await client.call_tool("solve_task", {**SOLVE, "use_default_proxy": True}))

    assert sent_task(created)["proxy"] == STICKY


async def test_missing_ezproxy_key_is_explained() -> None:
    settings = Settings.from_env({"EZCAPSOLVER_API_KEY": "test-key"})
    async with Client(build_server(settings)) as client:
        error = error_of(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        )

    assert error["code"] == "NOT_CONFIGURED"
    assert "EZPROXY_API_KEY" in error["message"]


@respx.mock
async def test_subscription_list_is_reused_briefly() -> None:
    listed, generated = mock_ezproxy()
    mock_solved()

    async with Client(make_server()) as client:
        for _ in range(2):
            structured(
                await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
            )

    assert listed.call_count == 1
    assert generated.call_count == 2


@respx.mock
async def test_a_refusal_is_checked_again_on_a_fresh_list() -> None:
    listed, _ = mock_ezproxy()
    listed.side_effect = [
        httpx.Response(200, json=account(credential={"status": "disabled"})),
        httpx.Response(200, json=account()),
    ]
    mock_solved()

    async with Client(make_server()) as client:
        refused = error_of(
            await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})
        )
        solved = await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})

    assert "disabled" in refused["message"]
    assert structured(solved)["status"] == "ready"
    assert listed.call_count == 2


@respx.mock
async def test_task_failure_names_the_proxy_without_its_password() -> None:
    mock_ezproxy()
    respx.post(f"{ASYNC_API}/createTask").mock(
        return_value=httpx.Response(200, json={"errorId": 0, "taskId": "t-9"})
    )
    respx.post(f"{ASYNC_API}/getTaskResult").mock(
        return_value=httpx.Response(
            200,
            json={
                "errorId": 1,
                "status": "error",
                "errorCode": "ERROR_PROXY_CONNECT_REFUSED",
                "errorDescription": f"cannot connect via {STICKY} ({PASSWORD})",
            },
        )
    )

    async with Client(make_server()) as client:
        result = await client.call_tool("solve_task", {**SOLVE, "ezproxy_credential_id": "30001"})

    assert PASSWORD not in text_of(result)
    error = error_of(result)
    assert error["task_id"] == "t-9"
    assert error["ezproxy"]["credential_id"] == "30001"
    assert error["ezproxy"]["connection"] == MASKED
    assert "proxy_list_subscriptions" in error["ezproxy"]["hint"]
