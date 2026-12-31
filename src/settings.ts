/**
 * Runtime settings read from environment variables.
 *
 * Every setting comes from the environment so that MCP clients can configure
 * the server with a plain `env` block. Keys are never accepted any other way:
 * they must not travel through tool arguments, where the model would see them.
 *
 * @module
 */

import { isAbsolute } from "node:path";
import { inspect } from "node:util";
import { getLogger, LOG_LEVELS, type LogLevel } from "./logging.ts";
import { expandHome } from "./output.ts";

const logger = getLogger("ezxlabs_mcp.settings");

/** Tool groups this release implements. */
export const AVAILABLE_TOOL_GROUPS: ReadonlySet<string> = new Set(["core", "knowledge", "proxy"]);

/** Production address of the EzProxy management API. */
export const EZPROXY_BASE_URL = "https://api.ezxlabs.com/proxy/v1";

const DEFAULT_GROUPS = ["core", "knowledge"] as const;
const EZPROXY_KEY_LENGTH = 38;

/** Documentation language. */
export type DocsLang = "en" | "zh";

/** A setting is missing, malformed or contradicts another one. */
export class SettingsError extends Error {
  override name = "SettingsError";
}

/** Validated server settings. */
export class Settings {
  /** EzCaptcha client key. `undefined` keeps the paid tools disabled. */
  readonly apiKey: string | undefined;
  /** The user's developer appId, sent with tasks instead of the server's own. */
  readonly appId: number | undefined;
  /** EzProxy management API key. `undefined` hides the proxy tools. */
  readonly ezproxyApiKey: string | undefined;
  /** Tool groups to register. */
  readonly toolGroups: ReadonlySet<string>;
  /** Maximum tasks created per process; `0` means unlimited. */
  readonly maxTasks: number;
  /** Maximum tasks created per minute; `0` means unlimited. */
  readonly maxTasksPerMinute: number;
  /** Maximum tasks in flight at the same time. */
  readonly maxConcurrency: number;
  /** Proxy filled in when a tool asks for the default proxy. */
  readonly defaultProxy: string | undefined;
  /** EzProxy credential ID the default proxy is generated from, instead of `defaultProxy`. */
  readonly ezproxyCredential: string | undefined;
  /** Folder the tools write files to. `undefined` means the working directory. */
  readonly outputDir: string | undefined;
  /** Default language for documentation pages. */
  readonly docsLang: DocsLang;
  /** Level for the stderr log. */
  readonly logLevel: LogLevel;
  /** Override for the asynchronous API endpoint. */
  readonly asyncBaseUrl: string | undefined;
  /** Override for the synchronous API endpoint. */
  readonly syncBaseUrl: string | undefined;
  /** Base URL of the EzProxy management API. */
  readonly ezproxyBaseUrl: string;

  /** Build settings from already validated values; anything left out takes its default. */
  constructor(values: Partial<SettingsValues> = {}) {
    this.apiKey = values.apiKey;
    this.appId = values.appId;
    this.ezproxyApiKey = values.ezproxyApiKey;
    this.toolGroups = values.toolGroups ?? new Set(DEFAULT_GROUPS);
    this.maxTasks = values.maxTasks ?? 100;
    this.maxTasksPerMinute = values.maxTasksPerMinute ?? 20;
    this.maxConcurrency = values.maxConcurrency ?? 4;
    this.defaultProxy = values.defaultProxy;
    this.ezproxyCredential = values.ezproxyCredential;
    this.outputDir = values.outputDir;
    this.docsLang = values.docsLang ?? "en";
    this.logLevel = values.logLevel ?? "WARNING";
    this.asyncBaseUrl = values.asyncBaseUrl;
    this.syncBaseUrl = values.syncBaseUrl;
    this.ezproxyBaseUrl = values.ezproxyBaseUrl ?? EZPROXY_BASE_URL;
    Object.freeze(this);
  }

