/** CAPTCHA tasks whose proxy the server generates from an EzProxy credential. */

import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Runtime } from "../src/runtime.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import {
  ASYNC_API,
  call,
  errorOf,
  FakeFetch,
  json,
  ok,
  type Route,
  SYNC_API,
  sequence,
  structured,
  textOf,
  withClient,
} from "./helpers.ts";

const EZPROXY_API = "https://api.ezxlabs.com/proxy/v1";
const PASSWORD = "k7M9q2X4pL3n";
const STICKY = `http://ez_k7m9q2x4-session-a1b2c3d4e5f6:${PASSWORD}@proxy.ezxlabs.com:39080`;
const MASKED = "http://ez_k7m9q2x4-session-a1b2c3d4e5f6:***@proxy.ezxlabs.com:39080";
const RECAPTCHA = { websiteURL: "https://example.com/login", websiteKey: "site-key" };
const SOLVE = { task_type: "ReCaptchaV2TaskProxyless", params: RECAPTCHA };
const LISTED = `${EZPROXY_API}/subscriptions`;
const GENERATED = `${EZPROXY_API}/credentials/30001/connection-strings`;
const CREATED = `${ASYNC_API}/createTask`;

let fake: FakeFetch;
let tmp: string;

beforeEach(() => {
  fake = new FakeFetch();
  vi.stubGlobal("fetch", fake.fetch);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "ezxlabs-ezproxy-")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A server with both keys and fast polling. */
function makeServer(env: Record<string, string> = {}) {
  const settings = Settings.fromEnv({
    EZCAPSOLVER_API_KEY: "test-key",
    EZPROXY_API_KEY: "k".repeat(38),
    EZXLABS_MCP_OUTPUT_DIR: tmp,
    ...env,
  });
  const runtime = new Runtime(settings);
  runtime.polling = { interval: 0.001, maxAttempts: 3 };
  return buildServer(settings, runtime);
}

/** A subscription list with one credential, ID 30001, changed as given. */
function account(
  subscription: Record<string, unknown> = {},
  credential: Record<string, unknown> = {},
): unknown[] {
  return [
    {
      id: "10001",
      effectiveStatus: "active",
      allowProtocols: ["http", "socks5h"],
      ...subscription,
      credentials: [
        {
          id: "30001",
          username: "ez_k7m9q2x4",
          password: PASSWORD,
          status: "active",
          expiresAt: null,
          trafficLimitBytes: null,
          consumedBytes: "0",
          sourceIpWhitelist: [],
          targetDomainWhitelist: [],
          ...credential,
        },
      ],
    },
  ];
}

/** Mock listing the subscriptions and generating strings for credential 30001. */
function mockEzproxy(listing: unknown[] | Route = account(), strings: string[] = [STICKY]): void {
  fake.on("GET", LISTED, typeof listing === "function" ? listing : json(listing));
  fake.on("POST", GENERATED, json(strings));
}

/** Mock a polled task that is solved on the first poll. */
function mockSolved(solution: Record<string, unknown> = { gRecaptchaResponse: "token" }): void {
  fake.on("POST", CREATED, ok({ taskId: "t-1" }));
  fake.on("POST", `${ASYNC_API}/getTaskResult`, ok({ status: "ready", solution }));
}

/** The JSON body of a request. */
function bodyOf(url: string, index = -1): Record<string, unknown> {
  return JSON.parse(fake.callsTo("POST", url).at(index)?.body ?? "{}") as Record<string, unknown>;
}

/** The task object of the last createTask request. */
function sentTask(): Record<string, unknown> {
  return bodyOf(CREATED)["task"] as Record<string, unknown>;
}

/** The proxy description of a successful result. */
function proxyOf(result: Parameters<typeof structured>[0]): Record<string, unknown> {
  return structured(result)["proxy"] as Record<string, unknown>;
}

it("gives the task a sticky http proxy from the credential", async () => {
  mockEzproxy();
  mockSolved();

  await withClient(makeServer(), async (client) => {
    const result = await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" });

    expect(textOf(result)).not.toContain(PASSWORD);
    expect(sentTask()["proxy"]).toBe(STICKY);
    expect(bodyOf(GENERATED)).toEqual({
      count: 1,
      rotation: "sticky",
      format: "user-pass-at-host-port",
      protocol: "http",
    });
    const proxy = proxyOf(result);
    expect(proxy["source"]).toBe("ezproxy");
    expect(proxy["credential_id"]).toBe("30001");
    expect(proxy["protocol"]).toBe("http");
    expect(proxy["connection"]).toBe(MASKED);
    expect(proxy["session_minutes"]).toBe(10);
    expect(String(proxy["session_expires_around"])).toMatch(/Z$/);
  });
});

it("passes the session options on", async () => {
  mockEzproxy();
  mockSolved();

  await withClient(makeServer(), async (client) => {
    const sticky = await call(client, "solve_task", {
      ...SOLVE,
      ezproxy_credential_id: "30001",
      ezproxy_country: "US",
      ezproxy_ttl_minutes: 30,
    });
    const rotating = await call(client, "solve_task", {
      ...SOLVE,
      ezproxy_credential_id: "30001",
      ezproxy_rotation: "rotating",
    });

    const first = bodyOf(GENERATED, 0);
    const second = bodyOf(GENERATED, 1);
    expect(first["country"]).toBe("us");
    expect(first["ttl"]).toBe(30);
    expect(proxyOf(sticky)["session_minutes"]).toBe(30);
    expect(second["rotation"]).toBe("rotating");
    expect(proxyOf(rotating)).not.toHaveProperty("session_minutes");
  });
});

it("gives FunCaptcha the FUN format", async () => {
  const fun = `http://proxy.ezxlabs.com:39080:ez_k7m9q2x4:${PASSWORD}`;
  mockEzproxy(account(), [fun]);
  mockSolved({ token: "token" });

  await withClient(makeServer(), async (client) => {
    const result = await call(client, "solve_task", {
      task_type: "FuncaptchaTaskProxyless",
      params: { websiteURL: "https://example.com/", websiteKey: "public-key" },
      ezproxy_credential_id: "30001",
    });

    expect(bodyOf(GENERATED)["format"]).toBe("host-port-user-pass");
    expect(sentTask()["proxy"]).toBe(fun);
    expect(proxyOf(result)["connection"]).toBe("http://proxy.ezxlabs.com:39080:ez_k7m9q2x4:***");
    expect(textOf(result)).not.toContain(PASSWORD);
  });
});

it("uses socks5 when the plan has no http", async () => {
  mockEzproxy(account({ allowProtocols: ["socks5h", "socks5"] }));
  mockSolved();

  await withClient(makeServer(), async (client) => {
    structured(await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }));
  });
  expect(bodyOf(GENERATED)["protocol"]).toBe("socks5");
});

