import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { loadCatalog } from "../src/catalog.ts";
import {
  installInstructions,
  LANGUAGES,
  loadIndex,
  normalizeLanguage,
  readExample,
} from "../src/examples.ts";
import { DATA_DIR } from "../src/paths.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { call, errorOf, structured, withClient } from "./helpers.ts";

/** Every file name below a directory, lowercased. */
function fileNames(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    return statSync(path).isDirectory() ? fileNames(path) : [name.toLowerCase()];
  });
}

it("has an example of every listed task type in every language", () => {
  const listed = new Set(
    loadCatalog()
      .listed()
      .map((spec) => spec.taskType),
  );

  for (const language of LANGUAGES) {
    expect(new Set(Object.keys(loadIndex().examples[language].task_types)), language).toEqual(
      listed,
    );
  }
});

it("records public URLs and release tags as sources", () => {
  for (const [language, source] of Object.entries(loadIndex().sources)) {
    expect(source.repository.startsWith("https://github.com/EZXLabs/"), language).toBe(true);
    expect(source.ref.startsWith("v"), language).toBe(true);
    expect(source.commit, language).toBeTruthy();
  }
});

it("bundles workflow examples only where the SDK documents them, and no hidden ones", () => {
  const root = fileURLToPath(new URL("examples/", DATA_DIR));
  const workflows = ["cloudflarechallenge", "cloudflareturnstilechallenge", "datadomechallenge"];
  for (const language of LANGUAGES) {
    const names = fileNames(join(root, language)).map((name) =>
      name.replace(/\.\w+$/, "").replace(/[_-]/g, ""),
    );
    const documented = language === "python" || language === "javascript";
    expect(names.filter((name) => name.includes("challenge")).sort(), language).toEqual(
      documented ? workflows : [],
    );
    expect(names, language).not.toContain("cloudflaretaskproxyless");
  }
});

it("never mentions internal details in bundled examples", () => {
  for (const language of LANGUAGES) {
    const entries = loadIndex().examples[language];
    for (const path of [...Object.values(entries.task_types), ...Object.values(entries.topics)]) {
      expect(readExample(language, path).toLowerCase(), `${language}/${path}`).not.toContain(
        "x-api-key",
      );
    }
  }
});

it("maps language aliases and gives install commands", () => {
  expect(normalizeLanguage("TypeScript")).toBe("javascript");
  expect(normalizeLanguage("golang")).toBe("go");
  expect(normalizeLanguage("cobol")).toBeUndefined();
  expect(installInstructions("python")).toBe("pip install ezcapsolver-py");
  const version = loadIndex().sources.java.ref.replace(/^v/, "");
  expect(installInstructions("java")).toContain(`<version>${version}</version>`);
});

it("serves examples through get_sdk_example", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const example = structured(
      await call(client, "get_sdk_example", { language: "python", task_type: "hcaptcha" }),
    );
    const topic = structured(
      await call(client, "get_sdk_example", { language: "rs", topic: "Raw usage" }),
    );
    const listing = structured(await call(client, "get_sdk_example", { language: "java" }));
    const badLanguage = errorOf(
      await call(client, "get_sdk_example", { language: "cobol", topic: "x" }),
    );
    const badTopic = errorOf(
      await call(client, "get_sdk_example", { language: "go", topic: "magic" }),
    );

    expect(example["task_type"]).toBe("HCaptcha");
    expect(String(example["code"])).toContain("ezcapsolver");
    expect(String(example["source_url"]).endsWith(String(example["file"]))).toBe(true);
    expect(topic["topic"]).toBe("raw_usage");
    expect(listing["task_types"]).toHaveLength(23);
    expect(badLanguage["code"]).toBe("INVALID_PARAMS");
    expect(String(badTopic["message"])).toContain("client_setup");
  });
});

it("gives the workflow examples an install command that covers what they import", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const install = async (language: string, topic: string) => {
      const example = structured(await call(client, "get_sdk_example", { language, topic }));
      return [example["install"], String(example["code"]).includes("lkrequest")];
    };

    expect(await install("python", "cloudflare_challenge")).toEqual([
      'pip install "ezcapsolver-py[cf]"',
      true,
    ]);
    expect(await install("python", "cloudflare-turnstile-challenge")).toEqual([
      'pip install "ezcapsolver-py[cf]"',
      true,
    ]);
    expect((await install("python", "datadome_challenge"))[0]).toBe(
      'pip install "ezcapsolver-py[dd]"',
    );
    expect(await install("ts", "cloudflare_challenge")).toEqual([
      "npm install ezcapsolver-js lkrequest-js",
      true,
    ]);
    expect(await install("python", "raw_usage")).toEqual(["pip install ezcapsolver-py", false]);
    expect(await install("js", "raw_usage")).toEqual(["npm install ezcapsolver-js", false]);
  });
});

it("answers CloudFlareTaskProxyless with the workflow, or the closest example without one", async () => {
  await withClient(buildServer(Settings.fromEnv({})), async (client) => {
    const example = async (language: string) =>
      structured(
        await call(client, "get_sdk_example", { language, task_type: "CloudFlareTaskProxyless" }),
      );
    const python = await example("python");
    const go = await example("go");

    expect(python["topic"]).toBe("cloudflare_challenge");
    expect(String(python["code"])).toContain("solve_cloudflare_challenge(");
    expect(python["note"]).toBeUndefined();
    expect(go["file"]).toBe("cloudflare/cloudflare_5s_task.go");
    expect(String(go["note"])).toContain("closest");
  });
});