  /**
   * Build settings from environment variables.
   *
   * @param env - Mapping to read instead of `process.env`; used by tests.
   * @throws SettingsError when a variable has an invalid value.
   */
  static fromEnv(env: Readonly<Record<string, string | undefined>> = process.env): Settings {
    const apiKey = text(env, "EZCAPSOLVER_API_KEY");
    const ezproxyApiKey = text(env, "EZPROXY_API_KEY");
    checkEzproxyKey(ezproxyApiKey, apiKey);
    const defaultProxy = text(env, "EZXLABS_MCP_PROXY");
    const ezproxyCredential = text(env, "EZXLABS_MCP_EZPROXY_CREDENTIAL");
    checkDefaultProxy(defaultProxy, ezproxyCredential, ezproxyApiKey);
    return new Settings({
      apiKey,
      appId: optionalInteger(env, "EZCAPSOLVER_APP_ID", 1),
      ezproxyApiKey,
      toolGroups: toolGroups(env, ezproxyApiKey !== undefined),
      maxTasks: integer(env, "EZXLABS_MCP_MAX_TASKS", 100, 0),
      maxTasksPerMinute: integer(env, "EZXLABS_MCP_MAX_TASKS_PER_MINUTE", 20, 0),
      maxConcurrency: integer(env, "EZXLABS_MCP_MAX_CONCURRENCY", 4, 1),
      defaultProxy,
      ezproxyCredential,
      outputDir: folder(env, "EZXLABS_MCP_OUTPUT_DIR"),
      docsLang: choice(env, "EZXLABS_MCP_DOCS_LANG", ["en", "zh"] as const, "en"),
      logLevel: choice(env, "EZXLABS_MCP_LOG_LEVEL", LOG_LEVELS, "WARNING"),
      asyncBaseUrl: text(env, "EZXLABS_MCP_ASYNC_BASE_URL"),
      syncBaseUrl: text(env, "EZXLABS_MCP_SYNC_BASE_URL"),
      ezproxyBaseUrl: text(env, "EZXLABS_MCP_EZPROXY_BASE_URL") ?? EZPROXY_BASE_URL,
    });
  }

  /** Render the settings with both keys and the proxy masked. */
  toString(): string {
    return (
      `Settings(api_key=${mask(this.apiKey)}, app_id=${this.appId ?? "None"}, ` +
      `ezproxy_api_key=${mask(this.ezproxyApiKey)}, ` +
      `tool_groups=${pythonList([...this.toolGroups].sort())}, max_tasks=${this.maxTasks}, ` +
      `max_tasks_per_minute=${this.maxTasksPerMinute}, ` +
      `max_concurrency=${this.maxConcurrency}, default_proxy=${mask(this.defaultProxy)}, ` +
      `ezproxy_credential=${this.ezproxyCredential === undefined ? "None" : `'${this.ezproxyCredential}'`}, ` +
      `output_dir=${this.outputDir === undefined ? "None" : `'${this.outputDir}'`}, ` +
      `docs_lang='${this.docsLang}', log_level='${this.logLevel}')`
    );
  }

  /** Keep `console.log` and `util.inspect` from printing the keys. */
  [inspect.custom](): string {
    return this.toString();
  }
}

/** Every field of {@link Settings}, for building one directly. */
export interface SettingsValues {
  apiKey: string | undefined;
  appId: number | undefined;
  ezproxyApiKey: string | undefined;
  toolGroups: ReadonlySet<string>;
  maxTasks: number;
  maxTasksPerMinute: number;
  maxConcurrency: number;
  defaultProxy: string | undefined;
  ezproxyCredential: string | undefined;
  outputDir: string | undefined;
  docsLang: DocsLang;
  logLevel: LogLevel;
  asyncBaseUrl: string | undefined;
  syncBaseUrl: string | undefined;
  ezproxyBaseUrl: string;
}

type Env = Readonly<Record<string, string | undefined>>;

/** Read a variable, treating an empty or blank value as unset. */
function text(env: Env, name: string): string | undefined {
  const value = (env[name] ?? "").trim();
  return value === "" ? undefined : value;
}

/** Read a variable that names a folder, which does not have to exist yet. */
function folder(env: Env, name: string): string | undefined {
  const raw = text(env, name);
  if (raw === undefined) return undefined;
  const path = expandHome(raw);
  // Relative to what is up to the client, which may start the server anywhere.
  if (!isAbsolute(path)) throw new SettingsError(`${name} must be an absolute path, got '${raw}'`);
  return path;
}

