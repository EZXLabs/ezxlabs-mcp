/**
 * Core tools: solving tasks and checking the balance. They need an API key.
 *
 * @module
 */

import { setTimeout as delay } from "node:timers/promises";
import type { McpServer } from "@modelcontextprotocol/server";
import {
  ApiError,
  type EzCapSolverClient,
  EzCaptchaError,
  type Task,
  type TaskResult,
} from "ezcapsolver-js";
import * as z from "zod";
import { type Catalog, loadCatalog, type TaskSpec } from "../catalog.ts";
import {
  fromSdkError,
  RESULT_RETENTION_MINUTES,
  ToolError,
  toolError,
  waitingFailed,
} from "../errors.ts";
import {
  type EzProxyArgs,
  TaskProxies,
  type TaskProxy,
  tunesTheSession,
  withProxyContext,
} from "../ezproxy-task.ts";
import { getLogger } from "../logging.ts";
import { checkWritable, writePrivateJson } from "../output.ts";
import { pythonFixed, pythonTruthy } from "../python.ts";
import { redactSecrets, summarizeLongStrings } from "../redact.ts";
import { MissingKeyError, type Runtime } from "../runtime.ts";
import { checkProxy, hasErrors, type Issue, validateParams } from "../validation.ts";
import {
  defineTool,
  PAID,
  READ_ONLY_WEB,
  reportProgress,
  type ToolContext,
  type ToolResult,
  WRITES_FILE,
} from "./define.ts";
import { requireTaskType, TASK_TYPE_PARAM } from "./knowledge.ts";

const logger = getLogger("ezxlabs_mcp.tools.core");

const HEARTBEAT_SECONDS = 5;
const SIGNUP_URL = "https://dashboard.ez-captcha.com";

const SOLVE_DESCRIPTION =
  "Solve a CAPTCHA and return the result in one call. The parameters are checked first; " +
  "invalid ones are reported with fixes and nothing is sent or charged. Synchronous task types " +
  "answer directly; the others are polled every few seconds with progress notifications, for up " +
  "to about 2.5 minutes. Only successful tasks are charged. If waiting fails, the error carries " +
  `the task_id: recover the result with get_task_result within ${RESULT_RETENTION_MINUTES} ` +
  "minutes instead of creating a new task. Use the result as binding_requirements says and check " +
  'that the website accepted it (page_acceptance is always "unknown"). Long tokens can go to ' +
  "result_file instead of the chat. With EzProxy, pass ezproxy_credential_id instead of a proxy: " +
  "the server generates one, and its traffic counts against the EzProxy subscription.";

const CREATE_DESCRIPTION =
  "Create a polled task without waiting and return its task_id, for clients whose tool calls " +
  "time out quickly or to submit several tasks at once; collect the result with " +
  "get_task_result. Synchronous task types are not accepted: use solve_task for them. The " +
  "parameters are checked first. Only successful tasks are charged.";

const RESULT_DESCRIPTION =
  "Get the result of a task by its task_id. With wait_seconds it keeps polling until the task " +
  "finishes or the time is up, with progress notifications; a task still being solved is " +
  `reported as status "processing", not as an error. Results are kept for ` +
  `${RESULT_RETENTION_MINUTES} minutes after the task was created. Free.`;

const BALANCE_DESCRIPTION =
  "Return the EzCaptcha account balance. A successful call also resumes the paid tools after " +
  "they were paused by an invalid-key or zero-balance error. Free.";

const PARAMS = z
  .record(z.string(), z.unknown())
  .describe(
    "Task parameters keyed by API field name (websiteURL, websiteKey, ...), exactly as " +
      "get_task_schema lists them.",
  );
const DEFAULT_PROXY = z
  .boolean()
  .default(false)
  .describe(
    "Fill in params.proxy with the server's default proxy: EZXLABS_MCP_PROXY, or one generated " +
      "from the EzProxy credential in EZXLABS_MCP_EZPROXY_CREDENTIAL. Its credentials never " +
      "reach the chat.",
  );
