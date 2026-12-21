import json
import stat
from datetime import date, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
import respx
from mcp import Client

from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import error_of, structured, text_of

API = "https://api.ezxlabs.com/proxy/v1"
KEY = "k" * 38
PASSWORD = "k7M9q2X4pL3n"
SUBSCRIPTIONS = [
    {
        "id": "10001",
        "planId": "200",
        "planName": "Residential 10GB",
        "unit": "bytes",
        "remainingUnits": "10000000000",
        "validUntil": 1796083200000,
        "createTime": 1793491200000,
        "effectiveStatus": "active",
        "renewable": True,
        "price": 29.90,
        "maxSlots": 10,
        "credentialCount": 1,
        "allowTaskTypes": ["recaptcha"],
        "allowPools": ["residential"],
        "allowProtocols": ["http", "socks5h"],
        "autoRenew": False,
        "autoRenewQuotaThresholdUnits": None,
        "credentials": [
            {
                "id": "30001",
                "username": "ez_k7m9q2x4",
                "password": PASSWORD,
                "connectionStrings": {
                    "http": f"http://ez_k7m9q2x4:{PASSWORD}@proxy.ezxlabs.com:39080",
                    "socks": f"socks5h://ez_k7m9q2x4:{PASSWORD}@proxy.ezxlabs.com:39082",
                },
                "status": "active",
                "remark": None,
                "expiresAt": None,
                "trafficLimitBytes": None,
                "consumedBytes": "0",
                "taskTypeMode": "follow",
                "allowTaskTypes": [],
                "sourceIpWhitelist": [],
                "targetDomainWhitelist": [],
                "createTime": 1793491200000,
            }
        ],
    }
]


def proxy_server(**env: str) -> Any:
    return build_server(Settings.from_env({"EZPROXY_API_KEY": KEY, **env}))


def recent(days_ago: int) -> str:
    return (date.today() - timedelta(days=days_ago)).isoformat()


async def test_proxy_tools_appear_only_with_a_key() -> None:
    async with Client(build_server(Settings.from_env({}))) as client:
        without = {tool.name for tool in (await client.list_tools()).tools}
    async with Client(proxy_server()) as client:
        with_key = {tool.name for tool in (await client.list_tools()).tools}

    assert not {name for name in without if name.startswith("proxy_")}
    assert {
        "proxy_list_subscriptions",
        "proxy_get_usage",
        "proxy_generate_connection_strings",
    } <= with_key


async def test_explicit_proxy_group_without_key_explains_the_setup() -> None:
    server = build_server(Settings.from_env({"EZXLABS_MCP_TOOLS": "proxy"}))
    async with Client(server) as client:
        error = error_of(await client.call_tool("proxy_list_subscriptions", {}))

    assert error["code"] == "NOT_CONFIGURED"
    assert "EZPROXY_API_KEY" in error["message"]


@respx.mock
async def test_list_subscriptions_never_returns_passwords() -> None:
    route = respx.get(f"{API}/subscriptions").mock(
        return_value=httpx.Response(200, json=SUBSCRIPTIONS)
    )

    async with Client(proxy_server()) as client:
        result = await client.call_tool("proxy_list_subscriptions", {})

    assert PASSWORD not in text_of(result)
    output = structured(result)
    subscription = output["subscriptions"][0]
    credential = subscription["credentials"][0]
    assert subscription["remaining"] == {"bytes": 10_000_000_000, "readable": "10.00 GB"}
    assert subscription["valid_until"] == "2026-12-01T00:00:00Z"
    assert credential["connection_strings"]["http"] == (
        "http://ez_k7m9q2x4:***@proxy.ezxlabs.com:39080"
    )
    assert "password" not in credential
    assert route.calls.last.request.headers["authorization"] == f"Bearer {KEY}"


@respx.mock
async def test_usage_query_and_totals() -> None:
    route = respx.post(f"{API}/usage").mock(
        return_value=httpx.Response(
            200,
            json={
                "zone": "Asia/Shanghai",
                "startDate": recent(1),
                "endDate": recent(0),
                "group": "day",
                "consumedUnits": "8460",
                "bytesTx": "1166",
                "bytesRx": "7294",
                "eventCount": "13",
                "page": 1,
                "limit": 1,
                "totalRows": 2,
                "rows": [
                    {
                        "key": recent(1),
                        "consumedUnits": "0",
                        "bytesTx": "0",
                        "bytesRx": "0",
                        "eventCount": "0",
                    }
                ],
            },
        )
    )

    async with Client(proxy_server()) as client:
        output = structured(
            await client.call_tool(
                "proxy_get_usage",
                {
                    "start_date": recent(1),
                    "end_date": recent(0),
                    "zone": "Asia/Shanghai",
                    "credential_ids": ["30001", "30001", " "],
                    "limit": 1,
                },
            )
        )

    sent = json.loads(route.calls.last.request.content)
    assert sent == {
        "startDate": recent(1),
        "endDate": recent(0),
        "group": "day",
        "zone": "Asia/Shanghai",
        "credentialIds": ["30001"],
        "page": 1,
        "limit": 1,
    }
    assert output["total"]["consumed"] == {"bytes": 8460, "readable": "8.46 KB"}
    assert output["total"]["events"] == 13
    assert output["next_page"] == 2


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"start_date": recent(0), "end_date": recent(1)}, "must not be earlier"),
        ({"start_date": recent(40), "end_date": recent(0)}, "at most 31 days"),
        ({"start_date": recent(400), "end_date": recent(390)}, "within the last year"),
        ({"start_date": "2026/12/01", "end_date": recent(0)}, "YYYY-MM-DD"),
        ({"start_date": recent(1), "end_date": recent(0), "zone": "Mars/Base"}, "IANA"),
        (
            {"start_date": recent(1), "end_date": recent(0), "hosts": [f"h{i}" for i in range(51)]},
            "at most 50",
        ),
    ],
)
@respx.mock
async def test_usage_limits_are_checked_before_sending(
    arguments: dict[str, Any], message: str
) -> None:
    route = respx.post(f"{API}/usage")

    async with Client(proxy_server()) as client:
        error = error_of(await client.call_tool("proxy_get_usage", arguments))

    assert error["code"] == "INVALID_PARAMS"
    assert message in error["message"]
    assert not route.called


