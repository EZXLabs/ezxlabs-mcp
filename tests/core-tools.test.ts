import { mkdtempSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Runtime } from "../src/runtime.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import {
  ASYNC_API,
  call,
  captureLogs,
  errorOf,
  FakeFetch,
  failed,
  json,
  ok,
  type Route,
  SYNC_API,
  sequence,
  structured,
  textOf,
  withClient,
} from "./helpers.ts";

const PROXY = "http://alice:hunter2@proxy.example.com:8080";
const RECAPTCHA = { websiteURL: "https://example.com/login", websiteKey: "site-key" };
const TOKEN = `03AFcWeA${"x".repeat(400)}`;

let fake: FakeFetch;
let tmp: string;

beforeEach(() => {
  fake = new FakeFetch();
  vi.stubGlobal("fetch", fake.fetch);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "ezxlabs-core-")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A runtime with a test key and fast polling. */
function makeRuntime(env: Record<string, string> = {}): Runtime {
  const runtime = new Runtime(
    Settings.fromEnv({
      EZCAPSOLVER_API_KEY: "test-key",
      EZXLABS_MCP_OUTPUT_DIR: tmp,
      ...env,
    }),
  );
  runtime.polling = { interval: 0.001, maxAttempts: 3 };
  return runtime;
}

/** A server with a default proxy configured. */
function defaultServer() {
  const runtime = makeRuntime({ EZXLABS_MCP_PROXY: PROXY });
  return buildServer(runtime.settings, runtime);
}

/** The task object sent in the last request to `url`. */
function sentTask(url: string, index = -1): Record<string, unknown> {
  const calls = fake.callsTo("POST", url);
  const request = calls.at(index);
  return (JSON.parse(request?.body ?? "{}") as { task: Record<string, unknown> }).task;
}

it("solves a polled task with progress", async () => {
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-1" }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      sequence(
        ok({ status: "processing" }),
        ok({ status: "ready", solution: { gRecaptchaResponse: TOKEN, user_agent: "UA" } }),
      ),
    );
  const received: number[] = [];

  await withClient(defaultServer(), async (client) => {
    const result = structured(
      await call(
        client,
        "solve_task",
        { task_type: "ReCaptchaV2TaskProxyless", params: RECAPTCHA },
        { onprogress: (progress) => received.push(progress.progress) },
      ),
    );

    expect(result["status"]).toBe("ready");
    expect(result["task_id"]).toBe("t-1");
    expect((result["solution"] as Record<string, unknown>)["gRecaptchaResponse"]).toBe(TOKEN);
    expect((result["binding_requirements"] as Record<string, unknown>)["same_user_agent"]).toBe(
      true,
    );
    expect(result["page_acceptance"]).toBe("unknown");
    expect(received).toEqual([1, 2]);
  });
  const body = JSON.parse(fake.callsTo("POST", `${ASYNC_API}/createTask`)[0]?.body ?? "{}");
  expect(body.clientKey).toBe("test-key");
  // The Python SDK also sent its dataclass default isInvisible=false; the JS SDK
  // leaves optional values the service defaults itself out of the request.
  expect(sentTask(`${ASYNC_API}/createTask`)).toEqual({
    ...RECAPTCHA,
    type: "ReCaptchaV2TaskProxyless",
  });
});

it("uses the sync endpoint for sync task types", async () => {
  fake.on(
    "POST",
    `${SYNC_API}/createSyncTask`,
    ok({ taskId: "s-1", status: "ready", solution: { type: "multi" } }),
  );

  await withClient(defaultServer(), async (client) => {
    const result = structured(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2Classification",
        params: { image: "aGVsbG8=", question: "/m/0k4j" },
      }),
    );

    expect(fake.callsTo("POST", `${SYNC_API}/createSyncTask`)).toHaveLength(1);
    expect(result["task_id"]).toBe("s-1");
    expect(result["solution"]).toEqual({ type: "multi" });
  });
});

it("sends nothing when the params are invalid", async () => {
  fake.on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "x" }));

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: { websiteUrl: "x" },
      }),
    );

    expect(error["code"]).toBe("INVALID_PARAMS");
    const fields = new Set(
      (error["issues"] as Array<{ field: string }>).map((issue) => issue.field),
    );
    expect(fields.has("websiteURL") && fields.has("websiteKey")).toBe(true);
  });
  expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(0);
});

it("rejects an unknown task type before sending", async () => {
  await withClient(defaultServer(), async (client) => {
    const error = errorOf(await call(client, "solve_task", { task_type: "Nope", params: {} }));

    expect(error["code"]).toBe("UNKNOWN_TASK_TYPE");
  });
  expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(0);
});