const EZPROXY_CREDENTIAL = z
  .string()
  .nullable()
  .default(null)
  .describe(
    "EzProxy credential ID from proxy_list_subscriptions. The server generates a proxy from it " +
      "for this task; its credentials never reach the chat.",
  );
const EZPROXY_ROTATION = z
  .enum(["sticky", "rotating"])
  .nullable()
  .default(null)
  .describe(
    "With an EzProxy proxy: 'sticky' (the default) keeps one exit IP while solving; " +
      "'rotating' changes it on every connection.",
  );
const EZPROXY_COUNTRY = z
  .string()
  .nullable()
  .default(null)
  .describe("With an EzProxy proxy: ISO 3166-1 alpha-2 exit country, such as 'us'.");
const EZPROXY_TTL = z
  .int()
  .min(1)
  .max(1440)
  .nullable()
  .default(null)
  .describe(
    "With a sticky EzProxy proxy: session length in minutes. Omit it for the service default " +
      "of 10 minutes.",
  );
const RESULT_FILE = z
  .string()
  .nullable()
  .default(null)
  .describe(
    "Write the full result to this file (permissions 0600) and show long strings in the " +
      "response only as length and hash. The file has to be inside the server's output folder, " +
      "where a relative path starts.",
  );
const OVERWRITE = z
  .boolean()
  .default(false)
  .describe("Allow result_file to replace an existing file.");

/** Arguments shared by solve_task and create_task. */
interface SubmitArgs {
  task_type: string;
  params: Record<string, unknown>;
  use_default_proxy: boolean;
  ezproxy_credential_id: string | null;
  ezproxy_rotation: "sticky" | "rotating" | null;
  ezproxy_country: string | null;
  ezproxy_ttl_minutes: number | null;
}

/** The result of a finished task, before it is assembled for the tool result. */
interface Outcome {
  task_id: string | null;
  request_id: string | null;
  solution: unknown;
}

/** Register the solving tools on `server`. */
export function registerCoreTools(server: McpServer, runtime: Runtime): void {
  const solver = new Solver(runtime);

  defineTool(
    server,
    {
      name: "get_balance",
      title: "Get balance",
      description: BALANCE_DESCRIPTION,
      annotations: READ_ONLY_WEB,
      params: {},
    },
    () => solver.balance(),
  );

  defineTool(
    server,
    {
      name: "solve_task",
      title: "Solve a CAPTCHA",
      description: SOLVE_DESCRIPTION,
      annotations: WRITES_FILE,
      params: {
        task_type: TASK_TYPE_PARAM,
        params: PARAMS,
        use_default_proxy: DEFAULT_PROXY,
        ezproxy_credential_id: EZPROXY_CREDENTIAL,
        ezproxy_rotation: EZPROXY_ROTATION,
        ezproxy_country: EZPROXY_COUNTRY,
        ezproxy_ttl_minutes: EZPROXY_TTL,
        result_file: RESULT_FILE,
        overwrite: OVERWRITE,
        allow_unlisted_type: z
          .boolean()
          .default(false)
          .describe(
            "Send a task type this server does not list as-is, without checks. Only for types " +
              "released after this server version.",
          ),
      },
    },
    (args, ctx) => solver.solve(ctx, args),
  );

  defineTool(
    server,
    {
      name: "create_task",
      title: "Create a task",
      description: CREATE_DESCRIPTION,
      annotations: PAID,
      params: {
        task_type: TASK_TYPE_PARAM,
        params: PARAMS,
        use_default_proxy: DEFAULT_PROXY,
        ezproxy_credential_id: EZPROXY_CREDENTIAL,
        ezproxy_rotation: EZPROXY_ROTATION,
        ezproxy_country: EZPROXY_COUNTRY,
        ezproxy_ttl_minutes: EZPROXY_TTL,
      },
    },
    (args) => solver.create(args),
  );

  defineTool(
    server,
    {
      name: "get_task_result",
      title: "Get a task result",
      description: RESULT_DESCRIPTION,
      annotations: WRITES_FILE,
      params: {
        task_id: z.string().describe("task_id returned by create_task or an error."),
        wait_seconds: z
          .int()
          .min(0)
          .max(300)
          .default(0)
          .describe("How long to keep polling; 0 checks once."),
        task_type: z
          .string()
          .nullable()
          .default(null)
          .describe("Task type, to include its binding_requirements in the result."),
        result_file: RESULT_FILE,
        overwrite: OVERWRITE,
      },
    },
    (args, ctx) => solver.result(ctx, args),
  );
}

