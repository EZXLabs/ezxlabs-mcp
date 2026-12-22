import json
from typing import Any

from ezcapsolver.errors import (
    ApiError,
    PollingExhaustedError,
    TransportError,
    WaitInterruptedError,
)
from mcp.server.mcpserver.exceptions import ToolError

from ezxlabs_mcp.errors import (
    error_reference,
    explain_code,
    from_ezproxy_error,
    from_sdk_error,
    suggest_codes,
)


def payload(error: ToolError) -> dict[str, Any]:
    data: dict[str, dict[str, Any]] = json.loads(str(error))
    return data["error"]


def test_documented_code_uses_its_category_and_advice() -> None:
    exc = ApiError(
        error_code="ERROR_ZERO_BALANCE",
        error_description="Balance is insufficient",
        request_id="req-1",
        http_status=500,
    )

    error = payload(from_sdk_error(exc))

    assert error["code"] == "INSUFFICIENT_BALANCE"
    assert error["provider_code"] == "ERROR_ZERO_BALANCE"
    assert error["request_id"] == "req-1"
    assert error["retryable"] is False
    assert "top up" in error["message"]


def test_field_errors_are_passed_through() -> None:
    exc = ApiError(
        error_code="ERROR_REQUEST_PARAMETERS",
        errors={"task.websiteKey": "Must not be blank"},
        http_status=400,
    )

    error = payload(from_sdk_error(exc))

    assert error["code"] == "INVALID_PARAMS"
    assert error["field_errors"] == {"task.websiteKey": "Must not be blank"}


def test_worker_verdict_is_a_task_failure() -> None:
    exc = ApiError(error_code="ERROR_CAPTCHA_UNSOLVABLE", http_status=200, task_id="t-1")

    error = payload(from_sdk_error(exc))

    assert error["code"] == "TASK_FAILED"
    assert error["task_id"] == "t-1"
    assert "not charged" in error["message"]


def test_unknown_code_on_an_error_status_is_an_upstream_problem() -> None:
    error = payload(from_sdk_error(ApiError(error_code="ERROR_SOMETHING_NEW", http_status=502)))

    assert error["code"] == "UPSTREAM_UNAVAILABLE"
    assert error["provider_code"] == "ERROR_SOMETHING_NEW"


def test_waiting_failures_keep_the_task_id() -> None:
    exhausted = PollingExhaustedError(task_id="t-2", attempts=50, interval=3.0)
    interrupted = WaitInterruptedError(
        task_id="t-3", request_id=None, cause=TransportError("connection reset")
    )

    for exc, task_id in ((exhausted, "t-2"), (interrupted, "t-3")):
        error = payload(from_sdk_error(exc))
        assert error["code"] == "TIMEOUT"
        assert error["task_id"] == task_id
        assert "get_task_result" in error["message"]


def test_transport_error_while_creating_warns_about_duplicates() -> None:
    error = payload(from_sdk_error(TransportError("timed out")))

    assert error["code"] == "UPSTREAM_UNAVAILABLE"
    assert error["retryable"] is True
    assert "duplicate" in error["message"]


def test_secrets_are_masked_in_messages() -> None:
    exc = ApiError(
        error_code="ERROR_REQUEST_PROXY_MISSING",
        error_description="proxy http://u:pw@1.2.3.4:80 rejected for KEY-9",
        http_status=500,
    )

    message = payload(from_sdk_error(exc, secrets=("KEY-9",)))["message"]

    assert "pw@" not in message
    assert "KEY-9" not in message


def test_reference_covers_every_category_used() -> None:
    reference = error_reference()
    allowed = {
        "INVALID_PARAMS",
        "UNKNOWN_TASK_TYPE",
        "NOT_CONFIGURED",
        "AUTH_FAILED",
        "INSUFFICIENT_BALANCE",
        "NOT_ALLOWED",
        "RATE_LIMITED",
        "LIMIT_REACHED",
        "TASK_FAILED",
        "TIMEOUT",
        "PROXY_ERROR",
        "NOT_FOUND",
        "UPSTREAM_UNAVAILABLE",
        "INTERNAL",
    }
    allowed.add("CONFLICT")
    for section in ("captcha", "ezproxy", "ezproxy_connection", "mcp"):
        for code, entry in reference[section].items():
            assert entry["category"] in allowed, code
            assert entry["next_steps"], code
    assert len(reference["captcha"]) == 21


def test_ban_risk_matches_the_authentication_codes() -> None:
    risky = {code for code, entry in error_reference()["captcha"].items() if entry["ban_risk"]}

    assert risky == {"ERROR_KEY_DOES_NOT_EXIST", "ERROR_KEY_NOT_AVAILABLE", "ERROR_ZERO_BALANCE"}


def test_explain_code_and_suggestions() -> None:
    meanings = explain_code(" error_zero_balance ")

    assert [meaning["api"] for meaning in meanings] == ["captcha"]
    assert explain_code("ERROR_NOPE") == []
    assert "ERROR_ZERO_BALANCE" in suggest_codes("ERROR_ZERO_BALANSE")  # spellchecker:disable-line


def test_codes_shared_by_both_apis_have_both_meanings() -> None:
    apis = [meaning["api"] for meaning in explain_code("ERROR_REQUEST_PARAMETERS")]

    assert apis == ["captcha", "ezproxy"]


def test_ezproxy_errors_use_their_own_table() -> None:
    error = payload(from_ezproxy_error(404, "ERROR_NOT_FOUND", "Not found", request_id="r-1"))

    assert error["code"] == "INTERNAL"
    assert "EZXLABS_MCP_EZPROXY_BASE_URL" in error["message"]
    assert error["request_id"] == "r-1"


def test_unknown_ezproxy_error_is_retryable_only_on_server_errors() -> None:
    server_side = payload(from_ezproxy_error(503, None, "Service Unavailable"))
    client_side = payload(from_ezproxy_error(418, "ERROR_TEAPOT", "teapot"))

    assert server_side["retryable"] is True
    assert client_side["retryable"] is False