it.each([
  [{ effectiveStatus: "exhausted" }, {}, "INSUFFICIENT_BALANCE", "used up its traffic"],
  [{ effectiveStatus: "expired" }, {}, "NOT_ALLOWED", "has expired"],
  [{ effectiveStatus: "disabled" }, {}, "NOT_ALLOWED", "frozen"],
  [{}, { status: "disabled" }, "NOT_ALLOWED", "credential is disabled"],
  [{}, { expiresAt: 1_000 }, "NOT_ALLOWED", "credential expired at"],
  [{}, { trafficLimitBytes: "100", consumedBytes: "100" }, "INSUFFICIENT_BALANCE", "traffic limit"],
  [{ allowProtocols: ["socks5h"] }, {}, "NOT_ALLOWED", "only allows socks5h"],
])(
  "refuses an unusable credential before anything is sent (%#)",
  async (subscription, credential, code, message) => {
    mockEzproxy(account(subscription, credential));
    mockSolved();

    await withClient(makeServer(), async (client) => {
      const error = errorOf(
        await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }),
      );

      expect(error["code"]).toBe(code);
      expect(String(error["message"])).toContain(message);
    });
    expect(fake.callsTo("POST", GENERATED)).toHaveLength(0);
    expect(fake.callsTo("POST", CREATED)).toHaveLength(0);
  },
);