/** The logic behind the core tools, kept apart from the MCP signatures. */
class Solver {
  readonly #runtime: Runtime;
  readonly #catalog: Catalog;
  readonly #proxies: TaskProxies;

  /** Bind the shared runtime, the catalog and the EzProxy proxy source. */
  constructor(runtime: Runtime) {
    this.#runtime = runtime;
    this.#catalog = loadCatalog();
    this.#proxies = new TaskProxies(runtime);
  }

  /** Return the balance; a success closes the circuit breaker. */
  async balance(): Promise<ToolResult> {
    const client = this.#client();
    let balance: number;
    try {
      balance = await client.getBalance();
    } catch (error) {
      throw this.#translate(error);
    }
    this.#runtime.guard.reset();
    return { balance };
  }

  /** Validate, submit and wait for a task, returning the finished result. */
  async solve(
    ctx: ToolContext,
    args: SubmitArgs & {
      result_file: string | null;
      overwrite: boolean;
      allow_unlisted_type: boolean;
    },
  ): Promise<ToolResult> {
    const client = this.#client();
    const started = now();
    if (args.result_file) {
      // The task is paid for once solved; refuse a file that cannot be written first.
      checkWritable(this.#runtime.settings.outputDir, args.result_file, args.overwrite);
    }
    const ezproxy = ezproxyArgs(args);
    const spec = this.#catalog.get(args.task_type);
    if (spec === undefined && !args.allow_unlisted_type)
      requireTaskType(this.#catalog, args.task_type);
    if (spec === undefined) {
      this.#ezproxyCredential(undefined, args.params, args.use_default_proxy, ezproxy);
      const request = this.#withDefaultProxy(undefined, args.params, args.use_default_proxy);
      const taskType = args.task_type.trim();
      const outcome = await this.#runtime.guard.submission(() =>
        this.#solveUnlisted(client, taskType, request, ctx.mcpReq.signal),
      );
      return this.#finish(
        undefined,
        taskType,
        outcome,
        started,
        [],
        args.result_file,
        args.overwrite,
      );
    }
    const [request, warnings, proxy] = await this.#request(
      spec,
      args.params,
      args.use_default_proxy,
      ezproxy,
      args.result_file,
      false,
    );
    // The call may have been cancelled while EzProxy generated the proxy.
    ctx.mcpReq.signal.throwIfAborted();
    const task = buildTask(spec, request);
    const outcome = await withProxyContext(proxy, () =>
      this.#runtime.guard.submission(() =>
        spec.mode === "sync"
          ? this.#runSync(ctx, client, task, started, request)
          : this.#runPolling(ctx, client, spec, task, started, request),
      ),
    );
    return this.#finish(
      spec,
      spec.taskType,
      outcome,
      started,
      warnings,
      args.result_file,
      args.overwrite,
      proxy,
    );
  }

  /** Validate and submit a polled task, returning its task_id. */
  async create(args: SubmitArgs): Promise<ToolResult> {
    const client = this.#client();
    const spec = requireTaskType(this.#catalog, args.task_type);
    if (spec.mode === "sync") {
      throw toolError(
        "INVALID_PARAMS",
        `${spec.taskType} runs on the synchronous endpoint and cannot be polled. ` +
          "Use solve_task instead.",
      );
    }
    const [request, warnings, proxy] = await this.#request(
      spec,
      args.params,
      args.use_default_proxy,
      ezproxyArgs(args),
      null,
      true,
    );
    const task = buildTask(spec, request);
    const taskId = await withProxyContext(proxy, () =>
      this.#runtime.guard.submission(async () => {
        try {
          return await client.createTask(task);
        } catch (error) {
          throw this.#translate(error, { request });
        }
      }),
    );
    logger.info(`created task ${taskId} (${spec.taskType})`);
    const output: ToolResult = {
      task_id: taskId,
      task_type: spec.taskType,
      status: "processing",
      next:
        `Call get_task_result with this task_id within ${RESULT_RETENTION_MINUTES} ` +
        "minutes; wait_seconds lets it poll for you.",
    };
    if (proxy !== undefined) output["proxy"] = proxy.describe();
    if (warnings.length > 0) output["warnings"] = warnings;
    return proxy === undefined ? output : masked(output, proxy.secrets());
  }

  /** Fetch a task result, polling for up to `wait_seconds`. */
  async result(
    ctx: ToolContext,
    args: {
      task_id: string;
      wait_seconds: number;
      task_type: string | null;
      result_file: string | null;
      overwrite: boolean;
    },
  ): Promise<ToolResult> {
    const client = this.#client();
    this.#runtime.guard.checkBreaker();
    const spec = args.task_type ? requireTaskType(this.#catalog, args.task_type) : undefined;
    const started = now();
    let result: TaskResult | undefined;
    if (args.wait_seconds <= 0) {
      result = await this.#fetchOnce(client, args.task_id);
    } else {
      const interval = Math.max(this.#runtime.polling.interval, 0.1);
      const attempts = Math.max(1, Math.ceil(args.wait_seconds / interval));
      result = await this.#poll(ctx, client, args.task_id, started, attempts);
    }
    if (result === undefined) {
      return {
        task_id: args.task_id,
        status: "processing",
        next: "Still being solved. Call get_task_result again, with wait_seconds.",
      };
    }
    const outcome = solutionOf(args.task_id, result);
    return this.#finish(
      spec,
      spec?.taskType ?? null,
      outcome,
      started,
      [],
      args.result_file,
      args.overwrite,
    );
  }

  /** Return the API client or the setup instructions as a tool error. */
  #client(): EzCapSolverClient {
    try {
      return this.#runtime.captchaClient();
    } catch (error) {
      if (!(error instanceof MissingKeyError)) throw error;
      throw toolError(
        "NOT_CONFIGURED",
        `${error.variable} is not set. Ask the user to add it to this MCP server's env in ` +
          "their client configuration and restart the server; never ask for the key in " +
          `the chat. Keys are issued at ${SIGNUP_URL}. The documentation tools work ` +
          "without a key.",
      );
    }
  }

  /**
   * Build the validated request, with a proxy from EzProxy when the call asks for one.
   *
   * The other parameters are checked before EzProxy is called, so a mistake in
   * them costs no EzProxy request.
   */
  async #request(
    spec: TaskSpec,
    params: Record<string, unknown>,
    useDefaultProxy: boolean,
    ezproxy: EzProxyArgs,
    resultFile: string | null,
    polledLater: boolean,
  ): Promise<[Record<string, unknown>, Issue[], TaskProxy | undefined]> {
    const credentialId = this.#ezproxyCredential(spec, params, useDefaultProxy, ezproxy);
    if (credentialId !== undefined) checkEzproxyTask(spec, resultFile, polledLater);
    const [request, warnings] = this.#prepare(
      spec,
      params,
      useDefaultProxy,
      credentialId !== undefined,
    );
    if (credentialId === undefined) return [request, warnings, undefined];
    this.#runtime.guard.checkBreaker();
    const proxy = await this.#proxies.generate(spec, credentialId, ezproxy);
    const problem = checkProxy(proxy.connection, spec.proxyFormat);
    if (problem !== undefined) {
      throw toolError(
        "UPSTREAM_UNAVAILABLE",
        `EzProxy returned a connection string the CAPTCHA service would reject: ${problem}`,
      );
    }
    return [{ ...request, proxy: proxy.connection }, [...proxy.warnings, ...warnings], proxy];
  }

  /**
   * Return the EzProxy credential the task's proxy comes from, if any.
   *
   * @throws ToolError when the proxy arguments conflict, or the task cannot use an EzProxy proxy.
   */
  #ezproxyCredential(
    spec: TaskSpec | undefined,
    params: Record<string, unknown>,
    useDefaultProxy: boolean,
    ezproxy: EzProxyArgs,
  ): string | undefined {
    let credentialId = (ezproxy.credentialId ?? "").trim() || undefined;
    const fallback = this.#runtime.settings.ezproxyCredential;
    if (credentialId !== undefined && (useDefaultProxy || pythonTruthy(params["proxy"]))) {
      throw toolError(
        "INVALID_PARAMS",
        "Pass only one of params.proxy, use_default_proxy and ezproxy_credential_id.",
      );
    }
    if (credentialId === undefined && useDefaultProxy && fallback !== undefined) {
      if (pythonTruthy(params["proxy"])) {
        throw toolError(
          "INVALID_PARAMS",
          "Pass either params.proxy or use_default_proxy, not both.",
        );
      }
      credentialId = fallback;
    }
    if (credentialId === undefined) {
      if (tunesTheSession(ezproxy)) {
        throw toolError(
          "INVALID_PARAMS",
          "ezproxy_rotation, ezproxy_country and ezproxy_ttl_minutes only apply to a " +
            "proxy from EzProxy: pass ezproxy_credential_id, or use_default_proxy with " +
            "EZXLABS_MCP_EZPROXY_CREDENTIAL set on the server.",
        );
      }
      return undefined;
    }
    if (spec === undefined) {
      throw toolError(
        "INVALID_PARAMS",
        "A proxy from EzProxy needs a task type this server lists; pass params.proxy " +
          "for an unlisted type.",
      );
    }
    return credentialId;
  }

  /**
   * Fill in the default proxy and validate, throwing on blocking problems.
   *
   * With `ezproxy` the proxy is generated afterwards, so a required proxy
   * counts as given.
   */
  #prepare(
    spec: TaskSpec,
    params: Record<string, unknown>,
    useDefaultProxy: boolean,
    ezproxy: boolean,
  ): [Record<string, unknown>, Issue[]] {
    const request = ezproxy ? { ...params } : this.#withDefaultProxy(spec, params, useDefaultProxy);
    const issues = validateParams(spec, request, ezproxy);
    if (hasErrors(issues)) {
      throw toolError(
        "INVALID_PARAMS",
        `The parameters for ${spec.taskType} have problems. Nothing was sent or ` +
          "charged; fix them and try again.",
        { issues },
      );
    }
    return [request, issues];
  }

  /** Return a copy of `params` with the server's default proxy filled in. */
  #withDefaultProxy(
    spec: TaskSpec | undefined,
    params: Record<string, unknown>,
    useDefaultProxy: boolean,
  ): Record<string, unknown> {
    const request = { ...params };
    if (!useDefaultProxy) return request;
    const fallback = this.#runtime.settings.defaultProxy;
    if (fallback === undefined) {
      throw toolError(
        "NOT_CONFIGURED",
        "use_default_proxy needs EZXLABS_MCP_PROXY, or EZXLABS_MCP_EZPROXY_CREDENTIAL, " +
          "in this MCP server's env. Ask the user to configure one; never ask for proxy " +
          "credentials in the chat.",
      );
    }
    if (spec !== undefined && spec.proxy === "unsupported") {
      throw toolError("INVALID_PARAMS", `${spec.taskType} does not take a proxy.`);
    }
    if (pythonTruthy(request["proxy"])) {
      throw toolError("INVALID_PARAMS", "Pass either params.proxy or use_default_proxy, not both.");
    }
    request["proxy"] = fallback;
    return request;
  }

  /** Run a task on the synchronous endpoint, sending heartbeats meanwhile. */
  async #runSync(
    ctx: ToolContext,
    client: EzCapSolverClient,
    task: Task,
    started: number,
    request: Record<string, unknown>,
  ): Promise<Outcome> {
    const heartbeat = setInterval(() => {
      const elapsed = now() - started;
      void reportProgress(
        ctx,
        elapsed,
        undefined,
        `Waiting for the synchronous worker, ${pythonFixed(elapsed, 0)}s`,
      );
    }, HEARTBEAT_SECONDS * 1000);
    let result: TaskResult;
    try {
      result = await client.createSyncTask(task, { signal: ctx.mcpReq.signal });
    } catch (error) {
      throw this.#translate(error, { request });
    } finally {
      clearInterval(heartbeat);
    }
    if (result.status !== "ready") {
      throw toolError(
        "UPSTREAM_UNAVAILABLE",
        "The synchronous endpoint answered without a solution. Failed tasks are not " +
          "charged; try again.",
        { retryable: true, task_id: result.taskId, request_id: result.requestId },
      );
    }
    return solutionOf(result.taskId ?? null, result);
  }

  /** Create a task, then poll it until it finishes or the budget runs out. */
  async #runPolling(
    ctx: ToolContext,
    client: EzCapSolverClient,
    spec: TaskSpec,
    task: Task,
    started: number,
    request: Record<string, unknown>,
  ): Promise<Outcome> {
    let taskId: string;
    try {
      // Not aborted with the call: cut off midway, it could leave a task of unknown id.
      taskId = await client.createTask(task);
    } catch (error) {
      throw this.#translate(error, { request });
    }
    logger.info(`created task ${taskId} (${spec.taskType})`);
    logWhenCancelled(ctx.mcpReq.signal, taskId);
    const result = await this.#poll(
      ctx,
      client,
      taskId,
      started,
      this.#runtime.polling.maxAttempts,
    );
    if (result === undefined) {
      const elapsed = now() - started;
      throw waitingFailed(taskId, `still processing after ${pythonFixed(elapsed, 0)} seconds`);
    }
    return solutionOf(taskId, result);
  }

  /**
   * Poll a task like the SDK does, reporting progress; `undefined` means still running.
   *
   * Throttling says nothing about the task, so a rate-limited poll spends the
   * attempt and continues; every other API error ends the wait. So does the
   * client cancelling the call: the sleep or the request throws at once.
   */
  async #poll(
    ctx: ToolContext,
    client: EzCapSolverClient,
    taskId: string,
    started: number,
    attempts: number,
  ): Promise<TaskResult | undefined> {
    const { signal } = ctx.mcpReq;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      await sleep(this.#runtime.polling.interval, signal);
      let result: TaskResult;
      try {
        result = await client.getTaskResult(taskId, { signal });
      } catch (error) {
        if (error instanceof ApiError) {
          if (error.isRateLimited()) {
            logger.warning(`polling throttled task_id=${taskId} code=${error.errorCode}`);
            continue;
          }
          throw this.#translate(error, { taskId });
        }
        if (error instanceof EzCaptchaError) {
          throw waitingFailed(taskId, error.message, this.#secrets());
        }
        throw error;
      }
      const elapsed = now() - started;
      await reportProgress(
        ctx,
        attempt,
        attempts,
        `Task ${taskId}: solving, ${pythonFixed(elapsed, 0)}s`,
      );
      if (result.status !== "processing") return ready(result, taskId);
    }
    return undefined;
  }

  /** Check a task once; `undefined` means it is still running. */
  async #fetchOnce(client: EzCapSolverClient, taskId: string): Promise<TaskResult | undefined> {
    let result: TaskResult;
    try {
      result = await client.getTaskResult(taskId);
    } catch (error) {
      if (error instanceof ApiError && error.isRateLimited()) return undefined;
      throw this.#translate(error, { taskId });
    }
    return result.status === "processing" ? undefined : ready(result, taskId);
  }

  /** Send an unlisted type, retrying on the synchronous endpoint if polling is refused. */
  async #solveUnlisted(
    client: EzCapSolverClient,
    taskType: string,
    request: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Outcome> {
    const task = { ...request, type: taskType } as Task;
    let taskId: string;
    try {
      taskId = await client.createTask(task);
    } catch (error) {
      if (error instanceof ApiError && error.errorCode === "ERROR_TASK_TYPE_NOT_ALLOWED") {
        return this.#solveUnlistedSync(client, task, request, signal);
      }
      throw this.#translate(error, { request });
    }
    logWhenCancelled(signal, taskId);
    const polling = this.#runtime.polling;
    let result: TaskResult;
    try {
      result = await client.waitForResult(taskId, {
        polling: { interval: polling.interval * 1000, maxAttempts: polling.maxAttempts },
        signal,
      });
    } catch (error) {
      throw this.#translate(error, { taskId, request });
    }
    return solutionOf(taskId, ready(result, taskId));
  }

  /** Run an unlisted type on the synchronous endpoint. */
  async #solveUnlistedSync(
    client: EzCapSolverClient,
    task: Task,
    request: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<Outcome> {
    let result: TaskResult;
    try {
      result = await client.createSyncTask(task, { signal });
    } catch (error) {
      throw this.#translate(error, { request });
    }
    return solutionOf(result.taskId ?? null, ready(result, result.taskId ?? ""));
  }

  /**
   * Assemble the success result and divert it to a file when asked to.
   *
   * The file also gets the full EzProxy connection string; the response only
   * shows it masked.
   */
  #finish(
    spec: TaskSpec | undefined,
    taskType: string | null,
    outcome: Outcome,
    started: number,
    warnings: Issue[],
    resultFile: string | null,
    overwrite: boolean,
    proxy?: TaskProxy,
  ): ToolResult {
    const output: ToolResult = {
      status: "ready",
      task_id: outcome.task_id,
      task_type: taskType,
      solution: outcome.solution,
      binding_requirements: spec === undefined ? null : { ...spec.binding },
      page_acceptance: "unknown",
      elapsed_seconds: Number(pythonFixed(now() - started, 1)),
      request_id: outcome.request_id,
    };
    if (spec?.note) output["note"] = spec.note;
    if (proxy !== undefined) {
      const described = proxy.describe();
      if (spec?.binding.same_ip) {
        described["note"] =
          "Send the follow-up requests through the connection string saved in " +
          "result_file, before the session expires.";
      }
      output["proxy"] = described;
    }
    if (warnings.length > 0) output["warnings"] = warnings;
    if (resultFile) {
      let saved = output;
      if (proxy !== undefined) {
        saved = {
          ...output,
          proxy: { ...(output["proxy"] as object), connection: proxy.connection },
        };
      }
      let path: string;
      try {
        path = writePrivateJson(this.#runtime.settings.outputDir, resultFile, saved, overwrite);
      } catch (error) {
        if (!(error instanceof ToolError)) throw error;
        throw unsaved(error, outcome.task_id);
      }
      output["solution"] = summarizeLongStrings(output["solution"]);
      output["result_file"] = path;
    }
    return proxy === undefined ? output : masked(output, proxy.secrets());
  }

  /** Map an SDK error to a tool error, opening the breaker on key problems. */
  #translate(
    error: unknown,
    context: { taskId?: string; request?: Record<string, unknown> } = {},
  ): Error {
    if (!(error instanceof EzCaptchaError))
      return error instanceof Error ? error : new Error(String(error));
    if (error instanceof ApiError && error.isAuthenticationError() && error.errorCode) {
      this.#runtime.guard.trip(error.errorCode);
    }
    const proxy = context.request?.["proxy"];
    const secrets = [...this.#secrets(), typeof proxy === "string" ? proxy : undefined];
    return fromSdkError(error, { taskId: context.taskId, secrets });
  }

  /** Return the configured values that must never appear in a message. */
  #secrets(): Array<string | undefined> {
    const settings = this.#runtime.settings;
    return [settings.apiKey, settings.defaultProxy];
  }
}