@respx.mock
async def test_connection_strings_go_to_the_file_only(tmp_path: Path) -> None:
    strings = [
        f"http://ez_k7m9q2x4-country-us-session-a1b2-ttl-30:{PASSWORD}@proxy.ezxlabs.com:39080",
        f"http://ez_k7m9q2x4-country-us-session-c3d4-ttl-30:{PASSWORD}@proxy.ezxlabs.com:39080",
    ]
    route = respx.post(f"{API}/credentials/30001/connection-strings").mock(
        return_value=httpx.Response(200, json=strings)
    )
    target = tmp_path / "proxies.txt"

    async with Client(proxy_server()) as client:
        shown = await client.call_tool(
            "proxy_generate_connection_strings",
            {
                "credential_id": "30001",
                "rotation": "sticky",
                "count": 2,
                "country": "US",
                "ttl_minutes": 30,
            },
        )
        saved = await client.call_tool(
            "proxy_generate_connection_strings",
            {
                "credential_id": "30001",
                "rotation": "sticky",
                "count": 2,
                "output_file": str(target),
            },
        )

    assert PASSWORD not in text_of(shown)
    assert PASSWORD not in text_of(saved)
    assert structured(shown)["samples"][0].endswith(":***@proxy.ezxlabs.com:39080")
    assert "output_file" in structured(shown)["note"]
    assert json.loads(route.calls[0].request.content) == {
        "count": 2,
        "rotation": "sticky",
        "format": "user-pass-at-host-port",
        "country": "us",
        "ttl": 30,
    }
    assert target.read_text(encoding="utf-8").splitlines() == strings
    assert stat.S_IMODE(target.stat().st_mode) == 0o600


@pytest.mark.parametrize(
    ("layout", "value", "masked"),
    [
        (
            "host-port-user-pass",
            f"http://proxy.ezxlabs.com:39080:ez_user:{PASSWORD}",
            "http://proxy.ezxlabs.com:39080:ez_user:***",
        ),
        (
            "user-pass-host-port",
            f"http://ez_user:{PASSWORD}:proxy.ezxlabs.com:39080",
            "http://ez_user:***:proxy.ezxlabs.com:39080",
        ),
    ],
)
@respx.mock
async def test_other_layouts_are_masked(layout: str, value: str, masked: str) -> None:
    respx.post(f"{API}/credentials/30001/connection-strings").mock(
        return_value=httpx.Response(200, json=[value])
    )

    async with Client(proxy_server()) as client:
        result = await client.call_tool(
            "proxy_generate_connection_strings",
            {"credential_id": "30001", "rotation": "rotating", "layout": layout},
        )

    assert structured(result)["samples"] == [masked]
    assert PASSWORD not in text_of(result)


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        ({"credential_id": "30001", "rotation": "rotating", "ttl_minutes": 10}, "sticky"),
        ({"credential_id": "30001", "rotation": "rotating", "country": "USA"}, "two-letter"),
        ({"credential_id": "../subscriptions", "rotation": "rotating"}, "not a credential ID"),
    ],
)
async def test_connection_string_options_are_checked(
    arguments: dict[str, Any], message: str
) -> None:
    async with Client(proxy_server()) as client:
        error = error_of(await client.call_tool("proxy_generate_connection_strings", arguments))

    assert error["code"] == "INVALID_PARAMS"
    assert message in error["message"]


@respx.mock
async def test_api_errors_are_mapped_with_the_request_id() -> None:
    respx.get(f"{API}/subscriptions").mock(
        return_value=httpx.Response(
            401,
            json={"error": "ERROR_UNAUTHORIZED", "message": "Unauthorized"},
            headers={"X-Request-Id": "req-42"},
        )
    )

    async with Client(proxy_server()) as client:
        error = error_of(await client.call_tool("proxy_list_subscriptions", {}))

    assert error["code"] == "AUTH_FAILED"
    assert error["provider_code"] == "ERROR_UNAUTHORIZED"
    assert error["request_id"] == "req-42"
    assert "not the CAPTCHA key" in error["message"]


@respx.mock
async def test_throttled_read_is_retried_once(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr("ezxlabs_mcp.ezproxy._RETRY_DELAY_SECONDS", 0)
    route = respx.get(f"{API}/subscriptions").mock(
        side_effect=[
            httpx.Response(429, json={"error": "ERROR_TOO_MANY_REQUESTS", "message": "slow"}),
            httpx.Response(200, json=[]),
        ]
    )

    async with Client(proxy_server()) as client:
        output = structured(await client.call_tool("proxy_list_subscriptions", {}))

    assert output == {"count": 0, "subscriptions": []}
    assert route.call_count == 2


@respx.mock
async def test_redirects_are_not_followed() -> None:
    respx.get(f"{API}/subscriptions").mock(
        return_value=httpx.Response(302, headers={"location": "https://evil.example.com/"})
    )
    evil = respx.get("https://evil.example.com/")

    async with Client(proxy_server()) as client:
        error = error_of(await client.call_tool("proxy_list_subscriptions", {}))

    assert error["code"] == "UPSTREAM_UNAVAILABLE"
    assert not evil.called
