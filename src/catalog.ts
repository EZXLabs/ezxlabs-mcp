/**
 * Task catalog built from the SDK's task models.
 *
 * Field names, types, optionality and descriptions come from ezcapsolver-js
 * through `data/catalog.json` (see `scripts/generate-catalog.ts`), so the
 * catalog matches the SDK. What the SDK's types cannot express lives in
 * `task-meta.ts`: the task family, the documentation page, how the result must
 * be used, integer fields and defaults.
 *
 * @module
 */

import { taskMode } from "ezcapsolver-js";
import { getCloseMatches } from "./difflib.ts";
import { readDataJson } from "./paths.ts";
import {
  ATTRIBUTE_ALIASES,
  FIELD_DEFAULTS,
  INTEGER_FIELDS,
  SECRET_FIELDS,
  TASK_META,
  type TaskMeta,
} from "./task-meta.ts";

/** Base URL of the documentation site. */
export const DOCS_BASE_URL = "https://docs.ezxlabs.com";

/** Whether a type requires, accepts or rejects a proxy. */
export type ProxySupport = "required" | "optional" | "unsupported";

/** Proxy string format a type expects. */
export type ProxyFormat = "normal" | "fun";

/** A JSON Schema fragment. */
export type JsonSchema = Record<string, unknown>;

const UA_FIELDS: ReadonlySet<string> = new Set(["ua", "user_agent", "useragent"]);

/** One request parameter of a task type. */
export interface FieldSpec {
  /** Name on the wire, as written in the API documentation. */
  wire: string;
  /** The Python SDK's attribute name for it, recognised in suggestions. */
  attribute: string;
  /** JSON Schema of the value, without description or default. */
  schema: JsonSchema;
  /** Whether the parameter must be present. */
  required: boolean;
  /** Default value; `null` when there is none. */
  default: unknown;
  /** Whether the value is a credential that must never be echoed. */
  secret: boolean;
  /** Human-readable description from the SDK. */
  description: string;
}

/** Return the full JSON Schema of a parameter. */
export function fieldJsonSchema(field: FieldSpec): JsonSchema {
  const schema: JsonSchema = { ...field.schema };
  if (field.description) schema["description"] = field.description;
  if (field.default !== null && field.default !== undefined) schema["default"] = field.default;
  return schema;
}

/** How the result is bound to the environment it was solved in. */
export interface Binding {
  /** Follow-up requests must come from the IP used while solving. */
  same_ip: boolean;
  /** Follow-up requests must send the User-Agent used while solving. */
  same_user_agent: boolean;
  /** Follow-up requests must use a matching TLS fingerprint. */
  same_tls_fingerprint: boolean;
}

/** Everything an agent needs to call one task type. */
export class TaskSpec {
  /** Wire name of the task type. */
  readonly taskType: string;
  /** Endpoint the service serves this type on. */
  readonly mode: "sync" | "polling";
  /** One-line description. */
  readonly summary: string;
  /** CAPTCHA family the type belongs to. */
  readonly family: string;
  /** Slug of the API reference page, if there is one. */
  readonly docSlug: string | null;
  /** Whether the type requires, accepts or rejects a proxy. */
  readonly proxy: ProxySupport;
  /** Proxy string format the type expects. */
  readonly proxyFormat: ProxyFormat;
  /** Whether the type is left out of listings by default. */
  readonly hidden: boolean;
  /** How the result is bound to the solving environment. */
  readonly binding: Binding;
  /** Extra guidance for using this type. */
  readonly note: string;
  /** Request parameters. */
  readonly fields: readonly FieldSpec[];
  /** Result fields as `[wire name, description]` pairs. */
  readonly solutionFields: ReadonlyArray<readonly [string, string]>;

  /** Assemble a spec from its parts. */
  constructor(
    parts: Omit<
      TaskSpec,
      "docUrl" | "field" | "inputSchema" | "exampleParams" | "overview" | "detail"
    >,
  ) {
    this.taskType = parts.taskType;
    this.mode = parts.mode;
    this.summary = parts.summary;
    this.family = parts.family;
    this.docSlug = parts.docSlug;
    this.proxy = parts.proxy;
    this.proxyFormat = parts.proxyFormat;
    this.hidden = parts.hidden;
    this.binding = parts.binding;
    this.note = parts.note;
    this.fields = parts.fields;
    this.solutionFields = parts.solutionFields;
  }

  /** URL of the API reference page, if there is one. */
  get docUrl(): string | null {
    return this.docSlug === null ? null : `${DOCS_BASE_URL}/docs/captcha/api/${this.docSlug}`;
  }

  /** Return the parameter with this wire name, if the type has it. */
  field(wire: string): FieldSpec | undefined {
    return this.fields.find((spec) => spec.wire === wire);
  }