/** The `ezproxy_*` arguments of a call. */
function ezproxyArgs(args: SubmitArgs): EzProxyArgs {
  return {
    credentialId: args.ezproxy_credential_id,
    rotation: args.ezproxy_rotation,
    country: args.ezproxy_country,
    ttlMinutes: args.ezproxy_ttl_minutes,
  };
}

/**
 * Refuse task types and calls that cannot use a proxy generated from EzProxy.
 *
 * A result tied to the exit IP is only usable through the same session, so the
 * full connection string has to reach the user's code: solve_task saves it in
 * result_file, while create_task has no way to hand it over.
 */
function checkEzproxyTask(spec: TaskSpec, resultFile: string | null, polledLater: boolean): void {
  if (spec.proxy === "unsupported") {
    throw toolError("INVALID_PARAMS", `${spec.taskType} does not take a proxy.`);
  }
  if (!spec.binding.same_ip) return;
  if (polledLater) {
    throw toolError(
      "INVALID_PARAMS",
      `${spec.taskType} results must be used through the same proxy session, which ` +
        "create_task cannot hand over. Use solve_task with result_file.",
    );
  }
  if (resultFile === null) {
    throw toolError(
      "INVALID_PARAMS",
      `${spec.taskType} results only work through the same proxy session. Pass ` +
        "result_file: the server saves the full connection string there, next to the result.",
    );
  }
}

