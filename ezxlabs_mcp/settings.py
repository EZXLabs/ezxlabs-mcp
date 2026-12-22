"""Runtime settings read from environment variables.

Every setting comes from the environment so that MCP clients can configure the
server with a plain ``env`` block. Keys are never accepted any other way: they
must not travel through tool arguments, where the model would see them.
"""

from __future__ import annotations

import logging
import os
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Literal

logger = logging.getLogger(__name__)

__all__ = [
    "AVAILABLE_TOOL_GROUPS",
    "EZPROXY_BASE_URL",
    "Settings",
    "SettingsError",
]

#: Tool groups this release implements.
AVAILABLE_TOOL_GROUPS = frozenset({"core", "knowledge", "proxy"})

#: Production address of the EzProxy management API.
EZPROXY_BASE_URL = "https://api.ezxlabs.com/proxy/v1"

_DEFAULT_GROUPS = ("core", "knowledge")
_LOG_LEVELS = ("DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL")
_EZPROXY_KEY_LENGTH = 38

type DocsLang = Literal["en", "zh"]


class SettingsError(ValueError):
    """A setting is missing, malformed or contradicts another one."""


@dataclass(frozen=True, slots=True)
class Settings:
    """Validated server settings.

    Attributes:
        api_key: EzCaptcha client key. ``None`` keeps the paid tools disabled.
        app_id: The user's developer appId, sent with tasks instead of the server's own.
        ezproxy_api_key: EzProxy management API key. ``None`` hides the proxy tools.
        tool_groups: Tool groups to register.
        max_tasks: Maximum tasks created per process; ``0`` means unlimited.
        max_tasks_per_minute: Maximum tasks created per minute; ``0`` means unlimited.
        max_concurrency: Maximum tasks in flight at the same time.
        default_proxy: Proxy filled in when a tool asks for the default proxy.
        ezproxy_credential: EzProxy credential ID the default proxy is generated from,
            instead of ``default_proxy``.
        docs_lang: Default language for documentation pages.
        log_level: Level for the stderr log.
        async_base_url: Override for the asynchronous API endpoint.
        sync_base_url: Override for the synchronous API endpoint.
        ezproxy_base_url: Base URL of the EzProxy management API.
    """

    api_key: str | None = None
    app_id: int | None = None
    ezproxy_api_key: str | None = None
    tool_groups: frozenset[str] = frozenset(_DEFAULT_GROUPS)
    max_tasks: int = 100
    max_tasks_per_minute: int = 20
    max_concurrency: int = 4
    default_proxy: str | None = None
    ezproxy_credential: str | None = None
    docs_lang: DocsLang = "en"
    log_level: str = "WARNING"
    async_base_url: str | None = None
    sync_base_url: str | None = None
    ezproxy_base_url: str = EZPROXY_BASE_URL

    @classmethod
    def from_env(cls, env: Mapping[str, str] | None = None) -> Settings:
        """Build settings from environment variables.

        Args:
            env: Mapping to read instead of ``os.environ``; used by tests.

        Returns:
            The validated settings.

        Raises:
            SettingsError: A variable has an invalid value.
        """
        source = os.environ if env is None else env
        api_key = _text(source, "EZCAPSOLVER_API_KEY")
        ezproxy_api_key = _text(source, "EZPROXY_API_KEY")
        _check_ezproxy_key(ezproxy_api_key, api_key)
        default_proxy = _text(source, "EZXLABS_MCP_PROXY")
        ezproxy_credential = _text(source, "EZXLABS_MCP_EZPROXY_CREDENTIAL")
        _check_default_proxy(default_proxy, ezproxy_credential, ezproxy_api_key)
        return cls(
            api_key=api_key,
            app_id=_optional_integer(source, "EZCAPSOLVER_APP_ID", minimum=1),
            ezproxy_api_key=ezproxy_api_key,
            tool_groups=_tool_groups(source, ezproxy_enabled=ezproxy_api_key is not None),
            max_tasks=_integer(source, "EZXLABS_MCP_MAX_TASKS", 100, minimum=0),
            max_tasks_per_minute=_integer(
                source, "EZXLABS_MCP_MAX_TASKS_PER_MINUTE", 20, minimum=0
            ),
            max_concurrency=_integer(source, "EZXLABS_MCP_MAX_CONCURRENCY", 4, minimum=1),
            default_proxy=default_proxy,
            ezproxy_credential=ezproxy_credential,
            docs_lang=_choice(source, "EZXLABS_MCP_DOCS_LANG", ("en", "zh"), "en"),
            log_level=_choice(source, "EZXLABS_MCP_LOG_LEVEL", _LOG_LEVELS, "WARNING"),
            async_base_url=_text(source, "EZXLABS_MCP_ASYNC_BASE_URL"),
            sync_base_url=_text(source, "EZXLABS_MCP_SYNC_BASE_URL"),
            ezproxy_base_url=_text(source, "EZXLABS_MCP_EZPROXY_BASE_URL") or EZPROXY_BASE_URL,
        )

    def __repr__(self) -> str:
        """Render the settings with both keys and the proxy masked."""
        return (
            f"Settings(api_key={_mask(self.api_key)}, app_id={self.app_id!r}, "
            f"ezproxy_api_key={_mask(self.ezproxy_api_key)}, "
            f"tool_groups={sorted(self.tool_groups)!r}, max_tasks={self.max_tasks}, "
            f"max_tasks_per_minute={self.max_tasks_per_minute}, "
            f"max_concurrency={self.max_concurrency}, default_proxy={_mask(self.default_proxy)}, "
            f"ezproxy_credential={self.ezproxy_credential!r}, "
            f"docs_lang={self.docs_lang!r}, log_level={self.log_level!r})"
        )


