import json
import stat
from pathlib import Path
from typing import Any

import httpx
import respx
from ezcapsolver.config import PollingConfig
from mcp import Client

from ezxlabs_mcp.runtime import Runtime
from ezxlabs_mcp.server import build_server
from ezxlabs_mcp.settings import Settings

from .helpers import ASYNC_API, SYNC_API, error_of, structured, text_of

PROXY = "http://alice:hunter2@proxy.example.com:8080"
RECAPTCHA = {"websiteURL": "https://example.com/login", "websiteKey": "site-key"}
TOKEN = "03AFcWeA" + "x" * 400


def make_runtime(**env: str) -> Runtime:
    settings = Settings.from_env({"EZCAPSOLVER_API_KEY": "test-key", **env})
    return Runtime(settings, polling=PollingConfig(interval=0.001, max_attempts=3))


def default_server() -> Any:
    runtime = make_runtime(EZXLABS_MCP_PROXY=PROXY)
    return build_server(runtime.settings, runtime)


def ok(body: dict[str, Any], status: int = 200) -> httpx.Response:
    return httpx.Response(status, json={"errorId": 0, **body})


def failed(code: str, status: int = 500, **body: Any) -> httpx.Response:
    return httpx.Response(status, json={"errorId": 1, "errorCode": code, **body})


@respx.mock
async def test_polled_task_is_solved_with_progress() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-1"}))
        respx.post(f"{ASYNC_API}/getTaskResult").mock(
            side_effect=[
                ok({"status": "processing"}),
                ok(
                    {
                        "status": "ready",
                        "solution": {"gRecaptchaResponse": TOKEN, "user_agent": "UA"},
                    }
                ),
            ]
        )
        received: list[float] = []

        async def on_progress(progress: float, total: float | None, message: str | None) -> None:
            received.append(progress)

        result = structured(
            await client.call_tool(
                "solve_task",
                {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA},
                progress_callback=on_progress,
            )
        )

        assert result["status"] == "ready"
        assert result["task_id"] == "t-1"
        assert result["solution"]["gRecaptchaResponse"] == TOKEN
        assert result["binding_requirements"]["same_user_agent"] is True
        assert result["page_acceptance"] == "unknown"
        assert received == [1, 2]
        sent = json.loads(create.calls.last.request.content)
        assert sent["clientKey"] == "test-key"
        assert sent["task"] == {
            **RECAPTCHA,
            "type": "ReCaptchaV2TaskProxyless",
            "isInvisible": False,
        }


@respx.mock
async def test_sync_task_uses_the_sync_endpoint() -> None:
    async with Client(default_server()) as client:
        sync = respx.post(f"{SYNC_API}/createSyncTask").mock(
            return_value=ok({"taskId": "s-1", "status": "ready", "solution": {"type": "multi"}})
        )

        result = structured(
            await client.call_tool(
                "solve_task",
                {
                    "task_type": "ReCaptchaV2Classification",
                    "params": {"image": "aGVsbG8=", "question": "/m/0k4j"},
                },
            )
        )

        assert sync.called
        assert result["task_id"] == "s-1"
        assert result["solution"] == {"type": "multi"}


@respx.mock
async def test_invalid_params_send_nothing() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "x"}))

        result = await client.call_tool(
            "solve_task", {"task_type": "ReCaptchaV2TaskProxyless", "params": {"websiteUrl": "x"}}
        )

        error = error_of(result)
        assert error["code"] == "INVALID_PARAMS"
        assert {issue["field"] for issue in error["issues"]} >= {"websiteURL", "websiteKey"}
        assert not create.called


@respx.mock
async def test_unknown_task_type_is_rejected_before_sending() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask")

        error = error_of(await client.call_tool("solve_task", {"task_type": "Nope", "params": {}}))

        assert error["code"] == "UNKNOWN_TASK_TYPE"
        assert not create.called


@respx.mock
async def test_authentication_error_pauses_paid_tools_until_balance_succeeds() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask").mock(
            side_effect=[failed("ERROR_KEY_DOES_NOT_EXIST"), ok({"taskId": "t-9"})]
        )
        respx.post(f"{ASYNC_API}/getBalance").mock(return_value=ok({"balance": 12.5}))
        respx.post(f"{ASYNC_API}/getTaskResult").mock(
            return_value=ok({"status": "ready", "solution": {"gRecaptchaResponse": "t"}})
        )
        args = {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}

        first = error_of(await client.call_tool("solve_task", args))
        second = error_of(await client.call_tool("solve_task", args))
        balance = structured(await client.call_tool("get_balance", {}))
        third = structured(await client.call_tool("solve_task", args))

        assert first["code"] == "AUTH_FAILED"
        assert second["code"] == "AUTH_FAILED"
        assert "paused" in second["message"]
        assert create.call_count == 2
        assert balance == {"balance": 12.5}
        assert third["status"] == "ready"