/** Reject a finished result that carries no solution. */
function ready(result: TaskResult, taskId: string): TaskResult {
  if (result.status !== "ready") {
    throw toolError(
      "UPSTREAM_UNAVAILABLE",
      "The task finished without a solution or an error code.",
      {
        task_id: taskId,
        request_id: result.requestId,
      },
    );
  }
  return result;
}

/** The parts of a finished result the tools report. */
function solutionOf(taskId: string | null, result: TaskResult): Outcome {
  return {
    task_id: taskId,
    request_id: result.requestId ?? null,
    solution: result.status === "ready" ? (result.solution ?? null) : null,
  };
}

/** Turn a failed result file write into an error that keeps the solved task reachable. */
function unsaved(error: ToolError, taskId: string | null): ToolError {
  const reason = String(error.error?.message ?? error.message);
  return toolError(
    "INVALID_PARAMS",
    `The task was solved and charged, but result_file could not be written: ${reason} Do ` +
      "not create a new task: call get_task_result with this task_id and another result_file " +
      `within ${RESULT_RETENTION_MINUTES} minutes of the task's creation.`,
    { retryable: true, task_id: taskId },
  );
}

/** Mask the given secrets wherever they appear in a tool result. */
function masked(output: ToolResult, secrets: ReadonlyArray<string | undefined>): ToolResult {
  return redactSecrets(output, secrets) as ToolResult;
}

