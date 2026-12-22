import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadCatalog, type ProxyFormat, type TaskSpec } from "../src/catalog.ts";
import { urlsplit } from "../src/urls.ts";
import { checkProxy, hasErrors, validateParams } from "../src/validation.ts";

const catalog = loadCatalog();
const SECRET = "s3cr3t-pass";

/** Look a type up, failing the test when it is missing. */
function specOf(taskType: string): TaskSpec {
  const spec = catalog.get(taskType);
  expect(spec).toBeDefined();
  return spec as TaskSpec;
}

/** Valid reCAPTCHA parameters with some overridden. */
function recaptcha(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { websiteURL: "https://example.com/login", websiteKey: "key", ...overrides };
}

it("finds no issues in valid params", () => {
  expect(validateParams(specOf("ReCaptchaV2TaskProxyless"), recaptcha())).toEqual([]);
});

it("treats a missing required field as an error", () => {
  const issues = validateParams(specOf("ReCaptchaV2TaskProxyless"), {
    websiteURL: "https://a.com/",
  });

  expect(hasErrors(issues)).toBe(true);
  expect(issues[0]?.field).toBe("websiteKey");
  expect(issues[0]?.message).toContain("Missing required parameter");
});

it("counts null as missing", () => {
  const issues = validateParams(
    specOf("ReCaptchaV2TaskProxyless"),
    recaptcha({ websiteKey: null }),
  );

  expect(issues.map((issue) => issue.field)).toEqual(["websiteKey"]);
});

it("treats a wrong type as an error", () => {
  const issues = validateParams(
    specOf("ReCaptchaV2TaskProxyless"),
    recaptcha({ isInvisible: "yes" }),
  );

  expect(issues[0]?.field).toBe("isInvisible");
  expect(issues[0]?.message).toBe("Expected boolean, got string.");
});

it("checks enum values", () => {
  const params = { ddk: "k", jstype: "xx", referer: "https://a.com/", ua: "UA" };

  const issues = validateParams(specOf("DataDomeTagsTaskProxyless"), params);

  expect(issues.map((issue) => issue.field)).toEqual(["jstype"]);
  expect(issues[0]?.message).toContain("'ch'");
});

it.each([
  ["websiteUrl", "websiteURL"],
  ["website_url", "websiteURL"],
  ["websitekey", "websiteKey"],
])("suggests the wire name for %s", (key, suggestion) => {
  const params = recaptcha();
  const original = key.toLowerCase().includes("url") ? "websiteURL" : "websiteKey";
  params[key] = params[original];
  delete params[original];

  const issues = validateParams(specOf("ReCaptchaV2TaskProxyless"), params);

  const warnings = issues.filter((issue) => issue.severity === "warning");
  expect(warnings).toHaveLength(1);
  expect(warnings[0]?.message).toContain(`Did you mean '${suggestion}'?`);
});

it("only warns about an unknown field without a close match", () => {
  const issues = validateParams(specOf("ReCaptchaV2TaskProxyless"), recaptcha({ somethingNew: 1 }));

  expect(hasErrors(issues)).toBe(false);
  expect(issues[0]?.message).toContain("sent to the API as-is");
});

it("requires absolute http URLs in URL fields", () => {
  const issues = validateParams(
    specOf("ReCaptchaV2TaskProxyless"),
    recaptcha({ websiteURL: "example.com" }),
  );

  expect(issues[0]?.field).toBe("websiteURL");
});

it("reports a required proxy with the default proxy hint", () => {
  const issues = validateParams(specOf("CloudFlare5STask"), { websiteURL: "https://a.com/" });

  expect(issues[0]?.field).toBe("proxy");
  expect(issues[0]?.message).toContain("use_default_proxy");
});

it("lets the default proxy satisfy a required proxy", () => {
  const issues = validateParams(specOf("CloudFlare5STask"), { websiteURL: "https://a.com/" }, true);

  expect(issues).toEqual([]);
});

it("flags a proxy on a proxyless type", () => {
  const issues = validateParams(specOf("PerimeterX"), {
    websiteKey: "k",
    proxy: "http://u:p@1.2.3.4:80",
  });

  expect(issues[0]?.field).toBe("proxy");
  expect(issues[0]?.message).toContain("does not take a proxy");
});

it.each([
  "http://user:pass@proxy.example.com:8080",
  "https://user:pass@1.2.3.4:443",
  "socks5://user:p%40ss@proxy.example.com:1080",
])("accepts the normal proxy %s", (proxy) => {
  expect(checkProxy(proxy, "normal")).toBeUndefined();
});

it.each([
  ["proxy.example.com:8080", "Expected protocol://"],
  ["http://proxy.example.com:8080", "username and password"],
  ["http://user:@proxy.example.com:8080", "both username and password"],
  ["ftp://user:pass@proxy.example.com:21", "http, https or socks5"],
  ["http://user:pass@192.168.1.10:8080", "public address"],
  ["http://user:pass@127.0.0.1:8080", "public address"],
  ["http://user:pass@proxy.example.com:70000", "between 1 and 65535"],
  ["http://user:pass@proxy.example.com", "port is missing"],
])("rejects the normal proxy %s", (proxy, message) => {
  expect(checkProxy(proxy, "normal")).toContain(message);
});

it.each(["http://proxy.example.com:8080:user:pass", "http:proxy.example.com:8080:user:pass"])(
  "accepts the FunCaptcha proxy %s",
  (proxy) => {
    expect(checkProxy(proxy, "fun")).toBeUndefined();
  },
);

it("rejects the normal format for FunCaptcha", () => {
  expect(checkProxy("http://user:pass@proxy.example.com:8080", "fun")).toContain(
    "protocol://host:port:username:password",
  );
});

// EzProxy hands out socks5h by default, but the service does not accept it yet.
it.each([
  ["socks5h://ez_k7m9q2x4:secret@proxy.ezxlabs.com:39082", "normal"],
  ["socks5h://proxy.ezxlabs.com:39082:ez_k7m9q2x4:secret", "fun"],
] as const)("rejects socks5h with a hint (%s)", (proxy, proxyFormat: ProxyFormat) => {
  expect(checkProxy(proxy, proxyFormat)).toContain("does not accept socks5h");
});

it("never echoes the proxy in messages", () => {
  for (const proxy of [
    `http://user:${SECRET}@10.0.0.1:80`,
    `bad-${SECRET}`,
    `ftp://u:${SECRET}@h:1`,
  ]) {
    for (const proxyFormat of ["normal", "fun"] as const) {
      const problem = checkProxy(proxy, proxyFormat);
      expect(problem === undefined || !problem.includes(SECRET)).toBe(true);
    }
  }
  const issues = validateParams(
    specOf("ReCaptchaV2TaskProxyless"),
    recaptcha({ proxy: `http://u:${SECRET}@10.0.0.1:80` }),
  );
  expect(issues.length).toBeGreaterThan(0);
  expect(issues.every((issue) => !issue.message.includes(SECRET))).toBe(true);
});

describe("urlsplit", () => {
  // Generated by Python's urllib.parse.urlsplit.
  const cases = JSON.parse(
    readFileSync(new URL("fixtures/urlsplit-cases.json", import.meta.url), "utf8"),
  ) as Array<Record<string, string | null> & { url: string }>;

  it.each(cases.map((item) => [item.url, item] as const))("splits %j like Python", (url, item) => {
    const { url: _url, hostname, ...parts } = item;
    expect(urlsplit(url)).toEqual({ ...parts, hostname: hostname ?? undefined });
  });
});