it("reports an unknown credential", async () => {
  mockEzproxy();

  await withClient(makeServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "99999" }),
    );

    expect(error["code"]).toBe("NOT_FOUND");
    expect(String(error["message"])).toContain("proxy_list_subscriptions");
  });
});

it("only warns about whitelists", async () => {
  mockEzproxy(
    account({}, { sourceIpWhitelist: ["203.0.113.10"], targetDomainWhitelist: ["example.com"] }),
  );
  mockSolved();

  await withClient(makeServer(), async (client) => {
    const result = structured(
      await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }),
    );

    const messages = (result["warnings"] as Array<{ message: string }>).map((item) => item.message);
    expect(messages.some((message) => message.includes("source IP whitelist"))).toBe(true);
    expect(messages.some((message) => message.includes("target domain whitelist"))).toBe(true);
  });
});

it("keeps the full string of an IP-bound result in the file", async () => {
  mockEzproxy();
  mockSolved({ cf_clearance: "clearance", user_agent: "UA" });
  const args = {
    task_type: "CloudFlare5STask",
    params: { websiteURL: "https://example.com/" },
    ezproxy_credential_id: "30001",
  };
  const target = join(tmp, "result.json");

  await withClient(makeServer(), async (client) => {
    const refused = errorOf(await call(client, "solve_task", args));
    expect(fake.callsTo("GET", LISTED)).toHaveLength(0);
    const result = await call(client, "solve_task", { ...args, result_file: target });

    expect(refused["code"]).toBe("INVALID_PARAMS");
    expect(String(refused["message"])).toContain("result_file");
    expect(textOf(result)).not.toContain(PASSWORD);
    expect(proxyOf(result)["connection"]).toBe(MASKED);
    expect(String(proxyOf(result)["note"])).toContain("result_file");
  });
  const saved = JSON.parse(readFileSync(target, "utf8"));
  expect(saved.proxy.connection).toBe(STICKY);
  expect(saved.solution.cf_clearance).toBe("clearance");
});

it("returns a forwarded response as it came, except for the proxy", async () => {
  mockEzproxy();
  // An address without a path followed by an email once looked like URL credentials.
  const solution = {
    code: 200,
    headers: { origin: "https://example.com", contact: "ops@example.com" },
    body: '{"site":"https://example.com","email":"ops@example.com"}',
  };
  fake.on(
    "POST",
    `${SYNC_API}/createSyncTask`,
    ok({ taskId: "s-1", status: "ready", solution: { ...solution, cookies: { via: STICKY } } }),
  );

  await withClient(makeServer(), async (client) => {
    const result = await call(client, "solve_task", {
      task_type: "TlsTask",
      params: { tls_type: "chrome", url: "https://example.com/" },
      ezproxy_credential_id: "30001",
    });

    expect(structured(result)["solution"]).toEqual({ ...solution, cookies: { via: "***" } });
    expect(proxyOf(result)["connection"]).toBe(MASKED);
    expect(textOf(result)).not.toContain(PASSWORD);
  });
});

it("submits nothing when the client cancels while the proxy is generated", async () => {
  mockEzproxy();
  mockSolved();
  const cancel = new AbortController();
  fake.on("POST", GENERATED, async () => {
    cancel.abort();
    await new Promise((resolve) => setTimeout(resolve, 10));
    return json([STICKY]);
  });

  await withClient(makeServer(), async (client) => {
    const args = { ...SOLVE, ezproxy_credential_id: "30001" };
    await expect(call(client, "solve_task", args, { signal: cancel.signal })).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  expect(fake.callsTo("POST", GENERATED)).toHaveLength(1);
  expect(fake.callsTo("POST", CREATED)).toHaveLength(0);
});

it("hands out only the masked proxy from create_task", async () => {
  mockEzproxy();
  mockSolved();

  await withClient(makeServer(), async (client) => {
    const result = await call(client, "create_task", { ...SOLVE, ezproxy_credential_id: "30001" });
    const ipBound = errorOf(
      await call(client, "create_task", {
        task_type: "CloudFlare5STask",
        params: { websiteURL: "https://example.com/" },
        ezproxy_credential_id: "30001",
      }),
    );

    expect(sentTask()["proxy"]).toBe(STICKY);
    expect(proxyOf(result)["connection"]).toBe(MASKED);
    expect(textOf(result)).not.toContain(PASSWORD);
    expect(String(ipBound["message"])).toContain("solve_task");
  });
});

it.each([
  [{ ...SOLVE, params: { ...RECAPTCHA, proxy: "http://u:p@1.2.3.4:80" } }, "only one of"],
  [{ ...SOLVE, use_default_proxy: true }, "only one of"],
  [
    {
      task_type: "AkamaiWEBTaskProxyless",
      params: { pageUrl: "https://a.com/", v3Url: "https://a.com/x", ua: "UA" },
    },
    "does not take a proxy",
  ],
])("refuses conflicting or impossible requests (%#)", async (args, message) => {
  mockEzproxy();

  await withClient(makeServer(), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", { ...args, ezproxy_credential_id: "30001" }),
    );

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain(message);
  });
  expect(fake.callsTo("GET", LISTED)).toHaveLength(0);
});

