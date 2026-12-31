import { homedir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EZPROXY_BASE_URL, Settings, SettingsError } from "../src/settings.ts";
import { captureLogs } from "./helpers.ts";

const PROXY_KEY = "p".repeat(38);

it("uses the defaults without any variable", () => {
  const settings = Settings.fromEnv({});

  expect(settings.apiKey).toBeUndefined();
  expect(settings.appId).toBeUndefined();
  expect(settings.ezproxyApiKey).toBeUndefined();
  expect(settings.toolGroups).toEqual(new Set(["core", "knowledge"]));
  expect([settings.maxTasks, settings.maxTasksPerMinute, settings.maxConcurrency]).toEqual([
    100, 20, 4,
  ]);
  expect(settings.docsLang).toBe("en");
  expect(settings.logLevel).toBe("WARNING");
  expect(settings.outputDir).toBeUndefined();
  expect(settings.ezproxyBaseUrl).toBe(EZPROXY_BASE_URL);
});

it("counts blank values as unset", () => {
  const settings = Settings.fromEnv({ EZCAPSOLVER_API_KEY: "   ", EZXLABS_MCP_MAX_TASKS: "" });

  expect(settings.apiKey).toBeUndefined();
  expect(settings.maxTasks).toBe(100);
});

it("reads the user's appId", () => {
  expect(Settings.fromEnv({ EZCAPSOLVER_APP_ID: " 1234 " }).appId).toBe(1234);
});

it("adds the proxy group when an EzProxy key is set", () => {
  const settings = Settings.fromEnv({ EZPROXY_API_KEY: PROXY_KEY });

  expect(settings.toolGroups).toEqual(new Set(["core", "knowledge", "proxy"]));
});

it("uses explicit tool groups as given", () => {
  const settings = Settings.fromEnv({
    EZXLABS_MCP_TOOLS: " Knowledge ,core",
    EZPROXY_API_KEY: PROXY_KEY,
  });

  expect(settings.toolGroups).toEqual(new Set(["core", "knowledge"]));
});

it("rejects an unknown tool group", () => {
  expect(() => Settings.fromEnv({ EZXLABS_MCP_TOOLS: "core,page" })).toThrow(/unknown groups/);
});

it("only warns about the proxy group without a key", () => {
  const logs = captureLogs();
  try {
    const settings = Settings.fromEnv({ EZXLABS_MCP_TOOLS: "proxy" });

    expect(settings.toolGroups).toEqual(new Set(["proxy"]));
    expect(logs.text()).toContain("EZPROXY_API_KEY");
  } finally {
    logs.restore();
  }
});

it.each([
  ["EZCAPSOLVER_APP_ID", "app-1", "must be an integer"],
  ["EZCAPSOLVER_APP_ID", "0", "at least 1"],
  ["EZXLABS_MCP_MAX_TASKS", "ten", "must be an integer"],
  ["EZXLABS_MCP_MAX_TASKS_PER_MINUTE", "-1", "at least 0"],
  ["EZXLABS_MCP_MAX_CONCURRENCY", "0", "at least 1"],
  ["EZXLABS_MCP_DOCS_LANG", "fr", "must be one of"],
  ["EZXLABS_MCP_LOG_LEVEL", "verbose", "must be one of"],
  ["EZXLABS_MCP_OUTPUT_DIR", "results", "must be an absolute path"],
])("rejects %s=%s", (name, value, message) => {
  expect(() => Settings.fromEnv({ [name]: value })).toThrow(SettingsError);
  expect(() => Settings.fromEnv({ [name]: value })).toThrow(message);
});

it("accepts integers the way Python's int() does", () => {
  expect(Settings.fromEnv({ EZXLABS_MCP_MAX_TASKS: "1_000" }).maxTasks).toBe(1000);
  expect(Settings.fromEnv({ EZXLABS_MCP_MAX_TASKS: "+7" }).maxTasks).toBe(7);
  expect(() => Settings.fromEnv({ EZXLABS_MCP_MAX_TASKS: "1.5" })).toThrow("must be an integer");
});

it("reads choices case-insensitively", () => {
  const settings = Settings.fromEnv({
    EZXLABS_MCP_DOCS_LANG: "ZH",
    EZXLABS_MCP_LOG_LEVEL: "debug",
  });

  expect(settings.docsLang).toBe("zh");
  expect(settings.logLevel).toBe("DEBUG");
});

it("reads the output folder, from the home directory with a tilde", () => {
  const outputDir = (value: string) =>
    Settings.fromEnv({ EZXLABS_MCP_OUTPUT_DIR: value }).outputDir;

  expect(outputDir("/srv/results")).toBe("/srv/results");
  expect(outputDir("~/Downloads")).toBe(join(homedir(), "Downloads"));
});

it("lets zero disable the task limits", () => {
  const settings = Settings.fromEnv({
    EZXLABS_MCP_MAX_TASKS: "0",
    EZXLABS_MCP_MAX_TASKS_PER_MINUTE: "0",
  });

  expect([settings.maxTasks, settings.maxTasksPerMinute]).toEqual([0, 0]);
});

it("rejects the captcha key reused as the EzProxy key", () => {
  expect(() =>
    Settings.fromEnv({ EZCAPSOLVER_API_KEY: PROXY_KEY, EZPROXY_API_KEY: PROXY_KEY }),
  ).toThrow("separate key");
});

it("reads the default EzProxy credential", () => {
  const settings = Settings.fromEnv({
    EZPROXY_API_KEY: PROXY_KEY,
    EZXLABS_MCP_EZPROXY_CREDENTIAL: " 30001 ",
  });

  expect(settings.ezproxyCredential).toBe("30001");
});

it.each([
  [
    {
      EZPROXY_API_KEY: PROXY_KEY,
      EZXLABS_MCP_PROXY: "http://user:pass@proxy.example.com:8080",
      EZXLABS_MCP_EZPROXY_CREDENTIAL: "30001",
    },
    "not both",
  ],
  [{ EZXLABS_MCP_EZPROXY_CREDENTIAL: "30001" }, "needs EZPROXY_API_KEY"],
])("checks the default EzProxy credential (%#)", (env, message) => {
  expect(() => Settings.fromEnv(env)).toThrow(message);
});

it("only warns about an odd EzProxy key length", () => {
  const logs = captureLogs();
  try {
    const settings = Settings.fromEnv({ EZPROXY_API_KEY: "short" });

    expect(settings.ezproxyApiKey).toBe("short");
    expect(logs.text()).toContain("38");
  } finally {
    logs.restore();
  }
});

it("masks the keys and the proxy when printed", () => {
  const settings = Settings.fromEnv({
    EZCAPSOLVER_API_KEY: "captcha-secret",
    EZPROXY_API_KEY: PROXY_KEY,
    EZXLABS_MCP_PROXY: "http://user:pass@proxy.example.com:8080",
  });

  const text = String(settings);
  expect(text).not.toContain("captcha-secret");
  expect(text).not.toContain(PROXY_KEY);
  expect(text).not.toContain("pass@");
  expect(text.split("'***'").length - 1).toBe(3);
});
