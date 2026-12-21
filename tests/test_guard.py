import json

import pytest
from mcp.server.mcpserver.exceptions import ToolError

from ezxlabs_mcp.guard import Guard


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0

    def __call__(self) -> float:
        return self.now


def guard(**overrides: int) -> tuple[Guard, FakeClock]:
    clock = FakeClock()
    limits = {"max_tasks": 0, "max_tasks_per_minute": 0, "max_concurrency": 4} | overrides
    return Guard(clock=clock, **limits), clock


def error_of(info: pytest.ExceptionInfo[ToolError]) -> dict[str, object]:
    payload: dict[str, dict[str, object]] = json.loads(str(info.value))
    return payload["error"]


def test_total_limit() -> None:
    limited, _ = guard(max_tasks=2)
    for _ in range(2):
        with limited.submission():
            pass

    with pytest.raises(ToolError) as info, limited.submission():
        pass

    assert error_of(info)["code"] == "LIMIT_REACHED"
    assert limited.submitted == 2


def test_per_minute_limit_slides() -> None:
    limited, clock = guard(max_tasks_per_minute=2)
    for _ in range(2):
        with limited.submission():
            pass

    with pytest.raises(ToolError) as info, limited.submission():
        pass
    assert error_of(info)["retryable"] is True

    clock.now += 61
    with limited.submission():
        pass


def test_concurrency_limit_counts_tasks_in_flight() -> None:
    limited, _ = guard(max_concurrency=1)

    with limited.submission():
        with pytest.raises(ToolError) as info, limited.submission():
            pass
        assert "in flight" in str(error_of(info)["message"])

    with limited.submission():
        pass


def test_zero_disables_the_limits() -> None:
    unlimited, _ = guard()
    for _ in range(500):
        with unlimited.submission():
            pass


def test_breaker_blocks_until_reset() -> None:
    breaker, _ = guard()
    breaker.trip("ERROR_ZERO_BALANCE")

    with pytest.raises(ToolError) as info:
        breaker.check_breaker()
    error = error_of(info)
    assert error["code"] == "INSUFFICIENT_BALANCE"
    assert error["provider_code"] == "ERROR_ZERO_BALANCE"
    with pytest.raises(ToolError), breaker.submission():
        pass

    breaker.reset()
    breaker.check_breaker()


def test_breaker_reports_key_errors_as_auth_failed() -> None:
    breaker, _ = guard()
    breaker.trip("ERROR_KEY_DOES_NOT_EXIST")

    with pytest.raises(ToolError) as info:
        breaker.check_breaker()

    assert error_of(info)["code"] == "AUTH_FAILED"


def test_rejected_submission_is_not_counted() -> None:
    limited, _ = guard(max_tasks=1)
    limited.trip("ERROR_KEY_NOT_AVAILABLE")
    with pytest.raises(ToolError), limited.submission():
        pass

    limited.reset()
    with limited.submission():
        pass
    assert limited.submitted == 1
