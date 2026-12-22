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

it("bundles no workflow or hidden examples", () => {
  const root = fileURLToPath(new URL("examples/", DATA_DIR));
  for (const language of LANGUAGES) {
    const names = fileNames(join(root, language));
    expect(
      names.filter((name) => name.includes("challenge")),
      language,
    ).toEqual([]);
    expect(
      names.filter((name) => name.replaceAll("_", "").includes("cloudflaretaskproxyless")),
    ).toEqual([]);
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
