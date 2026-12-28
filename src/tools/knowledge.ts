/**
 * Knowledge tools: free, read-only and usable without an API key.
 *
 * @module
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { type Catalog, loadCatalog, type TaskSpec } from "../catalog.ts";
import { getCloseMatches } from "../difflib.ts";
import {
  codePointLength,
  codePointSlice,
  DOCS_ORIGIN,
  pagePath,
  requireDocsUrl,
  splitSections,
} from "../docs.ts";
import { errorReference, explainCode, suggestCodes, toolError } from "../errors.ts";
import {
  type ExampleIndex,
  installInstructions,
  LANGUAGES,
  type Language,
  loadIndex,
  normalizeLanguage,
  readExample,
  sourceUrl,
} from "../examples.ts";
import { GUIDE_TOPICS, readGuide } from "../guide.ts";
import { pyRepr } from "../python.ts";
import type { Runtime } from "../runtime.ts";
import { hasErrors, validateParams } from "../validation.ts";
import { defineTool, READ_ONLY_LOCAL, READ_ONLY_WEB, type ToolResult } from "./define.ts";

const LIST_DESCRIPTION =
  "List the CAPTCHA task types EzCaptcha can solve. Each entry has the family, a one-line " +
  "summary, whether it runs synchronously or is polled, whether it takes a proxy, how the " +
  "result is bound to the solving environment, the result fields and the documentation URL. " +
  "Free, read-only, no API key needed. Call get_task_schema next for the exact parameters.";

const SCHEMA_DESCRIPTION =
  "Return the parameters of one task type as JSON Schema (wire field names exactly as in the " +
  "API docs, with types, defaults and descriptions), example params, the result fields and " +
  "usage notes. Pass `params` to check them before calling solve_task: missing or mistyped " +
  "fields, malformed proxies and misspelled names are reported with fixes. Free, read-only, " +
  "nothing is sent to the API.";

const EXPLAIN_DESCRIPTION =
  "Explain an error code: what it means, whether retrying helps, whether it risks getting the " +
  "key temporarily blocked, and what to do next. Accepts EzCaptcha API codes (ERROR_...), " +
  "EzProxy codes and the codes of this server's tool errors. Failed tasks are never charged. " +
  "Free, read-only.";

const GUIDE_DESCRIPTION =
  "Read the EzCapSolver agent guide: how to identify a CAPTCHA, find its parameters, use the " +
  "result on the page, troubleshoot failures and write integration code. The same content is " +
  "available as the ezcapsolver://guide resources. Free, read-only.";

const DOCS_DESCRIPTION =
  "Read the official EzCaptcha documentation (docs.ezxlabs.com) as Markdown: API reference " +
  "pages for each task type, createTask, getTaskResult and getBalance, the quick start guide, " +
  "tutorials such as finding reCAPTCHA parameters, and the EzProxy page. Returns the table of " +
  "contents and the requested section, in parts for long pages. Omit `page` to list the pages. " +
  "Free, read-only, no API key needed.";

const EXAMPLE_DESCRIPTION =
  "Return an official, runnable SDK example in Python, Go, JavaScript/TypeScript, Rust or Java " +
  "for a task type, a whole challenge or a general topic (client setup, concurrency, errors, raw " +
  "usage), with the install command and a link to the file in the SDK repository. Use it when " +
  "writing integration code instead of guessing the SDK API. The topic cloudflare_challenge " +
  "clears a Cloudflare challenge page from your own code, without a proxy (Python and " +
  "JavaScript). Omit task_type and topic to list what is available. Free, read-only, no API key " +
  "needed.";

/** The topic to show for a task type whose steps are not meant to be called one by one. */
const WORKFLOW_TOPICS: Readonly<Record<string, string>> = {
  CloudFlareTaskProxyless: "cloudflare_challenge",
};

/** The task type parameter shared by several tools. */
export const TASK_TYPE_PARAM = z
  .string()
  .describe("Task type name, such as 'ReCaptchaV2TaskProxyless'. Case-insensitive.");