@respx.mock
async def test_worker_failure_is_reported_with_the_task_id() -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-2"}))
        respx.post(f"{ASYNC_API}/getTaskResult").mock(
            return_value=httpx.Response(
                200, json={"errorId": 1, "status": "error", "errorCode": "ERROR_CAPTCHA_UNSOLVABLE"}
            )
        )

        error = error_of(
            await client.call_tool(
                "solve_task", {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}
            )
        )

        assert error["code"] == "TASK_FAILED"
        assert error["task_id"] == "t-2"


@respx.mock
async def test_rate_limited_polls_continue() -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-3"}))
        respx.post(f"{ASYNC_API}/getTaskResult").mock(
            side_effect=[
                failed("ERROR_REQUEST_LIMIT", status=429),
                ok({"status": "ready", "solution": {"gRecaptchaResponse": "tok"}}),
            ]
        )

        result = structured(
            await client.call_tool(
                "solve_task", {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}
            )
        )

        assert result["solution"] == {"gRecaptchaResponse": "tok"}


@respx.mock
async def test_exhausted_wait_returns_the_task_id_for_recovery() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-4"}))
        results = respx.post(f"{ASYNC_API}/getTaskResult").mock(
            return_value=ok({"status": "processing"})
        )

        error = error_of(
            await client.call_tool(
                "solve_task", {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}
            )
        )
        assert error["code"] == "TIMEOUT"
        assert error["task_id"] == "t-4"

        results.mock(
            return_value=ok({"status": "ready", "solution": {"gRecaptchaResponse": "late"}})
        )
        recovered = structured(
            await client.call_tool(
                "get_task_result", {"task_id": "t-4", "task_type": "ReCaptchaV2TaskProxyless"}
            )
        )
        assert recovered["solution"] == {"gRecaptchaResponse": "late"}
        assert recovered["binding_requirements"]["same_user_agent"] is True
        assert create.call_count == 1


@respx.mock
async def test_get_task_result_reports_processing_without_error() -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/getTaskResult").mock(return_value=ok({"status": "processing"}))

        result = structured(await client.call_tool("get_task_result", {"task_id": "t-5"}))

        assert result["status"] == "processing"


@respx.mock
async def test_expired_task_is_not_found() -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/getTaskResult").mock(return_value=failed("ERROR_TASK_NOT_EXIST"))

        error = error_of(await client.call_tool("get_task_result", {"task_id": "old"}))

        assert error["code"] == "NOT_FOUND"
        assert "5 minutes" in error["message"]


@respx.mock
async def test_result_file_keeps_long_tokens_out_of_the_chat(tmp_path: Path) -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-6"}))
        respx.post(f"{ASYNC_API}/getTaskResult").mock(
            return_value=ok({"status": "ready", "solution": {"gRecaptchaResponse": TOKEN}})
        )
        target = tmp_path / "result.json"

        result = await client.call_tool(
            "solve_task",
            {
                "task_type": "ReCaptchaV2TaskProxyless",
                "params": RECAPTCHA,
                "result_file": str(target),
            },
        )

        output = structured(result)
        assert output["result_file"] == str(target)
        assert TOKEN not in text_of(result)
        saved = json.loads(target.read_text(encoding="utf-8"))
        assert saved["solution"]["gRecaptchaResponse"] == TOKEN
        assert stat.S_IMODE(target.stat().st_mode) == 0o600


@respx.mock
async def test_existing_result_file_is_refused_before_submitting(tmp_path: Path) -> None:
    target = tmp_path / "result.json"
    target.write_text("{}", encoding="utf-8")
    create = respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-7"}))

    async with Client(default_server()) as client:
        error = error_of(
            await client.call_tool(
                "solve_task",
                {
                    "task_type": "ReCaptchaV2TaskProxyless",
                    "params": RECAPTCHA,
                    "result_file": str(target),
                },
            )
        )

    assert error["code"] == "INVALID_PARAMS"
    assert "already exists" in error["message"]
    assert not create.called
    assert target.read_text(encoding="utf-8") == "{}"


@respx.mock
async def test_failed_result_file_write_keeps_the_task_id(tmp_path: Path) -> None:
    # A file where the result's directory should be: the early check passes, the write fails.
    blocker = tmp_path / "taken"
    blocker.write_text("", encoding="utf-8")
    respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-8"}))
    respx.post(f"{ASYNC_API}/getTaskResult").mock(
        return_value=ok({"status": "ready", "solution": {"gRecaptchaResponse": TOKEN}})
    )

    async with Client(default_server()) as client:
        result = await client.call_tool(
            "solve_task",
            {
                "task_type": "ReCaptchaV2TaskProxyless",
                "params": RECAPTCHA,
                "result_file": str(blocker / "result.json"),
            },
        )

    error = error_of(result)
    assert error["task_id"] == "t-8"
    assert error["retryable"] is True
    assert "get_task_result" in error["message"]
    assert TOKEN not in text_of(result)