it("pauses paid tools after an authentication error until the balance succeeds", async () => {
  fake
    .on(
      "POST",
      `${ASYNC_API}/createTask`,
      sequence(failed("ERROR_KEY_DOES_NOT_EXIST"), ok({ taskId: "t-9" })),
    )
    .on("POST", `${ASYNC_API}/getBalance`, ok({ balance: 12.5 }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      ok({ status: "ready", solution: { gRecaptchaResponse: "t" } }),
    );
  const args = { task_type: "ReCaptchaV2TaskProxyless", params: RECAPTCHA };

  await withClient(defaultServer(), async (client) => {
    const first = errorOf(await call(client, "solve_task", args));
    const second = errorOf(await call(client, "solve_task", args));
    const balance = structured(await call(client, "get_balance"));
    const third = structured(await call(client, "solve_task", args));

    expect(first["code"]).toBe("AUTH_FAILED");
    expect(second["code"]).toBe("AUTH_FAILED");
    expect(String(second["message"])).toContain("paused");
    expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(2);
    expect(balance).toEqual({ balance: 12.5 });
    expect(third["status"]).toBe("ready");
  });
});

it("reports a worker failure with the task id", async () => {
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-2" }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      json({ errorId: 1, status: "error", errorCode: "ERROR_CAPTCHA_UNSOLVABLE" }),
    );

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: RECAPTCHA,
      }),
    );

    expect(error["code"]).toBe("TASK_FAILED");
    expect(error["task_id"]).toBe("t-2");
  });
});

it("keeps polling after a rate-limited poll", async () => {
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-3" }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      sequence(
        failed("ERROR_REQUEST_LIMIT", 429),
        ok({ status: "ready", solution: { gRecaptchaResponse: "tok" } }),
      ),
    );

  await withClient(defaultServer(), async (client) => {
    const result = structured(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: RECAPTCHA,
      }),
    );

    expect(result["solution"]).toEqual({ gRecaptchaResponse: "tok" });
  });
});

it("returns the task id for recovery when the wait runs out", async () => {
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-4" }))
    .on("POST", `${ASYNC_API}/getTaskResult`, ok({ status: "processing" }));

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: RECAPTCHA,
      }),
    );
    expect(error["code"]).toBe("TIMEOUT");
    expect(error["task_id"]).toBe("t-4");

    fake.on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      ok({ status: "ready", solution: { gRecaptchaResponse: "late" } }),
    );
    const recovered = structured(
      await call(client, "get_task_result", {
        task_id: "t-4",
        task_type: "ReCaptchaV2TaskProxyless",
      }),
    );
    expect(recovered["solution"]).toEqual({ gRecaptchaResponse: "late" });
    expect((recovered["binding_requirements"] as Record<string, unknown>)["same_user_agent"]).toBe(
      true,
    );
    expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(1);
  });
});

it("reports a task still being solved without an error", async () => {
  fake.on("POST", `${ASYNC_API}/getTaskResult`, ok({ status: "processing" }));

  await withClient(defaultServer(), async (client) => {
    const result = structured(await call(client, "get_task_result", { task_id: "t-5" }));

    expect(result["status"]).toBe("processing");
  });
});

it("reports an expired task as not found", async () => {
  fake.on("POST", `${ASYNC_API}/getTaskResult`, failed("ERROR_TASK_NOT_EXIST"));

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(await call(client, "get_task_result", { task_id: "old" }));

    expect(error["code"]).toBe("NOT_FOUND");
    expect(String(error["message"])).toContain("5 minutes");
  });
});

it("keeps long tokens out of the chat with result_file", async () => {
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-6" }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      ok({ status: "ready", solution: { gRecaptchaResponse: TOKEN } }),
    );
  const target = join(tmp, "result.json");

  await withClient(defaultServer(), async (client) => {
    const result = await call(client, "solve_task", {
      task_type: "ReCaptchaV2TaskProxyless",
      params: RECAPTCHA,
      result_file: target,
    });

    expect(structured(result)["result_file"]).toBe(target);
    expect(textOf(result)).not.toContain(TOKEN);
  });
  const saved = JSON.parse(readFileSync(target, "utf8"));
  expect(saved.solution.gRecaptchaResponse).toBe(TOKEN);
  expect(statSync(target).mode & 0o777).toBe(0o600);
});

it("refuses an existing result file before submitting", async () => {
  const target = join(tmp, "result.json");
  writeFileSync(target, "{}");
  fake.on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-7" }));

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: RECAPTCHA,
        result_file: target,
      }),
    );

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain("already exists");
  });
  expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(0);
  expect(readFileSync(target, "utf8")).toBe("{}");
});

