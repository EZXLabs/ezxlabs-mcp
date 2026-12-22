import { expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { call, errorOf, structured, withClient } from "./helpers.ts";

const server = () => buildServer(Settings.fromEnv({}));

it("marks the knowledge tools read-only", async () => {
  await withClient(server(), async (client) => {
    const tools = new Map((await client.listTools()).tools.map((tool) => [tool.name, tool]));

    for (const name of ["list_task_types", "get_task_schema"]) {
      expect(tools.get(name)?.annotations?.readOnlyHint).toBe(true);
      expect(tools.get(name)?.description).toBeTruthy();
    }
  });
});

it("lists task types", async () => {
  await withClient(server(), async (client) => {
    const everything = structured(await call(client, "list_task_types"));
    const hidden = structured(await call(client, "list_task_types", { include_hidden: true }));
    const v3 = structured(await call(client, "list_task_types", { search: "recaptcha v3" }));

    expect(everything["count"]).toBe(23);
    expect(hidden["count"]).toBe(24);
    expect(v3["count"]).toBe(4);
    const first = (v3["task_types"] as Array<Record<string, unknown>>)[0] ?? {};
    for (const key of ["task_type", "mode", "proxy", "binding_requirements", "doc_url"]) {
      expect(first).toHaveProperty(key);
    }
  });
});

it("returns a task schema", async () => {
  await withClient(server(), async (client) => {
    const detail = structured(
      await call(client, "get_task_schema", { task_type: "cloudflareturnstiletask" }),
    );

    expect(detail["task_type"]).toBe("CloudFlareTurnstileTask");
    expect((detail["params_schema"] as Record<string, unknown>)["required"]).toEqual([
      "websiteURL",
      "websiteKey",
    ]);
    expect(String((detail["example_params"] as Record<string, unknown>)["websiteURL"])).toMatch(
      /^https:\/\//,
    );
    expect(detail).not.toHaveProperty("validation");
  });
});

it("validates params in get_task_schema", async () => {
  await withClient(server(), async (client) => {
    const detail = structured(
      await call(client, "get_task_schema", {
        task_type: "HCaptcha",
        params: { websiteUrl: "https://a.com/" },
      }),
    );

    const validation = detail["validation"] as { valid: boolean; issues: Array<{ field: string }> };
    expect(validation.valid).toBe(false);
    const fields = new Set(validation.issues.map((issue) => issue.field));
    for (const field of ["websiteURL", "websiteKey", "websiteUrl"])
      expect(fields.has(field)).toBe(true);
  });
});

it("suggests types for an unknown task type", async () => {
  await withClient(server(), async (client) => {
    const error = errorOf(await call(client, "get_task_schema", { task_type: "Turnstile" }));

    expect(error["code"]).toBe("UNKNOWN_TASK_TYPE");
    expect(error["suggestions"]).toEqual(["CloudFlareTurnstileTask"]);
    expect(error["retryable"]).toBe(false);
  });
});