/** Register the catalog tools on `server`. */
export function registerKnowledgeTools(server: McpServer, runtime: Runtime): void {
  const catalog = loadCatalog();

  defineTool(
    server,
    {
      name: "list_task_types",
      title: "List CAPTCHA task types",
      description: LIST_DESCRIPTION,
      annotations: READ_ONLY_LOCAL,
      params: {
        search: z
          .string()
          .nullable()
          .default(null)
          .describe(
            "Only list types whose name or family contains this text, for example " +
              "'recaptcha v3', 'turnstile' or 'classification'.",
          ),
        include_hidden: z
          .boolean()
          .default(false)
          .describe("Also list internal types that are not meant to be called directly."),
      },
    },
    ({ search, include_hidden }) => {
      let specs = catalog.listed(include_hidden);
      if (search) {
        const query = search.trim().toLowerCase();
        specs = specs.filter(
          (spec) =>
            spec.taskType.toLowerCase().includes(query) ||
            spec.family.toLowerCase().includes(query),
        );
      }
      return { count: specs.length, task_types: specs.map((spec) => spec.overview()) };
    },
  );

  defineTool(
    server,
    {
      name: "get_task_schema",
      title: "Get task parameters",
      description: SCHEMA_DESCRIPTION,
      annotations: READ_ONLY_LOCAL,
      params: {
        task_type: TASK_TYPE_PARAM,
        params: z
          .record(z.string(), z.unknown())
          .nullable()
          .default(null)
          .describe("Optional parameters to check, keyed by API field name."),
      },
    },
    ({ task_type, params }) => {
      const spec = requireTaskType(catalog, task_type);
      const detail = spec.detail();
      if (params !== null) {
        const issues = validateParams(spec, params, runtime.settings.defaultProxy !== undefined);
        detail["validation"] = { valid: !hasErrors(issues), issues };
      }
      return detail;
    },
  );

  defineTool(
    server,
    {
      name: "explain_error",
      title: "Explain an error code",
      description: EXPLAIN_DESCRIPTION,
      annotations: READ_ONLY_LOCAL,
      params: {
        code: z.string().describe("Error code, such as 'ERROR_ZERO_BALANCE' or 'LIMIT_REACHED'."),
      },
    },
    ({ code }) => {
      const meanings = explainCode(code);
      if (meanings.length > 0) {
        return { code: code.trim().toUpperCase(), documented: true, meanings };
      }
      // Codes outside the reference are worker verdicts on a failed task.
      return {
        code: code.trim(),
        documented: false,
        meanings: [{ api: "captcha worker", ...errorReference().task_failed }],
        similar_codes: suggestCodes(code),
      };
    },
  );

  defineTool(
    server,
    {
      name: "get_guide",
      title: "Read the agent guide",
      description: GUIDE_DESCRIPTION,
      annotations: READ_ONLY_LOCAL,
      params: {
        topic: z.enum(GUIDE_TOPICS).default("overview").describe("Guide topic to read."),
      },
    },
    ({ topic }) => ({ topic, topics: [...GUIDE_TOPICS], content: readGuide(topic) }),
  );

  defineTool(
    server,
    {
      name: "get_docs",
      title: "Read the documentation",
      description: DOCS_DESCRIPTION,
      annotations: READ_ONLY_WEB,
      params: {
        page: z
          .string()
          .nullable()
          .default(null)
          .describe(
            "A slug such as 'recaptcha-v2', 'create-task', 'get-result', 'guide' or 'proxy', " +
              "a task type such as 'HCaptcha', or a docs.ezxlabs.com URL.",
          ),
        section: z
          .string()
          .nullable()
          .default(null)
          .describe("Heading to return, such as 'Body parameters'."),
        lang: z
          .enum(["en", "zh"])
          .nullable()
          .default(null)
          .describe("Language; defaults to the server setting EZXLABS_MCP_DOCS_LANG."),
        offset: z.int().min(0).default(0).describe("Character offset to continue from."),
        limit: z
          .int()
          .min(500)
          .max(20000)
          .default(6000)
          .describe("Maximum number of characters to return."),
      },
    },
    async ({ page, section, lang, offset, limit }) => {
      const reader = runtime.docs();
      const language = lang ?? runtime.settings.docsLang;
      const paths = await reader.sitemap();
      if (!page) return pageList(paths, language);
      const url = resolvePage(catalog, page, language, paths);
      const markdown = await reader.page(url);
      return pagePart(url, markdown, section, offset, limit);
    },
  );

  defineTool(
    server,
    {
      name: "get_sdk_example",
      title: "Get an SDK example",
      description: EXAMPLE_DESCRIPTION,
      annotations: READ_ONLY_LOCAL,
      params: {
        language: z.string().describe("python, go, javascript (or typescript), rust or java."),
        task_type: z
          .string()
          .nullable()
          .default(null)
          .describe("Task type, such as 'CloudFlareTurnstileTask'."),
        topic: z
          .string()
          .nullable()
          .default(null)
          .describe(
            "Example that is not about one task type. A whole challenge in one call, in Python " +
              "and JavaScript: cloudflare_challenge, cloudflare_turnstile_challenge or " +
              "datadome_challenge. General: client_setup, concurrency, logging_and_errors or " +
              "raw_usage (availability varies).",
          ),
      },
    },
    ({ language, task_type, topic }) => {
      const lang = normalizeLanguage(language);
      if (lang === undefined) {
        throw toolError(
          "INVALID_PARAMS",
          `Unsupported language ${pyRepr(language)}; choose one of ${LANGUAGES.join(", ")}.`,
        );
      }
      const entries = loadIndex().examples[lang];
      if (task_type === null && topic === null) {
        return {
          language: lang,
          install: installInstructions(lang),
          task_types: Object.keys(entries.task_types).sort(),
          topics: Object.keys(entries.topics).sort(),
          sdk_version: loadIndex().sources[lang].ref,
        };
      }
      if (task_type !== null) return taskExample(catalog, lang, entries, task_type);
      return topicExample(lang, entries, topic ?? "");
    },
  );
}