@respx.mock
async def test_default_proxy_is_sent_but_never_shown() -> None:
    async with Client(default_server()) as client:
        create = respx.post(f"{ASYNC_API}/createTask").mock(
            return_value=failed(
                "ERROR_REQUEST_PARAMETERS",
                status=400,
                errorDescription=f"proxy {PROXY} is not reachable",
            )
        )

        result = await client.call_tool(
            "solve_task",
            {
                "task_type": "CloudFlare5STask",
                "params": {"websiteURL": "https://example.com/"},
                "use_default_proxy": True,
            },
        )

        assert json.loads(create.calls.last.request.content)["task"]["proxy"] == PROXY
        assert error_of(result)["code"] == "INVALID_PARAMS"
        assert "hunter2" not in text_of(result)


@respx.mock
async def test_create_task_returns_the_task_id() -> None:
    async with Client(default_server()) as client:
        respx.post(f"{ASYNC_API}/createTask").mock(return_value=ok({"taskId": "t-7"}))

        result = structured(
            await client.call_tool(
                "create_task",
                {
                    "task_type": "HCaptcha",
                    "params": {
                        "websiteURL": "https://example.com/",
                        "websiteKey": "k",
                        "lang": "en",
                        "invisible": False,
                    },
                },
            )
        )

        assert result == {
            "task_id": "t-7",
            "task_type": "HCaptcha",
            "status": "processing",
            "next": result["next"],
        }


async def test_create_task_rejects_sync_types() -> None:
    async with Client(default_server()) as client:
        error = error_of(
            await client.call_tool(
                "create_task", {"task_type": "TlsTask", "params": {"tls_type": "chrome"}}
            )
        )

        assert error["code"] == "INVALID_PARAMS"
        assert "solve_task" in error["message"]


async def test_tools_explain_how_to_configure_a_missing_key() -> None:
    settings = Settings.from_env({})
    async with Client(build_server(settings)) as connected:
        error = error_of(await connected.call_tool("get_balance", {}))

    assert error["code"] == "NOT_CONFIGURED"
    assert "EZCAPSOLVER_API_KEY" in error["message"]
    assert "never ask for the key in the chat" in error["message"]


@respx.mock
async def test_task_limit_stops_a_retry_loop() -> None:
    runtime = make_runtime(EZXLABS_MCP_MAX_TASKS="1")
    respx.post(f"{ASYNC_API}/createTask").mock(return_value=failed("ERROR_INTERNAL_SERVER_ERROR"))
    args = {"task_type": "ReCaptchaV2TaskProxyless", "params": RECAPTCHA}

    async with Client(build_server(runtime.settings, runtime)) as connected:
        first = error_of(await connected.call_tool("solve_task", args))
        second = error_of(await connected.call_tool("solve_task", args))

    assert first["code"] == "UPSTREAM_UNAVAILABLE"
    assert second["code"] == "LIMIT_REACHED"


async def test_explain_error() -> None:
    async with Client(default_server()) as client:
        known = structured(await client.call_tool("explain_error", {"code": "ERROR_ZERO_BALANCE"}))
        unknown = structured(await client.call_tool("explain_error", {"code": "ERROR_UNSOLVABLE"}))

        assert known["documented"] is True
        assert known["meanings"][0]["ban_risk"] is True
        assert unknown["documented"] is False
        assert unknown["meanings"][0]["category"] == "TASK_FAILED"


@respx.mock
async def test_unlisted_type_is_sent_as_is_and_falls_back_to_sync() -> None:
    create = respx.post(f"{ASYNC_API}/createTask").mock(
        side_effect=[ok({"taskId": "u-1"}), failed("ERROR_TASK_TYPE_NOT_ALLOWED")]
    )
    respx.post(f"{ASYNC_API}/getTaskResult").mock(
        return_value=ok({"status": "ready", "solution": {"token": "polled"}})
    )
    respx.post(f"{SYNC_API}/createSyncTask").mock(
        return_value=ok({"taskId": "u-2", "status": "ready", "solution": {"token": "sync"}})
    )
    args = {"task_type": "BrandNewTask", "params": {"websiteURL": "https://a.com/", "x": 1},
            "allow_unlisted_type": True}  # fmt: skip

    async with Client(default_server()) as client:
        polled = structured(await client.call_tool("solve_task", args))
        synced = structured(await client.call_tool("solve_task", args))

    assert polled["solution"] == {"token": "polled"}
    assert polled["binding_requirements"] is None
    assert synced["solution"] == {"token": "sync"}
    sent = json.loads(create.calls[0].request.content)["task"]
    assert sent == {"type": "BrandNewTask", "websiteURL": "https://a.com/", "x": 1}


@respx.mock
async def test_get_task_result_waits_when_asked() -> None:
    results = respx.post(f"{ASYNC_API}/getTaskResult").mock(
        side_effect=[
            ok({"status": "processing"}),
            ok({"status": "ready", "solution": {"gRecaptchaResponse": "w"}}),
        ]
    )

    async with Client(default_server()) as client:
        output = structured(
            await client.call_tool("get_task_result", {"task_id": "t-8", "wait_seconds": 5})
        )

    assert output["status"] == "ready"
    assert output["solution"] == {"gRecaptchaResponse": "w"}
    assert results.call_count == 2