def _text(env: Mapping[str, str], name: str) -> str | None:
    """Read a variable, treating an empty or blank value as unset."""
    value = env.get(name, "").strip()
    return value or None


def _integer(env: Mapping[str, str], name: str, default: int, *, minimum: int) -> int:
    """Read a non-negative integer variable."""
    value = _optional_integer(env, name, minimum=minimum)
    return default if value is None else value


def _optional_integer(env: Mapping[str, str], name: str, *, minimum: int) -> int | None:
    """Read an integer variable, returning ``None`` when it is unset."""
    raw = _text(env, name)
    if raw is None:
        return None
    try:
        value = int(raw)
    except ValueError:
        raise SettingsError(f"{name} must be an integer, got {raw!r}") from None
    if value < minimum:
        raise SettingsError(f"{name} must be at least {minimum}, got {value}")
    return value


def _choice[T: str](env: Mapping[str, str], name: str, choices: tuple[T, ...], default: T) -> T:
    """Read a variable restricted to a fixed set of values, case-insensitively."""
    raw = _text(env, name)
    if raw is None:
        return default
    for choice in choices:
        if raw.lower() == choice.lower():
            return choice
    raise SettingsError(f"{name} must be one of {', '.join(choices)}, got {raw!r}")


def _tool_groups(env: Mapping[str, str], *, ezproxy_enabled: bool) -> frozenset[str]:
    """Resolve the tool groups, adding ``proxy`` by default when EzProxy is configured."""
    raw = _text(env, "EZXLABS_MCP_TOOLS")
    if raw is None:
        groups: set[str] = set(_DEFAULT_GROUPS)
        if ezproxy_enabled:
            groups.add("proxy")
        return frozenset(groups)
    requested = {part.strip().lower() for part in raw.split(",") if part.strip()}
    unknown = requested - AVAILABLE_TOOL_GROUPS
    if unknown:
        raise SettingsError(
            f"EZXLABS_MCP_TOOLS has unknown groups {sorted(unknown)}; "
            f"available: {sorted(AVAILABLE_TOOL_GROUPS)}"
        )
    if "proxy" in requested and not ezproxy_enabled:
        logger.warning("tool group 'proxy' needs EZPROXY_API_KEY; its tools stay unavailable")
    return frozenset(requested)


def _check_ezproxy_key(ezproxy_key: str | None, captcha_key: str | None) -> None:
    """Reject a captcha key reused as the EzProxy key and warn on an odd length."""
    if ezproxy_key is None:
        return
    if ezproxy_key == captcha_key:
        raise SettingsError(
            "EZPROXY_API_KEY is the same as EZCAPSOLVER_API_KEY; the EzProxy management key "
            "is a separate key from the EzProxy console"
        )
    if len(ezproxy_key) != _EZPROXY_KEY_LENGTH:
        logger.warning(
            "EZPROXY_API_KEY is %d characters long; EzProxy keys are %d",
            len(ezproxy_key),
            _EZPROXY_KEY_LENGTH,
        )


def _check_default_proxy(
    proxy: str | None, ezproxy_credential: str | None, ezproxy_key: str | None
) -> None:
    """Allow one source for the default proxy, and an EzProxy one only with an EzProxy key."""
    if ezproxy_credential is None:
        return
    if proxy is not None:
        raise SettingsError(
            "Set either EZXLABS_MCP_PROXY or EZXLABS_MCP_EZPROXY_CREDENTIAL, not both"
        )
    if ezproxy_key is None:
        raise SettingsError("EZXLABS_MCP_EZPROXY_CREDENTIAL needs EZPROXY_API_KEY")


def _mask(secret: str | None) -> str:
    """Return a placeholder that shows whether a secret is set without revealing it."""
    return "None" if secret is None else "'***'"