it("needs an EzProxy proxy for the session options", async () => {
  await withClient(makeServer(), async (client) => {
    const error = errorOf(await call(client, "solve_task", { ...SOLVE, ezproxy_country: "us" }));

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain("only apply to a proxy from EzProxy");
  });
});

it("uses the default credential from the environment", async () => {
  mockEzproxy();
  mockSolved();

  await withClient(makeServer({ EZXLABS_MCP_EZPROXY_CREDENTIAL: "30001" }), async (client) => {
    structured(await call(client, "solve_task", { ...SOLVE, use_default_proxy: true }));
  });
  expect(sentTask()["proxy"]).toBe(STICKY);
});

it("explains a missing EzProxy key", async () => {
  const settings = Settings.fromEnv({ EZCAPSOLVER_API_KEY: "test-key" });

  await withClient(buildServer(settings), async (client) => {
    const error = errorOf(
      await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }),
    );

    expect(error["code"]).toBe("NOT_CONFIGURED");
    expect(String(error["message"])).toContain("EZPROXY_API_KEY");
  });
});

it("reuses the subscription list briefly", async () => {
  mockEzproxy();
  mockSolved();

  await withClient(makeServer(), async (client) => {
    for (let index = 0; index < 2; index += 1) {
      structured(await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }));
    }
  });
  expect(fake.callsTo("GET", LISTED)).toHaveLength(1);
  expect(fake.callsTo("POST", GENERATED)).toHaveLength(2);
});

it("checks a refusal again on a fresh list", async () => {
  mockEzproxy(sequence(json(account({}, { status: "disabled" })), json(account())));
  mockSolved();

  await withClient(makeServer(), async (client) => {
    const refused = errorOf(
      await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" }),
    );
    const solved = await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" });

    expect(String(refused["message"])).toContain("disabled");
    expect(structured(solved)["status"]).toBe("ready");
  });
  expect(fake.callsTo("GET", LISTED)).toHaveLength(2);
});

it("names the proxy without its password when the task fails", async () => {
  mockEzproxy();
  fake.on("POST", CREATED, ok({ taskId: "t-9" }));
  fake.on(
    "POST",
    `${ASYNC_API}/getTaskResult`,
    json({
      errorId: 1,
      status: "error",
      errorCode: "ERROR_PROXY_CONNECT_REFUSED",
      errorDescription: `cannot connect via ${STICKY} (${PASSWORD})`,
    }),
  );

  await withClient(makeServer(), async (client) => {
    const result = await call(client, "solve_task", { ...SOLVE, ezproxy_credential_id: "30001" });

    expect(textOf(result)).not.toContain(PASSWORD);
    const error = errorOf(result);
    expect(error["task_id"]).toBe("t-9");
    const ezproxy = error["ezproxy"] as Record<string, unknown>;
    expect(ezproxy["credential_id"]).toBe("30001");
    expect(ezproxy["connection"]).toBe(MASKED);
    expect(String(ezproxy["hint"])).toContain("proxy_list_subscriptions");
  });
});