/** List the documentation pages of one language. */
function pageList(paths: readonly string[], lang: string): ToolResult {
  const pages = paths
    .filter((path) => path.startsWith("/docs/"))
    .map((path) => {
      const chosen = lang === "zh" && paths.includes(`/zh${path}`) ? `/zh${path}` : path;
      return { page: path.slice("/docs/".length), url: `${DOCS_ORIGIN}${chosen}` };
    });
  return {
    pages,
    hint: "Pass a page's slug, or its last path segment such as 'recaptcha-v2', as `page`.",
  };
}

/** Turn a slug, task type or URL into a docs.ezxlabs.com URL. */
function resolvePage(
  catalog: Catalog,
  page: string,
  lang: "en" | "zh",
  paths: readonly string[],
): string {
  if (page.startsWith("http://") || page.startsWith("https://")) {
    requireDocsUrl(page);
    return page;
  }
  let slug = page;
  const spec = catalog.get(page);
  if (spec !== undefined) {
    if (spec.docSlug === null) {
      throw toolError(
        "NOT_FOUND",
        `${spec.taskType} has no documentation page; get_task_schema describes it.`,
      );
    }
    slug = spec.docSlug;
  }
  const path = pagePath(slug, lang, paths);
  if (path === undefined) {
    const slugs = paths
      .filter((item) => item.startsWith("/docs/"))
      .map((item) => item.slice(item.lastIndexOf("/") + 1));
    const close = getCloseMatches(slug.trim().toLowerCase(), slugs, 3, 0.5);
    const hint = close.length > 0 ? ` Did you mean ${close.join(", ")}?` : "";
    throw toolError(
      "NOT_FOUND",
      `No documentation page ${pyRepr(slug)}.${hint} Omit \`page\` to list the pages.`,
    );
  }
  return `${DOCS_ORIGIN}${path}`;
}

