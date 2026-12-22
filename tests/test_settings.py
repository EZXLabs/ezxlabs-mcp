import logging

import pytest

from ezxlabs_mcp.settings import EZPROXY_BASE_URL, Settings, SettingsError

PROXY_KEY = "p" * 38


def test_defaults_without_any_variable() -> None:
    settings = Settings.from_env({})

    assert settings.api_key is None
    assert settings.app_id is None
    assert settings.ezproxy_api_key is None
    assert settings.tool_groups == {"core", "knowledge"}
    assert (settings.max_tasks, settings.max_tasks_per_minute, settings.max_concurrency) == (
        100,
        20,
        4,
    )
    assert settings.docs_lang == "en"
    assert settings.log_level == "WARNING"
    assert settings.ezproxy_base_url == EZPROXY_BASE_URL


def test_blank_values_count_as_unset() -> None:
    settings = Settings.from_env({"EZCAPSOLVER_API_KEY": "   ", "EZXLABS_MCP_MAX_TASKS": ""})

    assert settings.api_key is None
    assert settings.max_tasks == 100


def test_users_app_id_is_read() -> None:
    assert Settings.from_env({"EZCAPSOLVER_APP_ID": " 1234 "}).app_id == 1234


def test_proxy_group_is_added_when_ezproxy_key_is_set() -> None:
    settings = Settings.from_env({"EZPROXY_API_KEY": PROXY_KEY})

    assert settings.tool_groups == {"core", "knowledge", "proxy"}


def test_explicit_tool_groups_are_used_as_given() -> None:
    settings = Settings.from_env(
        {"EZXLABS_MCP_TOOLS": " Knowledge ,core", "EZPROXY_API_KEY": PROXY_KEY}
    )

    assert settings.tool_groups == {"core", "knowledge"}


def test_unknown_tool_group_is_rejected() -> None:
    with pytest.raises(SettingsError, match="unknown groups"):
        Settings.from_env({"EZXLABS_MCP_TOOLS": "core,page"})


def test_proxy_group_without_key_only_warns(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        settings = Settings.from_env({"EZXLABS_MCP_TOOLS": "proxy"})

    assert settings.tool_groups == {"proxy"}
    assert "EZPROXY_API_KEY" in caplog.text


@pytest.mark.parametrize(
    ("name", "value", "message"),
    [
        ("EZCAPSOLVER_APP_ID", "app-1", "must be an integer"),
        ("EZCAPSOLVER_APP_ID", "0", "at least 1"),
        ("EZXLABS_MCP_MAX_TASKS", "ten", "must be an integer"),
        ("EZXLABS_MCP_MAX_TASKS_PER_MINUTE", "-1", "at least 0"),
        ("EZXLABS_MCP_MAX_CONCURRENCY", "0", "at least 1"),
        ("EZXLABS_MCP_DOCS_LANG", "fr", "must be one of"),
        ("EZXLABS_MCP_LOG_LEVEL", "verbose", "must be one of"),
    ],
)
def test_invalid_values_are_rejected(name: str, value: str, message: str) -> None:
    with pytest.raises(SettingsError, match=message):
        Settings.from_env({name: value})


def test_choices_are_case_insensitive() -> None:
    settings = Settings.from_env({"EZXLABS_MCP_DOCS_LANG": "ZH", "EZXLABS_MCP_LOG_LEVEL": "debug"})

    assert settings.docs_lang == "zh"
    assert settings.log_level == "DEBUG"


def test_zero_disables_task_limits() -> None:
    settings = Settings.from_env(
        {"EZXLABS_MCP_MAX_TASKS": "0", "EZXLABS_MCP_MAX_TASKS_PER_MINUTE": "0"}
    )

    assert (settings.max_tasks, settings.max_tasks_per_minute) == (0, 0)


def test_captcha_key_reused_as_ezproxy_key_is_rejected() -> None:
    with pytest.raises(SettingsError, match="separate key"):
        Settings.from_env({"EZCAPSOLVER_API_KEY": PROXY_KEY, "EZPROXY_API_KEY": PROXY_KEY})


def test_default_ezproxy_credential_is_read() -> None:
    settings = Settings.from_env(
        {"EZPROXY_API_KEY": PROXY_KEY, "EZXLABS_MCP_EZPROXY_CREDENTIAL": " 30001 "}
    )

    assert settings.ezproxy_credential == "30001"


@pytest.mark.parametrize(
    ("env", "message"),
    [
        (
            {
                "EZPROXY_API_KEY": PROXY_KEY,
                "EZXLABS_MCP_PROXY": "http://user:pass@proxy.example.com:8080",
                "EZXLABS_MCP_EZPROXY_CREDENTIAL": "30001",
            },
            "not both",
        ),
        ({"EZXLABS_MCP_EZPROXY_CREDENTIAL": "30001"}, "needs EZPROXY_API_KEY"),
    ],
)
def test_default_ezproxy_credential_is_checked(env: dict[str, str], message: str) -> None:
    with pytest.raises(SettingsError, match=message):
        Settings.from_env(env)


def test_odd_ezproxy_key_length_only_warns(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.WARNING):
        settings = Settings.from_env({"EZPROXY_API_KEY": "short"})

    assert settings.ezproxy_api_key == "short"
    assert "38" in caplog.text


def test_repr_masks_keys_and_proxy() -> None:
    settings = Settings.from_env(
        {
            "EZCAPSOLVER_API_KEY": "captcha-secret",
            "EZPROXY_API_KEY": PROXY_KEY,
            "EZXLABS_MCP_PROXY": "http://user:pass@proxy.example.com:8080",
        }
    )

    text = repr(settings)
    assert "captcha-secret" not in text
    assert PROXY_KEY not in text
    assert "pass@" not in text
    assert text.count("'***'") == 3
