/**
 * Official SDK examples, bundled by `scripts/sync-examples.ts`.
 *
 * Each language's examples come from that SDK's release tag, so the code
 * always matches a version users can install.
 *
 * @module
 */

import { readDataJson, readDataText } from "./paths.ts";

/** Languages with an official SDK. */
export const LANGUAGES = ["python", "go", "javascript", "rust", "java"] as const;

/** One of {@link LANGUAGES}. */
export type Language = (typeof LANGUAGES)[number];

const ALIASES: Readonly<Record<string, Language>> = {
  py: "python",
  golang: "go",
  js: "javascript",
  node: "javascript",
  nodejs: "javascript",
  ts: "javascript",
  typescript: "javascript",
  rs: "rust",
};

const INSTALL: Readonly<Record<Exclude<Language, "java">, string>> = {
  python: "pip install ezcapsolver-py",
  go: "go get github.com/EZXLabs/ezcapsolver-go",
  javascript: "npm install ezcapsolver-js",
  rust: "cargo add ezcapsolver-rs",
};

/** The topics that run a whole challenge in one call, with the Python extra each needs. */
const WORKFLOW_EXTRAS: Readonly<Record<string, string>> = {
  cloudflare_challenge: "cf",
  cloudflare_turnstile_challenge: "cf",
  datadome_challenge: "dd",
};

/** Where one language's examples were copied from. */
export interface ExampleSource {
  repository: string;
  ref: string;
  commit: string;
  examples_dir: string;
}

/** `data/examples/index.json`, as written by the sync script. */
export interface ExampleIndex {
  sources: Record<Language, ExampleSource>;
  examples: Record<
    Language,
    {
      /** Wire task type name to example path. */
      task_types: Record<string, string>;
      /** Topic name, such as `client_setup`, to example path. */
      topics: Record<string, string>;
    }
  >;
}

let index: ExampleIndex | undefined;

/** Load the example index written by the sync script. */
export function loadIndex(): ExampleIndex {
  index ??= readDataJson<ExampleIndex>("examples/index.json");
  return index;
}

/** Map a language name or common alias to a supported language key. */
export function normalizeLanguage(value: string): Language | undefined {
  const lowered = value.trim().toLowerCase();
  const key = ALIASES[lowered] ?? lowered;
  return (LANGUAGES as readonly string[]).includes(key) ? (key as Language) : undefined;
}

/**
 * Return how to add the SDK of `language` to a project.
 *
 * @param language - Language of the SDK.
 * @param topic - Topic of the example to run. The workflow examples also need
 *   an HTTP client with a browser's TLS fingerprint.
 */
export function installInstructions(language: Language, topic?: string): string {
  const extra = topic === undefined ? undefined : WORKFLOW_EXTRAS[topic];
  if (extra !== undefined && language === "python") {
    return `pip install "ezcapsolver-py[${extra}]"`;
  }
  if (extra !== undefined && language === "javascript") return `${INSTALL.javascript} lkrequest-js`;
  if (language === "java") {
    const version = loadIndex().sources.java.ref.replace(/^v/, "");
    return (
      "Maven: <dependency><groupId>com.ezxlabs</groupId>" +
      `<artifactId>ezcapsolver-java</artifactId><version>${version}</version></dependency>`
    );
  }
  return INSTALL[language];
}

/** Return the source of one bundled example. */
export function readExample(language: Language, relativePath: string): string {
  return readDataText(`examples/${language}/${relativePath}`);
}

/** Return the URL of an example in its SDK repository at the synced tag. */
export function sourceUrl(language: Language, relativePath: string): string {
  const source = loadIndex().sources[language];
  return `${source.repository}/blob/${source.ref}/${source.examples_dir}/${relativePath}`;
}
