import { expect, it } from "vitest";
import { MissingKeyError, Runtime, USER_AGENT } from "../src/runtime.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { VERSION } from "../src/version.ts";
import { withClient } from "./helpers.ts";

it("starts without any key", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const { tools } = await client.listTools();

    expect(Array.isArray(tools)).toBe(true);
  });
});

it("describes itself", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    expect(client.getServerVersion()?.name).toBe("ezxlabs");
    expect(client.getInstructions()).toContain("get_task_result");
  });
});

it("marks every tool that can replace a file as writing and destructive", async () => {
  const settings = Settings.fromEnv({
    EZCAPSOLVER_API_KEY: "captcha-key",
    EZPROXY_API_KEY: "p".repeat(38),
  });
  await withClient(buildServer(settings), async (client) => {
    const writers = (await client.listTools()).tools.filter(
      (tool) => tool.inputSchema.properties?.["overwrite"] !== undefined,
    );

    expect(writers.map((tool) => tool.name).sort()).toEqual([
      "get_task_result",
      "proxy_generate_connection_strings",
      "solve_task",
    ]);
    for (const tool of writers) {
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: false,
        destructiveHint: true,
      });
    }
  });
});

it("names both packages in the User-Agent", () => {
  expect(USER_AGENT.startsWith(`ezxlabs-mcp/${VERSION} ezcapsolver-js/`)).toBe(true);
});

it("needs a key for the captcha client", () => {
  const runtime = new Runtime(Settings.fromEnv({}));

  let caught: unknown;
  try {
    runtime.captchaClient();
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(MissingKeyError);
  expect((caught as MissingKeyError).variable).toBe("EZCAPSOLVER_API_KEY");
});

it("reuses the captcha client and recreates it after close", async () => {
  const runtime = new Runtime(Settings.fromEnv({ EZCAPSOLVER_API_KEY: "key" }));

  const first = runtime.captchaClient();
  expect(runtime.captchaClient()).toBe(first);

  await runtime.close();
  expect(runtime.captchaClient()).not.toBe(first);
  await runtime.close();
});

it.each([
  [{}, 7],
  [{ EZCAPSOLVER_APP_ID: "42" }, 42],
])("prefers the user's appId (%j)", async (env, expected) => {
  const settings = Settings.fromEnv({ EZCAPSOLVER_API_KEY: "key", ...env });
  const runtime = new Runtime(settings, { serverAppId: 7 });

  expect(runtime.captchaClient().config.appId).toBe(expected);
  await runtime.close();
});