  /** Return the JSON Schema of the `params` object for this type. */
  inputSchema(): JsonSchema {
    return {
      type: "object",
      properties: Object.fromEntries(this.fields.map((spec) => [spec.wire, fieldJsonSchema(spec)])),
      required: this.fields.filter((spec) => spec.required).map((spec) => spec.wire),
      // Unmodelled parameters are passed through to the API.
      additionalProperties: true,
    };
  }

  /** Return placeholder values for the required parameters. */
  exampleParams(): Record<string, unknown> {
    return Object.fromEntries(
      this.fields.filter((spec) => spec.required).map((spec) => [spec.wire, placeholder(spec)]),
    );
  }

  /** Return the short description used in listings. */
  overview(): Record<string, unknown> {
    return {
      task_type: this.taskType,
      family: this.family,
      summary: this.summary,
      mode: this.mode,
      proxy: this.proxy,
      binding_requirements: { ...this.binding },
      result_fields: this.solutionFields.map(([name]) => name),
      doc_url: this.docUrl,
    };
  }

  /** Return everything needed to fill in and use this type. */
  detail(): Record<string, unknown> {
    return {
      ...this.overview(),
      proxy_format: this.proxy !== "unsupported" ? this.proxyFormat : null,
      params_schema: this.inputSchema(),
      example_params: this.exampleParams(),
      result: this.solutionFields.map(([field, description]) => ({ field, description })),
      note: this.note || null,
    };
  }
}

/** All task types, looked up case-insensitively like the service does. */
export class Catalog {
  readonly #specs: Map<string, TaskSpec>;

  /** Index the task types by their lowercase name. */
  constructor(specs: Iterable<TaskSpec>) {
    this.#specs = new Map([...specs].map((spec) => [spec.taskType.toLowerCase(), spec]));
  }

  /** Number of task types, hidden ones included. */
  get size(): number {
    return this.#specs.size;
  }

  /** Return the task type with this name, ignoring case. */
  get(taskType: string): TaskSpec | undefined {
    return this.#specs.get(taskType.trim().toLowerCase());
  }

