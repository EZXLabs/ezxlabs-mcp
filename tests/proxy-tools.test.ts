import { mkdtempSync, readFileSync, realpathSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { timing } from "../src/ezproxy.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import {
  call,
  errorOf,
  FakeFetch,
  json,
  sequence,
  structured,
  textOf,
  withClient,
} from "./helpers.ts";

const API = "https://api.ezxlabs.com/proxy/v1";
const KEY = "k".repeat(38);
const PASSWORD = "k7M9q2X4pL3n";
const SUBSCRIPTIONS = [
  {
    id: "10001",
    planId: "200",
    planName: "Residential 10GB",
    unit: "bytes",
    remainingUnits: "10000000000",
    validUntil: 1796083200000,
    createTime: 1793491200000,
    effectiveStatus: "active",
    renewable: true,
    price: 29.9,
    maxSlots: 10,
    credentialCount: 1,
    allowTaskTypes: ["recaptcha"],
    allowPools: ["residential"],
    allowProtocols: ["http", "socks5h"],
    autoRenew: false,
    autoRenewQuotaThresholdUnits: null,
    credentials: [
      {
        id: "30001",
        username: "ez_k7m9q2x4",
        password: PASSWORD,
        connectionStrings: {
          http: `http://ez_k7m9q2x4:${PASSWORD}@proxy.ezxlabs.com:39080`,
          socks: `socks5h://ez_k7m9q2x4:${PASSWORD}@proxy.ezxlabs.com:39082`,
        },
        status: "active",
        remark: `password is ${PASSWORD}`,
        expiresAt: null,
        trafficLimitBytes: null,
        consumedBytes: "0",
        taskTypeMode: "follow",
        allowTaskTypes: [],
        sourceIpWhitelist: [],
        targetDomainWhitelist: [],
        createTime: 1793491200000,
      },
    ],
  },
];

let fake: FakeFetch;
let tmp: string;

beforeEach(() => {
  fake = new FakeFetch();
  vi.stubGlobal("fetch", fake.fetch);
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "ezxlabs-proxy-")));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** A server with an EzProxy key. */
function proxyServer(env: Record<string, string> = {}) {
  return buildServer(
    Settings.fromEnv({ EZPROXY_API_KEY: KEY, EZXLABS_MCP_OUTPUT_DIR: tmp, ...env }),
  );
}

