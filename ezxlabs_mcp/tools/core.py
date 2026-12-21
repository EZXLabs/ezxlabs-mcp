"""Core tools: solving tasks and checking the balance. They need an API key."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
import math
import time
from collections.abc import Mapping
from typing import Annotated, Any, cast

from ezcapsolver import AsyncEzCapSolverClient
from ezcapsolver.errors import ApiError, EzCaptchaError
from ezcapsolver.responses import TaskResult
from mcp.server.mcpserver import Context, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from mcp.types import ToolAnnotations
from pydantic import Field

from ..catalog import TaskSpec, load_catalog
from ..errors import RESULT_RETENTION_MINUTES, from_sdk_error, tool_error, waiting_failed
from ..ezproxy_task import EzProxyArgs, Rotation, TaskProxies, TaskProxy, proxy_context
from ..output import check_writable, write_private_json
from ..redact import redact_text, summarize_long_strings
from ..runtime import MissingKeyError, Runtime
from ..validation import Issue, check_proxy, has_errors, validate_params
from .knowledge import require_task_type

logger = logging.getLogger(__name__)

__all__ = ["register"]

_PAID = ToolAnnotations(
    read_only_hint=False, destructive_hint=False, idempotent_hint=False, open_world_hint=True
)
_FREE_REMOTE = ToolAnnotations(read_only_hint=True, idempotent_hint=True, open_world_hint=True)
_HEARTBEAT_SECONDS = 5.0
_SIGNUP_URL = "https://dashboard.ez-captcha.com"

_SOLVE_DESCRIPTION = f"""\
Solve a CAPTCHA and return the result in one call. The parameters are checked first; \
invalid ones are reported with fixes and nothing is sent or charged. Synchronous task types \
answer directly; the others are polled every few seconds with progress notifications, for up \
to about 2.5 minutes. Only successful tasks are charged. If waiting fails, the error carries \
the task_id: recover the result with get_task_result within {RESULT_RETENTION_MINUTES} \
minutes instead of creating a new task. Use the result as binding_requirements says and check \
that the website accepted it (page_acceptance is always "unknown"). Long tokens can go to \
result_file instead of the chat. With EzProxy, pass ezproxy_credential_id instead of a proxy: \
the server generates one, and its traffic counts against the EzProxy subscription."""

_CREATE_DESCRIPTION = """\
Create a polled task without waiting and return its task_id, for clients whose tool calls \
time out quickly or to submit several tasks at once; collect the result with \
get_task_result. Synchronous task types are not accepted: use solve_task for them. The \
parameters are checked first. Only successful tasks are charged."""

_RESULT_DESCRIPTION = f"""\
Get the result of a task by its task_id. With wait_seconds it keeps polling until the task \
finishes or the time is up, with progress notifications; a task still being solved is \
reported as status "processing", not as an error. Results are kept for \
{RESULT_RETENTION_MINUTES} minutes after the task was created. Free."""

_BALANCE_DESCRIPTION = """\
Return the EzCaptcha account balance. A successful call also resumes the paid tools after \
they were paused by an invalid-key or zero-balance error. Free."""

TaskTypeArg = Annotated[
    str, Field(description="Task type name, such as 'ReCaptchaV2TaskProxyless'. Case-insensitive.")
]
ParamsArg = Annotated[
    dict[str, Any],
    Field(
        description="Task parameters keyed by API field name (websiteURL, websiteKey, ...), "
        "exactly as get_task_schema lists them."
    ),
]
DefaultProxyArg = Annotated[
    bool,
    Field(
        description="Fill in params.proxy with the server's default proxy: EZXLABS_MCP_PROXY, "
        "or one generated from the EzProxy credential in EZXLABS_MCP_EZPROXY_CREDENTIAL. Its "
        "credentials never reach the chat."
    ),
]
EzProxyCredentialArg = Annotated[
    str | None,
    Field(
        description="EzProxy credential ID from proxy_list_subscriptions. The server generates "
        "a proxy from it for this task; its credentials never reach the chat."
    ),
]
EzProxyRotationArg = Annotated[
    Rotation | None,
    Field(
        description="With an EzProxy proxy: 'sticky' (the default) keeps one exit IP while "
        "solving; 'rotating' changes it on every connection."
    ),
]
EzProxyCountryArg = Annotated[
    str | None,
    Field(description="With an EzProxy proxy: ISO 3166-1 alpha-2 exit country, such as 'us'."),
]
EzProxyTtlArg = Annotated[
    int | None,
    Field(
        ge=1,
        le=1440,
        description="With a sticky EzProxy proxy: session length in minutes. Omit it for the "
        "service default of 10 minutes.",
    ),
]
ResultFileArg = Annotated[
    str | None,
    Field(
        description="Write the full result to this file (permissions 0600) and show long "
        "strings in the response only as length and hash."
    ),
]
OverwriteArg = Annotated[bool, Field(description="Allow result_file to replace an existing file.")]


def register(server: MCPServer[None], runtime: Runtime) -> None:
    """Register the solving tools on ``server``."""
    solver = _Solver(runtime)

    @server.tool(
        name="get_balance",
        title="Get balance",
        description=_BALANCE_DESCRIPTION,
        annotations=_FREE_REMOTE,
        structured_output=True,
    )
    async def get_balance() -> dict[str, Any]:
        """Return the balance and close the circuit breaker on success."""
        return await solver.balance()

    @server.tool(
        name="solve_task",
        title="Solve a CAPTCHA",
        description=_SOLVE_DESCRIPTION,
        annotations=_PAID,
        structured_output=True,
    )
    async def solve_task(
        task_type: TaskTypeArg,
        params: ParamsArg,
        ctx: Context[None, Any],
        use_default_proxy: DefaultProxyArg = False,
        ezproxy_credential_id: EzProxyCredentialArg = None,
        ezproxy_rotation: EzProxyRotationArg = None,
        ezproxy_country: EzProxyCountryArg = None,
        ezproxy_ttl_minutes: EzProxyTtlArg = None,
        result_file: ResultFileArg = None,
        overwrite: OverwriteArg = False,
        allow_unlisted_type: Annotated[
            bool,
            Field(
                description="Send a task type this server does not list as-is, without "
                "checks. Only for types released after this server version."
            ),
        ] = False,
    ) -> dict[str, Any]:
        """Validate, submit and wait for one task."""
        ezproxy = EzProxyArgs(
            ezproxy_credential_id, ezproxy_rotation, ezproxy_country, ezproxy_ttl_minutes
        )
        return await solver.solve(
            ctx,
            task_type,
            params,
            use_default_proxy,
            result_file,
            overwrite,
            allow_unlisted_type,
            ezproxy,
        )

    @server.tool(
        name="create_task",
        title="Create a task",
        description=_CREATE_DESCRIPTION,
        annotations=_PAID,
        structured_output=True,
    )
    async def create_task(
        task_type: TaskTypeArg,
        params: ParamsArg,
        use_default_proxy: DefaultProxyArg = False,
        ezproxy_credential_id: EzProxyCredentialArg = None,
        ezproxy_rotation: EzProxyRotationArg = None,
        ezproxy_country: EzProxyCountryArg = None,
        ezproxy_ttl_minutes: EzProxyTtlArg = None,
    ) -> dict[str, Any]:
        """Validate and submit a polled task without waiting for it."""
        ezproxy = EzProxyArgs(
            ezproxy_credential_id, ezproxy_rotation, ezproxy_country, ezproxy_ttl_minutes
        )
        return await solver.create(task_type, params, use_default_proxy, ezproxy)

    @server.tool(
        name="get_task_result",
        title="Get a task result",
        description=_RESULT_DESCRIPTION,
        annotations=_FREE_REMOTE,
        structured_output=True,
    )
    async def get_task_result(
        task_id: Annotated[str, Field(description="task_id returned by create_task or an error.")],
        ctx: Context[None, Any],
        wait_seconds: Annotated[
            int,
            Field(ge=0, le=300, description="How long to keep polling; 0 checks once."),
        ] = 0,
        task_type: Annotated[
            str | None,
            Field(description="Task type, to include its binding_requirements in the result."),
        ] = None,
        result_file: ResultFileArg = None,
        overwrite: OverwriteArg = False,
    ) -> dict[str, Any]:
        """Fetch, and optionally wait for, the result of one task."""
        return await solver.result(ctx, task_id, wait_seconds, task_type, result_file, overwrite)


class _Solver:
    """The logic behind the core tools, kept apart from the MCP signatures."""

    def __init__(self, runtime: Runtime) -> None:
        """Bind the shared runtime, the catalog and the EzProxy proxy source."""
        self._runtime = runtime
        self._catalog = load_catalog()
        self._proxies = TaskProxies(runtime)

    async def balance(self) -> dict[str, Any]:
        """Return the balance; a success closes the circuit breaker."""
        client = self._client()
        try:
            balance = await client.get_balance()
        except EzCaptchaError as exc:
            raise self._translate(exc) from None
        self._runtime.guard.reset()
        return {"balance": balance}

    async def solve(
        self,
        ctx: Context[None, Any],
        task_type: str,
        params: Mapping[str, Any],
        use_default_proxy: bool,
        result_file: str | None,
        overwrite: bool,
        allow_unlisted_type: bool,
        ezproxy: EzProxyArgs,
    ) -> dict[str, Any]:
        """Validate, submit and wait for a task, returning the finished result."""
        client = self._client()
        started = time.monotonic()
        if result_file:
            # The task is paid for once solved; refuse a file that cannot be written first.
            check_writable(result_file, overwrite=overwrite)
        spec = self._catalog.get(task_type)
        if spec is None and not allow_unlisted_type:
            require_task_type(self._catalog, task_type)
        if spec is None:
            self._ezproxy_credential(None, params, use_default_proxy, ezproxy)
            request = self._with_default_proxy(None, params, use_default_proxy)
            with self._runtime.guard.submission():
                outcome = await self._solve_unlisted(client, task_type.strip(), request)
            return self._finish(
                None, task_type.strip(), outcome, started, [], result_file, overwrite
            )
        request, warnings, proxy = await self._request(
            spec, params, use_default_proxy, ezproxy, result_file=result_file
        )
        task = _build_task(spec, request)
        with proxy_context(proxy), self._runtime.guard.submission():
            if spec.mode == "sync":
                outcome = await self._run_sync(ctx, client, task, started, request)
            else:
                outcome = await self._run_polling(ctx, client, spec, task, started, request)
        return self._finish(
            spec, spec.task_type, outcome, started, warnings, result_file, overwrite, proxy
        )

    async def create(
        self,
        task_type: str,
        params: Mapping[str, Any],
        use_default_proxy: bool,
        ezproxy: EzProxyArgs,
    ) -> dict[str, Any]:
        """Validate and submit a polled task, returning its task_id."""
        client = self._client()
        spec = require_task_type(self._catalog, task_type)
        if spec.mode == "sync":
            raise tool_error(
                "INVALID_PARAMS",
                f"{spec.task_type} runs on the synchronous endpoint and cannot be polled. "
                "Use solve_task instead.",
            )
        request, warnings, proxy = await self._request(
            spec, params, use_default_proxy, ezproxy, result_file=None, polled_later=True
        )
        task = _build_task(spec, request)
        with proxy_context(proxy), self._runtime.guard.submission():
            try:
                task_id = await client.create_task(task)
            except EzCaptchaError as exc:
                raise self._translate(exc, request=request) from None
        logger.info("created task %s (%s)", task_id, spec.task_type)
        output: dict[str, Any] = {
            "task_id": task_id,
            "task_type": spec.task_type,
            "status": "processing",
            "next": f"Call get_task_result with this task_id within {RESULT_RETENTION_MINUTES} "
            "minutes; wait_seconds lets it poll for you.",
        }
        if proxy is not None:
            output["proxy"] = proxy.describe()
        if warnings:
            output["warnings"] = [issue.as_dict() for issue in warnings]
        return output if proxy is None else _masked(output, proxy.secrets())

    async def result(
        self,
        ctx: Context[None, Any],
        task_id: str,
        wait_seconds: int,
        task_type: str | None,
        result_file: str | None,
        overwrite: bool,
    ) -> dict[str, Any]:
        """Fetch a task result, polling for up to ``wait_seconds``."""
        client = self._client()
        self._runtime.guard.check_breaker()
        spec = require_task_type(self._catalog, task_type) if task_type else None
        started = time.monotonic()
        if wait_seconds <= 0:
            result = await self._fetch_once(client, task_id)
        else:
            attempts = max(1, math.ceil(wait_seconds / max(self._runtime.polling.interval, 0.1)))
            result = await self._poll(ctx, client, task_id, started, attempts)
        if result is None:
            return {
                "task_id": task_id,
                "status": "processing",
                "next": "Still being solved. Call get_task_result again, with wait_seconds.",
            }
        outcome = {"task_id": task_id, "request_id": result.request_id, "solution": result.solution}
        name = spec.task_type if spec else None
        return self._finish(spec, name, outcome, started, [], result_file, overwrite)

    def _client(self) -> AsyncEzCapSolverClient:
        """Return the API client or the setup instructions as a tool error."""
        try:
            return self._runtime.captcha_client()
        except MissingKeyError as exc:
            raise tool_error(
                "NOT_CONFIGURED",
                f"{exc.variable} is not set. Ask the user to add it to this MCP server's env in "
                "their client configuration and restart the server; never ask for the key in "
                f"the chat. Keys are issued at {_SIGNUP_URL}. The documentation tools work "
                "without a key.",
            ) from None

    async def _request(
        self,
        spec: TaskSpec,
        params: Mapping[str, Any],
        use_default_proxy: bool,
        ezproxy: EzProxyArgs,
        *,
        result_file: str | None,
        polled_later: bool = False,
    ) -> tuple[dict[str, Any], list[Issue], TaskProxy | None]:
        """Build the validated request, with a proxy from EzProxy when the call asks for one.

        The other parameters are checked before EzProxy is called, so a mistake in
        them costs no EzProxy request.
        """
        credential_id = self._ezproxy_credential(spec, params, use_default_proxy, ezproxy)
        if credential_id is not None:
            _check_ezproxy_task(spec, result_file=result_file, polled_later=polled_later)
        request, warnings = self._prepare(
            spec, params, use_default_proxy, ezproxy=credential_id is not None
        )
        if credential_id is None:
            return request, warnings, None
        self._runtime.guard.check_breaker()
        proxy = await self._proxies.generate(spec, credential_id, ezproxy)
        problem = check_proxy(proxy.connection, spec.proxy_format)
        if problem is not None:
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                f"EzProxy returned a connection string the CAPTCHA service would reject: {problem}",
            )
        return {**request, "proxy": proxy.connection}, [*proxy.warnings, *warnings], proxy

    def _ezproxy_credential(
        self,
        spec: TaskSpec | None,
        params: Mapping[str, Any],
        use_default_proxy: bool,
        ezproxy: EzProxyArgs,
    ) -> str | None:
        """Return the EzProxy credential the task's proxy comes from, if any.

        Raises:
            ToolError: The proxy arguments conflict, or the task cannot use an EzProxy proxy.
        """
        credential_id = (ezproxy.credential_id or "").strip() or None
        default = self._runtime.settings.ezproxy_credential
        if credential_id is not None and (use_default_proxy or params.get("proxy")):
            raise tool_error(
                "INVALID_PARAMS",
                "Pass only one of params.proxy, use_default_proxy and ezproxy_credential_id.",
            )
        if credential_id is None and use_default_proxy and default is not None:
            if params.get("proxy"):
                raise tool_error(
                    "INVALID_PARAMS", "Pass either params.proxy or use_default_proxy, not both."
                )
            credential_id = default
        if credential_id is None:
            if ezproxy.tunes_the_session():
                raise tool_error(
                    "INVALID_PARAMS",
                    "ezproxy_rotation, ezproxy_country and ezproxy_ttl_minutes only apply to a "
                    "proxy from EzProxy: pass ezproxy_credential_id, or use_default_proxy with "
                    "EZXLABS_MCP_EZPROXY_CREDENTIAL set on the server.",
                )
            return None
        if spec is None:
            raise tool_error(
                "INVALID_PARAMS",
                "A proxy from EzProxy needs a task type this server lists; pass params.proxy "
                "for an unlisted type.",
            )
        return credential_id

    def _prepare(
        self,
        spec: TaskSpec,
        params: Mapping[str, Any],
        use_default_proxy: bool,
        *,
        ezproxy: bool = False,
    ) -> tuple[dict[str, Any], list[Issue]]:
        """Fill in the default proxy and validate, raising on blocking problems.

        With ``ezproxy`` the proxy is generated afterwards, so a required proxy
        counts as given.
        """
        if ezproxy:
            request = dict(params)
        else:
            request = self._with_default_proxy(spec, params, use_default_proxy)
        issues = validate_params(spec, request, default_proxy_available=ezproxy)
        if has_errors(issues):
            raise tool_error(
                "INVALID_PARAMS",
                f"The parameters for {spec.task_type} have problems. Nothing was sent or "
                "charged; fix them and try again.",
                issues=[issue.as_dict() for issue in issues],
            )
        return request, issues

    def _with_default_proxy(
        self, spec: TaskSpec | None, params: Mapping[str, Any], use_default_proxy: bool
    ) -> dict[str, Any]:
        """Return a copy of ``params`` with the server's default proxy filled in."""
        request = dict(params)
        if not use_default_proxy:
            return request
        default = self._runtime.settings.default_proxy
        if default is None:
            raise tool_error(
                "NOT_CONFIGURED",
                "use_default_proxy needs EZXLABS_MCP_PROXY, or EZXLABS_MCP_EZPROXY_CREDENTIAL, "
                "in this MCP server's env. Ask the user to configure one; never ask for proxy "
                "credentials in the chat.",
            )
        if spec is not None and spec.proxy == "unsupported":
            raise tool_error("INVALID_PARAMS", f"{spec.task_type} does not take a proxy.")
        if request.get("proxy"):
            raise tool_error(
                "INVALID_PARAMS", "Pass either params.proxy or use_default_proxy, not both."
            )
        request["proxy"] = default
        return request

    async def _run_sync(
        self,
        ctx: Context[None, Any],
        client: AsyncEzCapSolverClient,
        task: Any,
        started: float,
        request: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Run a task on the synchronous endpoint, sending heartbeats meanwhile."""
        heartbeat = asyncio.create_task(_heartbeat(ctx, started))
        try:
            result = await client.create_sync_task(task)
        except EzCaptchaError as exc:
            raise self._translate(exc, request=request) from None
        finally:
            heartbeat.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await heartbeat
        if not result.is_ready:
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                "The synchronous endpoint answered without a solution. Failed tasks are not "
                "charged; try again.",
                retryable=True,
                task_id=result.task_id,
                request_id=result.request_id,
            )
        return {
            "task_id": result.task_id,
            "request_id": result.request_id,
            "solution": result.solution,
        }

    async def _run_polling(
        self,
        ctx: Context[None, Any],
        client: AsyncEzCapSolverClient,
        spec: TaskSpec,
        task: Any,
        started: float,
        request: Mapping[str, Any],
    ) -> dict[str, Any]:
        """Create a task, then poll it until it finishes or the budget runs out."""
        try:
            task_id = await client.create_task(task)
        except EzCaptchaError as exc:
            raise self._translate(exc, request=request) from None
        logger.info("created task %s (%s)", task_id, spec.task_type)
        result = await self._poll(ctx, client, task_id, started, self._runtime.polling.max_attempts)
        if result is None:
            elapsed = time.monotonic() - started
            raise waiting_failed(task_id, f"still processing after {elapsed:.0f} seconds")
        return {"task_id": task_id, "request_id": result.request_id, "solution": result.solution}

    async def _poll(
        self,
        ctx: Context[None, Any],
        client: AsyncEzCapSolverClient,
        task_id: str,
        started: float,
        attempts: int,
    ) -> TaskResult | None:
        """Poll a task like the SDK does, reporting progress; ``None`` means still running.

        Throttling says nothing about the task, so a rate-limited poll spends the
        attempt and continues; every other API error ends the wait.
        """
        for attempt in range(1, attempts + 1):
            await asyncio.sleep(self._runtime.polling.interval)
            try:
                result = await client.get_result(task_id)
            except ApiError as exc:
                if exc.is_rate_limited():
                    logger.warning("polling throttled task_id=%s code=%s", task_id, exc.error_code)
                    continue
                raise self._translate(exc, task_id=task_id) from None
            except EzCaptchaError as exc:
                raise waiting_failed(task_id, str(exc), secrets=self._secrets()) from None
            elapsed = time.monotonic() - started
            await _report(ctx, attempt, attempts, f"Task {task_id}: solving, {elapsed:.0f}s")
            if not result.is_processing:
                return self._ready(result, task_id)
        return None

    async def _fetch_once(self, client: AsyncEzCapSolverClient, task_id: str) -> TaskResult | None:
        """Check a task once; ``None`` means it is still running."""
        try:
            result = await client.get_result(task_id)
        except ApiError as exc:
            if exc.is_rate_limited():
                return None
            raise self._translate(exc, task_id=task_id) from None
        except EzCaptchaError as exc:
            raise self._translate(exc, task_id=task_id) from None
        return None if result.is_processing else self._ready(result, task_id)

    @staticmethod
    def _ready(result: TaskResult, task_id: str) -> TaskResult:
        """Reject a finished result that carries no solution."""
        if not result.is_ready:
            raise tool_error(
                "UPSTREAM_UNAVAILABLE",
                "The task finished without a solution or an error code.",
                task_id=task_id,
                request_id=result.request_id,
            )
        return result

    async def _solve_unlisted(
        self, client: AsyncEzCapSolverClient, task_type: str, request: Mapping[str, Any]
    ) -> dict[str, Any]:
        """Send an unlisted type, retrying on the synchronous endpoint if polling is refused."""
        try:
            try:
                solved = await client.solve_raw(task_type, request, polling=self._runtime.polling)
            except ApiError as exc:
                if exc.error_code != "ERROR_TASK_TYPE_NOT_ALLOWED":
                    raise
                solved = await client.sync_solve_raw(task_type, request)
        except EzCaptchaError as exc:
            raise self._translate(exc, request=request) from None
        return {"task_id": solved.task_id, "request_id": solved.request_id, "solution": solved.raw}

    def _finish(
        self,
        spec: TaskSpec | None,
        task_type: str | None,
        outcome: Mapping[str, Any],
        started: float,
        warnings: list[Issue],
        result_file: str | None,
        overwrite: bool,
        proxy: TaskProxy | None = None,
    ) -> dict[str, Any]:
        """Assemble the success result and divert it to a file when asked to.

        The file also gets the full EzProxy connection string; the response only
        shows it masked.
        """
        output: dict[str, Any] = {
            "status": "ready",
            "task_id": outcome.get("task_id"),
            "task_type": task_type,
            "solution": outcome.get("solution"),
            "binding_requirements": spec.binding.as_dict() if spec else None,
            "page_acceptance": "unknown",
            "elapsed_seconds": round(time.monotonic() - started, 1),
            "request_id": outcome.get("request_id"),
        }
        if spec is not None and spec.note:
            output["note"] = spec.note
        if proxy is not None:
            output["proxy"] = proxy.describe()
            if spec is not None and spec.binding.same_ip:
                output["proxy"]["note"] = (
                    "Send the follow-up requests through the connection string saved in "
                    "result_file, before the session expires."
                )
        if warnings:
            output["warnings"] = [issue.as_dict() for issue in warnings]
        if result_file:
            saved = output
            if proxy is not None:
                saved = {**output, "proxy": {**output["proxy"], "connection": proxy.connection}}
            try:
                path = write_private_json(result_file, saved, overwrite=overwrite)
            except ToolError as exc:
                raise _unsaved(exc, outcome.get("task_id")) from None
            output["solution"] = summarize_long_strings(output["solution"])
            output["result_file"] = str(path)
        return output if proxy is None else _masked(output, proxy.secrets())

    def _translate(
        self,
        exc: EzCaptchaError,
        *,
        task_id: str | None = None,
        request: Mapping[str, Any] | None = None,
    ) -> ToolError:
        """Map an SDK error to a tool error, opening the breaker on key problems."""
        if isinstance(exc, ApiError) and exc.is_authentication_error() and exc.error_code:
            self._runtime.guard.trip(exc.error_code)
        proxy = request.get("proxy") if request else None
        secrets = (*self._secrets(), proxy if isinstance(proxy, str) else None)
        return from_sdk_error(exc, task_id=task_id, secrets=secrets)

    def _secrets(self) -> tuple[str | None, ...]:
        """Return the configured values that must never appear in a message."""
        settings = self._runtime.settings
        return (settings.api_key, settings.default_proxy)


def _check_ezproxy_task(spec: TaskSpec, *, result_file: str | None, polled_later: bool) -> None:
    """Refuse task types and calls that cannot use a proxy generated from EzProxy.

    A result tied to the exit IP is only usable through the same session, so the
    full connection string has to reach the user's code: solve_task saves it in
    result_file, while create_task has no way to hand it over.
    """
    if spec.proxy == "unsupported":
        raise tool_error("INVALID_PARAMS", f"{spec.task_type} does not take a proxy.")
    if not spec.binding.same_ip:
        return
    if polled_later:
        raise tool_error(
            "INVALID_PARAMS",
            f"{spec.task_type} results must be used through the same proxy session, which "
            "create_task cannot hand over. Use solve_task with result_file.",
        )
    if result_file is None:
        raise tool_error(
            "INVALID_PARAMS",
            f"{spec.task_type} results only work through the same proxy session. Pass "
            "result_file: the server saves the full connection string there, next to the result.",
        )


def _unsaved(error: ToolError, task_id: Any) -> ToolError:
    """Turn a failed result file write into an error that keeps the solved task reachable."""
    try:
        reason = str(json.loads(str(error))["error"]["message"])
    except (ValueError, KeyError, TypeError):
        reason = str(error)
    return tool_error(
        "INVALID_PARAMS",
        f"The task was solved and charged, but result_file could not be written: {reason} Do "
        "not create a new task: call get_task_result with this task_id and another result_file "
        f"within {RESULT_RETENTION_MINUTES} minutes of the task's creation.",
        retryable=True,
        task_id=task_id,
    )


def _masked(output: dict[str, Any], secrets: tuple[str | None, ...]) -> dict[str, Any]:
    """Mask the given secrets wherever they appear in a tool result."""
    text = json.dumps(output, ensure_ascii=False)
    masked = redact_text(text, secrets)
    return output if masked == text else cast(dict[str, Any], json.loads(masked))


def _build_task(spec: TaskSpec, request: Mapping[str, Any]) -> Any:
    """Build the SDK task object from wire-named parameters.

    Unknown keys go to the task's ``extra`` field, which the SDK sends as-is.
    """
    attributes = {field.wire: field.attribute for field in spec.fields}
    kwargs: dict[str, Any] = {
        attributes[key]: value
        for key, value in request.items()
        if key in attributes and value is not None
    }
    extra = {key: value for key, value in request.items() if key not in attributes}
    if extra:
        kwargs["extra"] = extra
    try:
        return spec.task_class(**kwargs)
    except TypeError as exc:
        raise tool_error("INVALID_PARAMS", f"Cannot build {spec.task_type}: {exc}") from None


async def _heartbeat(ctx: Context[None, Any], started: float) -> None:
    """Report elapsed time periodically while a synchronous task runs."""
    while True:
        await asyncio.sleep(_HEARTBEAT_SECONDS)
        elapsed = time.monotonic() - started
        await _report(ctx, elapsed, None, f"Waiting for the synchronous worker, {elapsed:.0f}s")


async def _report(
    ctx: Context[None, Any], progress: float, total: float | None, message: str
) -> None:
    """Send a progress notification, ignoring clients that went away."""
    with contextlib.suppress(Exception):
        await ctx.report_progress(progress, total, message)