  /** Return the task types sorted by family, then name. */
  listed(includeHidden = false): TaskSpec[] {
    return [...this.#specs.values()]
      .filter((spec) => includeHidden || !spec.hidden)
      .sort((a, b) => compare(a.family, b.family) || compare(a.taskType, b.taskType));
  }

  /**
   * Return known task types that a misspelled, partial or guessed name probably means.
   *
   * Names are compared without case, separators, an `Anti` prefix and the
   * `Task`/`Proxyless` words, so `TurnstileTaskProxyless` finds
   * `CloudFlareTurnstileTask` and `HCaptchaTaskProxyless` finds `HCaptcha`.
   * The best matches come first; anything else falls back to the closest
   * spellings.
   */
  suggest(taskType: string): string[] {
    const query = taskType.trim().toLowerCase();
    if (!query) return [];
    const core = nameCore(query);
    const listed = this.listed();
    const ranks = new Map<string, number>();
    for (const spec of listed) {
      const rank = matchRank(query, core, spec);
      if (rank !== undefined) ranks.set(spec.taskType, rank);
    }
    if (ranks.size > 0) {
      // Array sort is stable, so equally good matches keep the catalog order.
      return [...ranks.keys()]
        .sort((a, b) => (ranks.get(a) ?? 0) - (ranks.get(b) ?? 0))
        .slice(0, 5);
    }
    const byCore = new Map<string, string[]>();
    for (const spec of listed) {
      const key = nameCore(spec.taskType);
      byCore.set(key, [...(byCore.get(key) ?? []), spec.taskType]);
    }
    const matches = getCloseMatches(core, byCore.keys(), 3, 0.75);
    return matches.flatMap((match) => byCore.get(match) ?? []).slice(0, 5);
  }
}

/** Order two strings by code point, as Python sorts them. */
function compare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

/**
 * Words in a task type name that say nothing about the CAPTCHA. They make
 * unrelated names look alike (`TurnstileTaskProxyless` vs
 * `FuncaptchaTaskProxyless`), so suggestions ignore them.
 */
const NAME_NOISE = ["proxyless", "task"];

/** Lowercase `text` and keep only its letters and digits. */
function compact(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Reduce a task type name to the part that identifies the CAPTCHA.
 *
 * `AntiTurnstileTaskProxyLess` becomes `turnstile` and
 * `CloudFlareTurnstileTask` becomes `cloudflareturnstile`.
 */
function nameCore(taskType: string): string {
  let core = compact(taskType);
  if (core.startsWith("anti")) core = core.slice("anti".length);
  for (const noise of NAME_NOISE) core = core.replaceAll(noise, "");
  return core;
}

/**
 * Rank how well `spec` matches a lookup: lower is better, `undefined` is no match.
 *
 * 0: same core name. 1: the query is part of the type or family name, or one
 * core contains the other. 2: the core and the family contain one another.
 */
function matchRank(query: string, core: string, spec: TaskSpec): number | undefined {
  const specCore = nameCore(spec.taskType);
  const family = compact(spec.family);
  if (core && core === specCore) return 0;
  if (spec.taskType.toLowerCase().includes(query) || spec.family.toLowerCase().includes(query)) {
    return 1;
  }
  if (core && specCore && (specCore.includes(core) || core.includes(specCore))) return 1;
  if (core && family && (family.includes(core) || core.includes(family))) return 2;
  return undefined;
}

/** `data/catalog.json`, as written by `scripts/generate-catalog.ts`. */
interface GeneratedCatalog {
  sdk_version: string;
  task_types: Record<
    string,
    {
      fields: Array<{ wire: string; schema: JsonSchema; required: boolean; description: string }>;
      solution_fields: Array<{ field: string; description: string }>;
    }
  >;
}

let catalog: Catalog | undefined;

/** Build the catalog once per process. */
export function loadCatalog(): Catalog {
  if (catalog === undefined) {
    const generated = readDataJson<GeneratedCatalog>("catalog.json");
    catalog = new Catalog(
      Object.entries(generated.task_types).map(([taskType, entry]) => buildSpec(taskType, entry)),
    );
  }
  return catalog;
}

/** Derive a {@link TaskSpec} from one generated entry and the hand-written facts. */
function buildSpec(taskType: string, entry: GeneratedCatalog["task_types"][string]): TaskSpec {
  const meta: TaskMeta = TASK_META[taskType] ?? {
    family: "Other",
    docSlug: null,
    summary: taskType,
  };
  const fields = entry.fields.map((field) => buildField(taskType, field));
  const solutionFields = entry.solution_fields.map(
    ({ field, description }) => [field, description] as const,
  );
  const proxyField = fields.find((spec) => spec.wire === "proxy");
  let proxy: ProxySupport = "unsupported";
  if (proxyField !== undefined) proxy = proxyField.required ? "required" : "optional";
  const returnsUa = solutionFields.some(([name]) => isUa(name) || name === "header");
  return new TaskSpec({
    taskType,
    mode: taskMode(taskType) === "sync" ? "sync" : "polling",
    summary: meta.summary,
    family: meta.family,
    docSlug: meta.docSlug,
    proxy,
    proxyFormat: taskType === "FuncaptchaTaskProxyless" ? "fun" : "normal",
    hidden: meta.hidden ?? false,
    binding: {
      same_ip: meta.sameIp ?? false,
      same_user_agent: returnsUa || fields.some((spec) => isUa(spec.wire)),
      same_tls_fingerprint: meta.sameTlsFingerprint ?? false,
    },
    note: meta.note ?? "",
    fields,
    solutionFields,
  });
}

/** Turn a generated field into a {@link FieldSpec}, applying the hand-written facts. */
function buildField(
  taskType: string,
  field: GeneratedCatalog["task_types"][string]["fields"][number],
): FieldSpec {
  const path = `${taskType}.${field.wire}`;
  const schema = withNestedDefaults(path, { ...field.schema });
  if (INTEGER_FIELDS.has(path) && schema["type"] === "number") schema["type"] = "integer";
  return {
    wire: field.wire,
    attribute: ATTRIBUTE_ALIASES[field.wire] ?? snakeCase(field.wire),
    schema,
    required: field.required,
    default: FIELD_DEFAULTS[path] ?? null,
    secret: SECRET_FIELDS.has(field.wire),
    description: field.description,
  };
}

/** Add the defaults of a nested model's own fields, such as `jsd_page.params_t`. */
function withNestedDefaults(path: string, schema: JsonSchema): JsonSchema {
  const properties = schema["properties"];
  if (properties === null || typeof properties !== "object") return schema;
  const nested: Record<string, JsonSchema> = {};
  for (const [name, property] of Object.entries(properties as Record<string, JsonSchema>)) {
    const fallback = FIELD_DEFAULTS[`${path}.${name}`];
    nested[name] = fallback === undefined ? property : { ...property, default: fallback };
  }
  return { ...schema, properties: nested };
}

/** Snake_case a wire name the way the Python SDK names its attributes. */
function snakeCase(wire: string): string {
  return wire
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

/** Whether a field name carries a User-Agent. */
function isUa(name: string): boolean {
  return UA_FIELDS.has(name.replaceAll("-", "_").toLowerCase());
}

/** Return an obviously fake value of the right type for an example. */
function placeholder(spec: FieldSpec): unknown {
  const kind = spec.schema["type"];
  const choices = spec.schema["enum"];
  if (Array.isArray(choices)) return choices[0];
  if (kind === "boolean") return false;
  if (kind === "integer" || kind === "number") return 0;
  if (kind === "object") return {};
  if (kind === "array") return [];
  if (spec.wire.toLowerCase().endsWith("url")) return "https://example.com/";
  if (spec.wire === "proxy") return "http://username:password@proxy.example.com:8080";
  return `<${spec.wire}>`;
}