/** Cut the requested section and slice of a page, counting code points. */
function pagePart(
  url: string,
  markdown: string,
  section: string | null,
  offset: number,
  limit: number,
): ToolResult {
  const sections = splitSections(markdown);
  let content = markdown;
  if (section) {
    const wanted = section.trim().toLowerCase();
    const match =
      sections.find((item) => item.title.toLowerCase() === wanted) ??
      sections.find((item) => item.title.toLowerCase().includes(wanted));
    if (match === undefined) {
      const titles = sections.map((item) => item.title).join(", ");
      throw toolError("NOT_FOUND", `No section ${pyRepr(section)}. Sections: ${titles}.`);
    }
    content = codePointSlice(markdown, match.start, match.end);
  }
  const total = codePointLength(content);
  const more = offset + limit < total;
  return {
    url,
    title: sections.find((item) => item.level === 1)?.title ?? null,
    toc: sections.map((item) => ({ level: item.level, title: item.title })),
    section,
    content: codePointSlice(content, offset, offset + limit),
    offset,
    next_offset: more ? offset + limit : null,
    total_chars: total,
  };
}

type LanguageEntries = ExampleIndex["examples"][Language];

/** Return the example of a task type, or the closest one of the same family. */
function taskExample(
  catalog: Catalog,
  lang: Language,
  entries: LanguageEntries,
  taskType: string,
): ToolResult {
  const spec = requireTaskType(catalog, taskType);
  const workflow = WORKFLOW_TOPICS[spec.taskType];
  if (workflow !== undefined && entries.topics[workflow] !== undefined) {
    return topicExample(lang, entries, workflow);
  }
  let path = entries.task_types[spec.taskType];
  let note: string | undefined;
  if (path === undefined) {
    const sibling = catalog
      .listed()
      .find((other) => other.family === spec.family && other.taskType in entries.task_types);
    if (sibling === undefined) {
      throw toolError("NOT_FOUND", `No ${lang} example covers ${spec.taskType} yet.`);
    }
    path = entries.task_types[sibling.taskType] as string;
    note = `No ${lang} example for ${spec.taskType}; this ${sibling.taskType} example is the closest.`;
  }
  return exampleResult(lang, path, { task_type: spec.taskType, note });
}

/** Return the example of a general topic. */
function topicExample(lang: Language, entries: LanguageEntries, topic: string): ToolResult {
  const key = topic
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const path = entries.topics[key];
  if (path === undefined) {
    const available = Object.keys(entries.topics).sort().join(", ");
    throw toolError(
      "INVALID_PARAMS",
      `No ${lang} topic ${pyRepr(topic)}. Available: ${available}.`,
    );
  }
  return exampleResult(lang, path, { topic: key });
}

/** Assemble an example with its install command and source link. */
function exampleResult(
  lang: Language,
  path: string,
  extra: Record<string, string | undefined>,
): ToolResult {
  return {
    language: lang,
    ...Object.fromEntries(Object.entries(extra).filter(([, value]) => value !== undefined)),
    file: path,
    install: installInstructions(lang, extra["topic"]),
    sdk_version: loadIndex().sources[lang].ref,
    source_url: sourceUrl(lang, path),
    code: readExample(lang, path),
  };
}

/**
 * Look up a task type or throw the unknown-type tool error with suggestions.
 *
 * @throws ToolError when the type is unknown.
 */
export function requireTaskType(catalog: Catalog, taskType: string): TaskSpec {
  const spec = catalog.get(taskType);
  if (spec !== undefined) return spec;
  const suggestions = catalog.suggest(taskType);
  const hint = suggestions.length > 0 ? ` Did you mean ${suggestions.join(", ")}?` : "";
  throw toolError(
    "UNKNOWN_TASK_TYPE",
    `Unknown task type ${pyRepr(taskType)}.${hint} Call list_task_types to see every type.`,
    { suggestions: suggestions.length > 0 ? suggestions : undefined },
  );
}
