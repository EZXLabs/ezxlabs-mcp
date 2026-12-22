import { KNOWN_TASK_TYPES } from "ezcapsolver-js";
import { expect, it } from "vitest";
import { loadCatalog, type TaskSpec } from "../src/catalog.ts";
import { TASK_META } from "../src/task-meta.ts";

const catalog = loadCatalog();

/** Look a type up, failing the test when it is missing. */
function specOf(taskType: string): TaskSpec {
  const spec = catalog.get(taskType);
  expect(spec).toBeDefined();
  return spec as TaskSpec;
}

it("has every SDK task type", () => {
  expect(new Set(catalog.listed(true).map((spec) => spec.taskType))).toEqual(
    new Set(KNOWN_TASK_TYPES),
  );
});

it("has hand-written metadata for every task type", () => {
  expect(new Set(Object.keys(TASK_META))).toEqual(new Set(KNOWN_TASK_TYPES));
});

it("describes every field and result field", () => {
  for (const spec of catalog.listed(true)) {
    for (const field of spec.fields)
      expect(field.description, `${spec.taskType}.${field.wire}`).toBeTruthy();
    for (const [name, description] of spec.solutionFields) {
      expect(description, `${spec.taskType} result ${name}`).toBeTruthy();
    }
  }
});

it("has a doc page for every type known to have one", () => {
  const withoutPage = catalog
    .listed(true)
    .filter((spec) => !spec.docSlug)
    .map((spec) => spec.taskType);

  expect(new Set(withoutPage)).toEqual(
    new Set(["HCaptchaClassification", "CloudFlareTaskProxyless"]),
  );
});

it("hides the multi-step Cloudflare type", () => {
  const listed = new Set(catalog.listed().map((spec) => spec.taskType));

  expect(listed.has("CloudFlareTaskProxyless")).toBe(false);
  expect(listed.size).toBe(23);
});

it("follows the wire format for reCAPTCHA v2 fields", () => {
  const spec = specOf("ReCaptchaV2TaskProxyless");

  const schema = spec.inputSchema() as { required: string[]; properties: Record<string, unknown> };
  expect(schema.required).toEqual(["websiteURL", "websiteKey"]);
  expect(schema.properties["isInvisible"]).toEqual({
    type: "boolean",
    description: "Whether the challenge uses invisible mode.",
    default: false,
  });
  expect(spec.field("proxy")?.secret).toBe(true);
  expect(spec.proxy).toBe("optional");
  expect(spec.mode).toBe("polling");
  expect(spec.docUrl).toBe("https://docs.ezxlabs.com/docs/captcha/api/recaptcha-v2");
});

it("gives variants the descriptions of their model", () => {
  expect(
    specOf("ReCaptchaV3EnterpriseTaskProxylessS9").field("websiteKey")?.description,
  ).toBeTruthy();
});

it("matches the contract's proxy requirements", () => {
  const required = catalog
    .listed()
    .filter((spec) => spec.proxy === "required")
    .map((spec) => spec.taskType);

  expect(new Set(required)).toEqual(new Set(["CloudFlare5STask", "TlsTask"]));
  expect(specOf("FuncaptchaTaskProxyless").proxyFormat).toBe("fun");
});

it("turns enums into JSON Schema enums", () => {
  const properties = specOf("DataDomeTagsTaskProxyless").inputSchema()["properties"] as Record<
    string,
    { type: string; enum: string[] }
  >;

  expect(properties["jstype"]?.type).toBe("string");
  expect(new Set(properties["jstype"]?.enum)).toEqual(new Set(["ch", "le"]));
});

it("matches the SDK's modes for sync types", () => {
  const sync = new Set(
    catalog
      .listed(true)
      .filter((spec) => spec.mode === "sync")
      .map((spec) => spec.taskType),
  );

  expect(sync.size).toBe(10);
  expect(sync.has("TlsTask")).toBe(true);
  expect(sync.has("HCaptcha")).toBe(false);
});

it("reports binding requirements", () => {
  expect(specOf("CloudFlare5STask").binding).toEqual({
    same_ip: true,
    same_user_agent: true,
    same_tls_fingerprint: true,
  });
  // The token comes back with the User-Agent the worker used.
  const recaptcha = specOf("ReCaptchaV2TaskProxyless");
  expect(recaptcha.binding.same_user_agent).toBe(true);
  expect(recaptcha.binding.same_ip).toBe(false);
});

it("looks types up case-insensitively", () => {
  expect(catalog.get(" recaptchav2taskproxyless ")).toBe(catalog.get("ReCaptchaV2TaskProxyless"));
});

it("suggests types for misspelled and partial names", () => {
  expect(catalog.suggest("ReCaptchaV2Proxyless")).toContain("ReCaptchaV2TaskProxyless");
  expect(catalog.suggest("turnstile")).toEqual(["CloudFlareTurnstileTask"]);
  expect(catalog.suggest("HCapcha")).toEqual(["HCaptcha"]);
  expect(catalog.suggest("ImageToTextTask")).toEqual([]);
  expect(catalog.suggest("  ")).toEqual([]);
});

// The shared "TaskProxyless" suffix used to outweigh the CAPTCHA name itself.
it.each([
  ["TurnstileTaskProxyless", "CloudFlareTurnstileTask"],
  ["AntiTurnstileTaskProxyLess", "CloudFlareTurnstileTask"],
  ["HCaptchaTaskProxyless", "HCaptcha"],
  ["DataDomeSliderTask", "DataDomeTaskProxyless"],
  ["RecaptchaV2EnterpriseTask", "ReCaptchaV2EnterpriseTaskProxyless"],
  ["reCAPTCHA v2", "ReCaptchaV2TaskProxyless"],
  ["TlsForwardTask", "TlsTask"],
])("suggests the right type first for %s", (guess, best) => {
  expect(catalog.suggest(guess)[0]).toBe(best);
});

it("skips hidden types in suggestions", () => {
  const suggestions = catalog.suggest("AntiCloudflareTask");

  expect(new Set(suggestions)).toEqual(new Set(["CloudFlareTurnstileTask", "CloudFlare5STask"]));
  expect(suggestions).not.toContain("CloudFlareTaskProxyless");
});

it("covers the required fields in example params", () => {
  for (const spec of catalog.listed()) {
    expect(new Set(Object.keys(spec.exampleParams()))).toEqual(
      new Set(spec.inputSchema()["required"] as string[]),
    );
  }
});