it("refuses a result file outside the output folder before submitting", async () => {
  fake.on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-9" }));

  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", {
        task_type: "ReCaptchaV2TaskProxyless",
        params: RECAPTCHA,
        result_file: "../result.json",
        overwrite: true,
      }),
    );

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain("EZXLABS_MCP_OUTPUT_DIR");
  });
  expect(fake.callsTo("POST", `${ASYNC_API}/createTask`)).toHaveLength(0);
});

it("keeps the task id when writing the result file fails", async () => {
  // A file where the result's directory should be: the early check passes, the write fails.
  const blocker = join(tmp, "taken");
  writeFileSync(blocker, "");
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-8" }))
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      ok({ status: "ready", solution: { gRecaptchaResponse: TOKEN } }),
    );

  await withClient(defaultServer(), async (client) => {
    const result = await call(client, "solve_task", {
      task_type: "ReCaptchaV2TaskProxyless",
      params: RECAPTCHA,
      result_file: join(blocker, "result.json"),
    });

    const error = errorOf(result);
    expect(error["task_id"]).toBe("t-8");
    expect(error["retryable"]).toBe(true);
    expect(String(error["message"])).toContain("get_task_result");
    expect(textOf(result)).not.toContain(TOKEN);
  });
});

it("sends the default proxy but never shows it", async () => {
  fake.on(
    "POST",
    `${ASYNC_API}/createTask`,
    failed("ERROR_REQUEST_PARAMETERS", 400, {
      errorDescription: `proxy ${PROXY} is not reachable`,
    }),
  );

  await withClient(defaultServer(), async (client) => {
    const result = await call(client, "solve_task", {
      task_type: "CloudFlare5STask",
      params: { websiteURL: "https://example.com/" },
      use_default_proxy: true,
    });

    expect(sentTask(`${ASYNC_API}/createTask`)["proxy"]).toBe(PROXY);
    expect(errorOf(result)["code"]).toBe("INVALID_PARAMS");
    expect(textOf(result)).not.toContain("hunter2");
  });
});

it("returns the task id from create_task", async () => {
  fake.on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-7" }));

  await withClient(defaultServer(), async (client) => {
    const result = structured(
      await call(client, "create_task", {
        task_type: "HCaptcha",
        params: {
          websiteURL: "https://example.com/",
          websiteKey: "k",
          lang: "en",
          invisible: false,
        },
      }),
    );

    expect(result).toEqual({
      task_id: "t-7",
      task_type: "HCaptcha",
      status: "processing",
      next: result["next"],
    });
  });
});

it("rejects sync types in create_task", async () => {
  await withClient(defaultServer(), async (client) => {
    const error = errorOf(
      await call(client, "create_task", { task_type: "TlsTask", params: { tls_type: "chrome" } }),
    );

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain("solve_task");
  });
});

it("explains how to configure a missing key", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const error = errorOf(await call(client, "get_balance"));

    expect(error["code"]).toBe("NOT_CONFIGURED");
    expect(String(error["message"])).toContain("EZCAPSOLVER_API_KEY");
    expect(String(error["message"])).toContain("never ask for the key in the chat");
  });
});

it("stops a retry loop at the task limit", async () => {
  const runtime = makeRuntime({ EZXLABS_MCP_MAX_TASKS: "1" });
  fake.on("POST", `${ASYNC_API}/createTask`, failed("ERROR_INTERNAL_SERVER_ERROR"));
  const args = { task_type: "ReCaptchaV2TaskProxyless", params: RECAPTCHA };

  await withClient(buildServer(runtime.settings, runtime), async (client) => {
    const first = errorOf(await call(client, "solve_task", args));
    const second = errorOf(await call(client, "solve_task", args));

    expect(first["code"]).toBe("UPSTREAM_UNAVAILABLE");
    expect(second["code"]).toBe("LIMIT_REACHED");
  });
});

it("explains error codes", async () => {
  await withClient(defaultServer(), async (client) => {
    const known = structured(await call(client, "explain_error", { code: "ERROR_ZERO_BALANCE" }));
    const unknown = structured(await call(client, "explain_error", { code: "ERROR_UNSOLVABLE" }));

    expect(known["documented"]).toBe(true);
    expect((known["meanings"] as Array<Record<string, unknown>>)[0]?.["ban_risk"]).toBe(true);
    expect(unknown["documented"]).toBe(false);
    expect((unknown["meanings"] as Array<Record<string, unknown>>)[0]?.["category"]).toBe(
      "TASK_FAILED",
    );
  });
});