/** A date some days before today, as `YYYY-MM-DD`, in the local calendar like Python's date.today(). */
function recent(daysAgo: number): string {
  const day = new Date();
  day.setDate(day.getDate() - daysAgo);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

/** The JSON body of the last request to `method url`. */
function sentBody(method: string, url: string, index = -1): unknown {
  return JSON.parse(fake.callsTo(method, url).at(index)?.body ?? "null");
}

it("shows the proxy tools only with a key", async () => {
  const without = await withClient(buildServer(Settings.fromEnv({})), async (client) =>
    (await client.listTools()).tools.map((tool) => tool.name),
  );
  const withKey = await withClient(proxyServer(), async (client) =>
    (await client.listTools()).tools.map((tool) => tool.name),
  );

  expect(without.filter((name) => name.startsWith("proxy_"))).toEqual([]);
  for (const name of [
    "proxy_list_subscriptions",
    "proxy_get_usage",
    "proxy_generate_connection_strings",
  ]) {
    expect(withKey).toContain(name);
  }
});

it("explains the setup when the proxy group is enabled without a key", async () => {
  await withClient(
    buildServer(Settings.fromEnv({ EZXLABS_MCP_TOOLS: "proxy" })),
    async (client) => {
      const error = errorOf(await call(client, "proxy_list_subscriptions"));

      expect(error["code"]).toBe("NOT_CONFIGURED");
      expect(String(error["message"])).toContain("EZPROXY_API_KEY");
    },
  );
});

it("never returns passwords when listing subscriptions", async () => {
  fake.on("GET", `${API}/subscriptions`, json(SUBSCRIPTIONS));

  await withClient(proxyServer(), async (client) => {
    const result = await call(client, "proxy_list_subscriptions");

    expect(textOf(result)).not.toContain(PASSWORD);
    const subscription =
      (structured(result)["subscriptions"] as Array<Record<string, unknown>>)[0] ?? {};
    const credential = (subscription["credentials"] as Array<Record<string, unknown>>)[0] ?? {};
    expect(subscription["remaining"]).toEqual({ bytes: 10_000_000_000, readable: "10.00 GB" });
    expect(subscription["valid_until"]).toBe("2026-12-01T00:00:00Z");
    expect((credential["connection_strings"] as Record<string, unknown>)["http"]).toBe(
      "http://ez_k7m9q2x4:***@proxy.ezxlabs.com:39080",
    );
    expect(credential).not.toHaveProperty("password");
  });
  expect(fake.callsTo("GET", `${API}/subscriptions`).at(-1)?.headers.get("authorization")).toBe(
    `Bearer ${KEY}`,
  );
});

it("sends the usage query and reports the totals", async () => {
  fake.on(
    "POST",
    `${API}/usage`,
    json({
      zone: "Asia/Shanghai",
      startDate: recent(1),
      endDate: recent(0),
      group: "day",
      consumedUnits: "8460",
      bytesTx: "1166",
      bytesRx: "7294",
      eventCount: "13",
      page: 1,
      limit: 1,
      totalRows: 2,
      rows: [{ key: recent(1), consumedUnits: "0", bytesTx: "0", bytesRx: "0", eventCount: "0" }],
    }),
  );

  await withClient(proxyServer(), async (client) => {
    const output = structured(
      await call(client, "proxy_get_usage", {
        start_date: recent(1),
        end_date: recent(0),
        zone: "Asia/Shanghai",
        credential_ids: ["30001", "30001", " "],
        limit: 1,
      }),
    );

    expect(sentBody("POST", `${API}/usage`)).toEqual({
      startDate: recent(1),
      endDate: recent(0),
      group: "day",
      zone: "Asia/Shanghai",
      credentialIds: ["30001"],
      page: 1,
      limit: 1,
    });
    const total = output["total"] as Record<string, unknown>;
    expect(total["consumed"]).toEqual({ bytes: 8460, readable: "8.46 KB" });
    expect(total["events"]).toBe(13);
    expect(output["next_page"]).toBe(2);
  });
});

it.each([
  [{ start_date: recent(0), end_date: recent(1) }, "must not be earlier"],
  [{ start_date: recent(40), end_date: recent(0) }, "at most 31 days"],
  [{ start_date: recent(400), end_date: recent(390) }, "within the last year"],
  [{ start_date: "2026/12/01", end_date: recent(0) }, "YYYY-MM-DD"],
  [{ start_date: recent(1), end_date: recent(0), zone: "Mars/Base" }, "IANA"],
  [
    {
      start_date: recent(1),
      end_date: recent(0),
      hosts: Array.from({ length: 51 }, (_, i) => `h${i}`),
    },
    "at most 50",
  ],
])("checks the usage limits before sending (%#)", async (args, message) => {
  await withClient(proxyServer(), async (client) => {
    const error = errorOf(await call(client, "proxy_get_usage", args));

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain(message);
  });
  expect(fake.callsTo("POST", `${API}/usage`)).toHaveLength(0);
});

it("writes connection strings only to the file", async () => {
  const strings = [
    `http://ez_k7m9q2x4-country-us-session-a1b2-ttl-30:${PASSWORD}@proxy.ezxlabs.com:39080`,
    `http://ez_k7m9q2x4-country-us-session-c3d4-ttl-30:${PASSWORD}@proxy.ezxlabs.com:39080`,
  ];
  fake.on("POST", `${API}/credentials/30001/connection-strings`, json(strings));
  const target = join(tmp, "proxies.txt");

  await withClient(proxyServer(), async (client) => {
    const shown = await call(client, "proxy_generate_connection_strings", {
      credential_id: "30001",
      rotation: "sticky",
      count: 2,
      country: "US",
      ttl_minutes: 30,
    });
    const saved = await call(client, "proxy_generate_connection_strings", {
      credential_id: "30001",
      rotation: "sticky",
      count: 2,
      output_file: target,
    });

    expect(textOf(shown)).not.toContain(PASSWORD);
    expect(textOf(saved)).not.toContain(PASSWORD);
    expect(String((structured(shown)["samples"] as string[])[0])).toMatch(
      /:\*\*\*@proxy\.ezxlabs\.com:39080$/,
    );
    expect(String(structured(shown)["note"])).toContain("output_file");
  });
  expect(sentBody("POST", `${API}/credentials/30001/connection-strings`, 0)).toEqual({
    count: 2,
    rotation: "sticky",
    format: "user-pass-at-host-port",
    country: "us",
    ttl: 30,
  });
  expect(
    readFileSync(target, "utf8")
      .split("\n")
      .filter((line) => line),
  ).toEqual(strings);
  expect(statSync(target).mode & 0o777).toBe(0o600);
});

it.each([
  [
    "host-port-user-pass",
    `http://proxy.ezxlabs.com:39080:ez_user:${PASSWORD}`,
    "http://proxy.ezxlabs.com:39080:ez_user:***",
  ],
  [
    "user-pass-host-port",
    `http://ez_user:${PASSWORD}:proxy.ezxlabs.com:39080`,
    "http://ez_user:***:proxy.ezxlabs.com:39080",
  ],
])("masks the %s layout", async (layout, value, masked) => {
  fake.on("POST", `${API}/credentials/30001/connection-strings`, json([value]));

  await withClient(proxyServer(), async (client) => {
    const result = await call(client, "proxy_generate_connection_strings", {
      credential_id: "30001",
      rotation: "rotating",
      layout,
    });

    expect(structured(result)["samples"]).toEqual([masked]);
    expect(textOf(result)).not.toContain(PASSWORD);
  });
});

it.each([
  [{ credential_id: "30001", rotation: "rotating", ttl_minutes: 10 }, "sticky"],
  [{ credential_id: "30001", rotation: "rotating", country: "USA" }, "two-letter"],
  [{ credential_id: "../subscriptions", rotation: "rotating" }, "not a credential ID"],
])("checks the connection string options (%#)", async (args, message) => {
  await withClient(proxyServer(), async (client) => {
    const error = errorOf(await call(client, "proxy_generate_connection_strings", args));

    expect(error["code"]).toBe("INVALID_PARAMS");
    expect(String(error["message"])).toContain(message);
  });
});

it("maps API errors with the request id", async () => {
  fake.on(
    "GET",
    `${API}/subscriptions`,
    json({ error: "ERROR_UNAUTHORIZED", message: "Unauthorized" }, 401, {
      "X-Request-Id": "req-42",
    }),
  );

  await withClient(proxyServer(), async (client) => {
    const error = errorOf(await call(client, "proxy_list_subscriptions"));

    expect(error["code"]).toBe("AUTH_FAILED");
    expect(error["provider_code"]).toBe("ERROR_UNAUTHORIZED");
    expect(error["request_id"]).toBe("req-42");
    expect(String(error["message"])).toContain("not the CAPTCHA key");
  });
});

it("retries a throttled read once", async () => {
  const delay = timing.retryDelayMs;
  timing.retryDelayMs = 0;
  fake.on(
    "GET",
    `${API}/subscriptions`,
    sequence(json({ error: "ERROR_TOO_MANY_REQUESTS", message: "slow" }, 429), json([])),
  );

  try {
    await withClient(proxyServer(), async (client) => {
      const output = structured(await call(client, "proxy_list_subscriptions"));

      expect(output).toEqual({ count: 0, subscriptions: [] });
    });
  } finally {
    timing.retryDelayMs = delay;
  }
  expect(fake.callsTo("GET", `${API}/subscriptions`)).toHaveLength(2);
});

it("does not follow redirects", async () => {
  fake
    .on(
      "GET",
      `${API}/subscriptions`,
      new Response(null, { status: 302, headers: { location: "https://evil.example.com/" } }),
    )
    .on("GET", "https://evil.example.com/", json([]));

  await withClient(proxyServer(), async (client) => {
    const error = errorOf(await call(client, "proxy_list_subscriptions"));

    expect(error["code"]).toBe("UPSTREAM_UNAVAILABLE");
  });
  expect(fake.callsTo("GET", "https://evil.example.com/")).toHaveLength(0);
});