/** Read an integer variable that has a default. */
function integer(env: Env, name: string, fallback: number, minimum: number): number {
  return optionalInteger(env, name, minimum) ?? fallback;
}

/** Read an integer variable, returning `undefined` when it is unset. */
function optionalInteger(env: Env, name: string, minimum: number): number | undefined {
  const raw = text(env, name);
  if (raw === undefined) return undefined;
  // Python's int() accepts an optional sign and digits, with single
  // underscores between digit groups, and nothing else.
  if (!/^[+-]?\d+(?:_\d+)*$/.test(raw)) {
    throw new SettingsError(`${name} must be an integer, got '${raw}'`);
  }
  const value = Number.parseInt(raw.replaceAll("_", ""), 10);
  if (value < minimum) {
    throw new SettingsError(`${name} must be at least ${minimum}, got ${value}`);
  }
  return value;
}

/** Read a variable restricted to a fixed set of values, case-insensitively. */
function choice<T extends string>(env: Env, name: string, choices: readonly T[], fallback: T): T {
  const raw = text(env, name);
  if (raw === undefined) return fallback;
  const match = choices.find((candidate) => candidate.toLowerCase() === raw.toLowerCase());
  if (match === undefined) {
    throw new SettingsError(`${name} must be one of ${choices.join(", ")}, got '${raw}'`);
  }
  return match;
}

/** Resolve the tool groups, adding `proxy` by default when EzProxy is configured. */
function toolGroups(env: Env, ezproxyEnabled: boolean): ReadonlySet<string> {
  const raw = text(env, "EZXLABS_MCP_TOOLS");
  if (raw === undefined) {
    const groups = new Set<string>(DEFAULT_GROUPS);
    if (ezproxyEnabled) groups.add("proxy");
    return groups;
  }
  const requested = new Set(
    raw
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part !== ""),
  );
  const unknown = [...requested].filter((group) => !AVAILABLE_TOOL_GROUPS.has(group)).sort();
  if (unknown.length > 0) {
    throw new SettingsError(
      `EZXLABS_MCP_TOOLS has unknown groups ${pythonList(unknown)}; ` +
        `available: ${pythonList([...AVAILABLE_TOOL_GROUPS].sort())}`,
    );
  }
  if (requested.has("proxy") && !ezproxyEnabled) {
    logger.warning("tool group 'proxy' needs EZPROXY_API_KEY; its tools stay unavailable");
  }
  return requested;
}

/** Reject a captcha key reused as the EzProxy key and warn on an odd length. */
function checkEzproxyKey(ezproxyKey: string | undefined, captchaKey: string | undefined): void {
  if (ezproxyKey === undefined) return;
  if (ezproxyKey === captchaKey) {
    throw new SettingsError(
      "EZPROXY_API_KEY is the same as EZCAPSOLVER_API_KEY; the EzProxy management key " +
        "is a separate key from the EzProxy console",
    );
  }
  if (ezproxyKey.length !== EZPROXY_KEY_LENGTH) {
    logger.warning(
      `EZPROXY_API_KEY is ${ezproxyKey.length} characters long; EzProxy keys are ${EZPROXY_KEY_LENGTH}`,
    );
  }
}

/** Allow one source for the default proxy, and an EzProxy one only with an EzProxy key. */
function checkDefaultProxy(
  proxy: string | undefined,
  ezproxyCredential: string | undefined,
  ezproxyKey: string | undefined,
): void {
  if (ezproxyCredential === undefined) return;
  if (proxy !== undefined) {
    throw new SettingsError(
      "Set either EZXLABS_MCP_PROXY or EZXLABS_MCP_EZPROXY_CREDENTIAL, not both",
    );
  }
  if (ezproxyKey === undefined) {
    throw new SettingsError("EZXLABS_MCP_EZPROXY_CREDENTIAL needs EZPROXY_API_KEY");
  }
}

/** Format a list of names the way Python prints one: `['a', 'b']`. */
function pythonList(items: readonly string[]): string {
  return `[${items.map((item) => `'${item}'`).join(", ")}]`;
}

/** Return a placeholder that shows whether a secret is set without revealing it. */
function mask(secret: string | undefined): string {
  return secret === undefined ? "None" : "'***'";
}