it("sends an unlisted type as-is and falls back to the sync endpoint", async () => {
  fake
    .on(
      "POST",
      `${ASYNC_API}/createTask`,
      sequence(ok({ taskId: "u-1" }), failed("ERROR_TASK_TYPE_NOT_ALLOWED")),
    )
    .on(
      "POST",
      `${ASYNC_API}/getTaskResult`,
      ok({ status: "ready", solution: { token: "polled" } }),
    )
    .on(
      "POST",
      `${SYNC_API}/createSyncTask`,
      ok({ taskId: "u-2", status: "ready", solution: { token: "sync" } }),
    );
  const args = {
    task_type: "BrandNewTask",
    params: { websiteURL: "https://a.com/", x: 1 },
    allow_unlisted_type: true,
  };

  await withClient(defaultServer(), async (client) => {
    const polled = structured(await call(client, "solve_task", args));
    const synced = structured(await call(client, "solve_task", args));

    expect(polled["solution"]).toEqual({ token: "polled" });
    expect(polled["binding_requirements"]).toBeNull();
    expect(synced["solution"]).toEqual({ token: "sync" });
  });
  expect(sentTask(`${ASYNC_API}/createTask`, 0)).toEqual({
    type: "BrandNewTask",
    websiteURL: "https://a.com/",
    x: 1,
  });
});

it("waits for a task result when asked", async () => {
  fake.on(
    "POST",
    `${ASYNC_API}/getTaskResult`,
    sequence(
      ok({ status: "processing" }),
      ok({ status: "ready", solution: { gRecaptchaResponse: "w" } }),
    ),
  );

  await withClient(defaultServer(), async (client) => {
    const output = structured(
      await call(client, "get_task_result", { task_id: "t-8", wait_seconds: 5 }),
    );

    expect(output["status"]).toBe("ready");
    expect(output["solution"]).toEqual({ gRecaptchaResponse: "w" });
  });
  expect(fake.callsTo("POST", `${ASYNC_API}/getTaskResult`)).toHaveLength(2);
});

/** A route that never answers; like fetch, it fails once the request is aborted. */
const hang: Route = ({ signal }) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });

it.each([
  [
    "a polled task",
    "solve_task",
    { task_type: "ReCaptchaV2TaskProxyless", params: RECAPTCHA },
    true,
  ],
  [
    "a synchronous task",
    "solve_task",
    {
      task_type: "ReCaptchaV2Classification",
      params: { image: "aGVsbG8=", question: "/m/0k4j" },
    },
    false,
  ],
  [
    "an unlisted task",
    "solve_task",
    { task_type: "BrandNewTask", params: RECAPTCHA, allow_unlisted_type: true },
    true,
  ],
  ["a wait for a result", "get_task_result", { task_id: "t-1", wait_seconds: 300 }, false],
])("stops %s when the client cancels", async (_name, tool, args, logged) => {
  const polls = () => fake.callsTo("POST", `${ASYNC_API}/getTaskResult`).length;
  const syncs = () => fake.callsTo("POST", `${SYNC_API}/createSyncTask`).length;
  const runtime = makeRuntime({ EZXLABS_MCP_MAX_CONCURRENCY: "1" });
  // More attempts than the test has time for: only the cancellation ends the wait.
  runtime.polling = { interval: 0.005, maxAttempts: 10_000 };
  fake
    .on("POST", `${ASYNC_API}/createTask`, ok({ taskId: "t-1" }))
    .on("POST", `${ASYNC_API}/getTaskResult`, ok({ status: "processing" }))
    .on("POST", `${SYNC_API}/createSyncTask`, hang);
  const logs = captureLogs();

  try {
    await withClient(buildServer(runtime.settings, runtime), async (client) => {
      const cancel = new AbortController();
      const cancelled = call(client, tool, args, { signal: cancel.signal });
      await vi.waitFor(() => expect(polls() + syncs()).toBeGreaterThan(0));
      cancel.abort();
      await expect(cancelled).rejects.toThrow();

      // The only slot is free again, and nothing is queried any more.
      await vi.waitFor(async () =>
        structured(
          await call(client, "create_task", {
            task_type: "ReCaptchaV2TaskProxyless",
            params: RECAPTCHA,
          }),
        ),
      );
      const before = polls();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(polls()).toBe(before);
    });
  } finally {
    logs.restore();
  }
  // The agent never sees the id of a task created by the cancelled call.
  expect(logs.text().includes("task t-1")).toBe(logged);
});
