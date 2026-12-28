/**
 * Copy the official SDK examples into the package, from each SDK's release tag.
 *
 * Run from the repository root, with the five SDK repositories checked out next
 * to it (`../ezcaptcha-sdk-<lang>`):
 *
 *     pnpm run sync:examples
 *     pnpm run sync:examples --ref rust=v0.1.1
 *
 * Files are read with `git show <tag>:<path>`, never from the working tree, so
 * an SDK checked out on a feature branch cannot leak unreleased code into the
 * package. Workflow examples (`*challenge*`) are taken only from the SDKs whose
 * README documents them; examples of task types the catalog hides stay out.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadCatalog } from "../src/catalog.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TARGET = join(ROOT, "data", "examples");

/** Where one language keeps its examples. */
interface Source {
  /** Language key used by the get_sdk_example tool. */
  language: string;
  /** Directory name of the SDK checkout. */
  repoDir: string;
  /** Examples directory inside that repository. */
  examplesDir: string;
  /** File extension of the examples. */
  suffix: string;
  /** Whether to take the workflow examples: the SDK's README has to document them. */
  workflows: boolean;
}

const SOURCES: readonly Source[] = [
  {
    language: "python",
    repoDir: "ezcaptcha-sdk-python",
    examplesDir: "examples",
    suffix: ".py",
    workflows: true,
  },
  {
    language: "go",
    repoDir: "ezcaptcha-sdk-go",
    examplesDir: "examples",
    suffix: ".go",
    workflows: false,
  },
  {
    language: "javascript",
    repoDir: "ezcaptcha-sdk-js",
    examplesDir: "examples",
    suffix: ".ts",
    workflows: true,
  },
  {
    language: "rust",
    repoDir: "ezcaptcha-sdk-rust",
    examplesDir: "examples",
    suffix: ".rs",
    workflows: false,
  },
  {
    language: "java",
    repoDir: "ezcaptcha-sdk-java",
    examplesDir: "src/main/java/com/ezxlabs/ezcapsolver/examples",
    suffix: ".java",
    workflows: false,
  },
];

type LanguageIndex = { task_types: Record<string, string>; topics: Record<string, string> };

/** Sync every language and write the index. */
function main(argv: readonly string[]): number {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      workspace: { type: "string", default: dirname(ROOT) },
      ref: { type: "string", multiple: true, default: [] },
    },
  });
  const refs = Object.fromEntries(
    (values.ref ?? []).map((item) => {
      const separator = item.indexOf("=");
      return [item.slice(0, separator), item.slice(separator + 1)];
    }),
  );
  const catalog = loadCatalog();
  const listed = new Map(catalog.listed().map((spec) => [key(spec.taskType), spec.taskType]));
  const hidden = new Set(
    catalog
      .listed(true)
      .map((spec) => key(spec.taskType))
      .filter((name) => !listed.has(name)),
  );

  rmSync(TARGET, { recursive: true, force: true });
  const sources: Record<string, Record<string, string>> = {};
  const examples: Record<string, LanguageIndex> = {};
  SOURCES.forEach((source, position) => {
    const repo = join(values.workspace, source.repoDir);
    const ref = refs[source.language] || latestTag(repo);
    console.error(
      `[${position + 1}/${SOURCES.length}] ${source.language} from ${basename(repo)}@${ref}`,
    );
    examples[source.language] = syncLanguage(source, repo, ref, listed, hidden);
    sources[source.language] = {
      repository: repositoryUrl(repo),
      examples_dir: source.examplesDir,
      ref,
      commit: git(repo, "rev-parse", "--short", `${ref}^{commit}`).trim(),
    };
  });
  const index = sortKeys({ sources, examples });
  writeFileSync(join(TARGET, "index.json"), `${JSON.stringify(index, null, 2)}\n`);
  console.error("wrote data/examples/index.json");
  return 0;
}

/** Copy one language's examples and return its task type and topic index. */
function syncLanguage(
  source: Source,
  repo: string,
  ref: string,
  listed: ReadonlyMap<string, string>,
  hidden: ReadonlySet<string>,
): LanguageIndex {
  const files = git(repo, "ls-tree", "-r", "--name-only", ref, "--", source.examplesDir)
    .split("\n")
    .filter((line) => line !== "");
  const taskTypes: Record<string, string> = {};
  const topics: Record<string, string> = {};
  for (const file of files.sort()) {
    if (!file.endsWith(source.suffix)) continue;
    const stem = basename(file, extname(file));
    const name = key(stem);
    if (hidden.has(name) || (name.includes("challenge") && !source.workflows)) continue;
    const relative = posix.relative(source.examplesDir, file);
    const destination = join(TARGET, source.language, relative);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, git(repo, "show", `${ref}:${file}`));
    const taskType = listed.get(name);
    if (taskType !== undefined) taskTypes[taskType] = relative;
    else topics[snake(stem)] = relative;
  }
  console.error(
    `    ${Object.keys(taskTypes).length} task type examples, ${Object.keys(topics).length} topics`,
  );
  return { task_types: taskTypes, topics };
}

/** Return the newest version tag of a repository. */
function latestTag(repo: string): string {
  const [tag] = git(repo, "tag", "--list", "v*", "--sort=-v:refname")
    .split("\n")
    .filter((line) => line !== "");
  if (tag === undefined) throw new Error(`${repo} has no version tag`);
  return tag;
}

/**
 * Return the public GitHub URL of a repository's origin.
 *
 * The origin may use an SSH host alias from the local `~/.ssh/config`; only
 * the `owner/name` part is kept, so no local setup leaks into the package.
 */
function repositoryUrl(repo: string): string {
  const url = git(repo, "remote", "get-url", "origin").trim();
  const match = /[:/]([^/:]+\/[^/]+?)(?:\.git)?$/.exec(url);
  if (match === null) throw new Error(`cannot parse the origin of ${repo}: ${url}`);
  return `https://github.com/${match[1]}`;
}

/** Run a git command in `repo` and return its standard output. */
function git(repo: string, ...args: string[]): string {
  return execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
}

/** Normalise a file stem or task type for matching: lowercase alphanumerics only. */
function key(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Convert a CamelCase, kebab-case or snake_case stem to snake_case. */
function snake(name: string): string {
  const spaced = name.replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_");
  return spaced
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
}

/** Return a copy of a JSON value with object keys sorted, like `json.dumps(sort_keys=True)`. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((name) => [name, sortKeys((value as Record<string, unknown>)[name])]),
  );
}

process.exitCode = main(process.argv.slice(2));