/**
 * Log the id of a task when the client cancels the call that created it.
 *
 * MCP drops the answer of a cancelled call, so the agent never learns the id
 * and the log is the only place left to find it. The task itself keeps running
 * and is charged if it succeeds.
 */
function logWhenCancelled(signal: AbortSignal, taskId: string): void {
  const log = (): void =>
    logger.warning(
      `the client stopped waiting for task ${taskId}; get_task_result can still collect it ` +
        `within ${RESULT_RETENTION_MINUTES} minutes of its creation`,
    );
  if (signal.aborted) log();
  else signal.addEventListener("abort", log, { once: true });
}

/**
 * Build the SDK task from wire-named parameters.
 *
 * Known parameters set to null are left out, as the Python version did;
 * unknown ones are passed through as they are, which the SDK sends as-is.
 */
function buildTask(spec: TaskSpec, request: Record<string, unknown>): Task {
  const known = new Set(spec.fields.map((field) => field.wire));
  const params: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(request)) {
    if (known.has(key) && (value === null || value === undefined)) continue;
    params[key] = value;
  }
  return { ...params, type: spec.taskType } as Task;
}

/** Monotonic time in seconds. */
function now(): number {
  return performance.now() / 1000;
}

/** Wait for a number of seconds, throwing as soon as `signal` aborts. */
function sleep(seconds: number, signal: AbortSignal): Promise<void> {
  return delay(seconds * 1000, undefined, { signal });
}
