/**
 * Proxies for CAPTCHA tasks, generated on the spot from an EzProxy credential.
 *
 * A solving tool can name an EzProxy credential instead of passing a proxy.
 * The server checks that the credential can carry traffic, generates one
 * connection string and puts it in the task. The string holds the proxy
 * password: it goes into the task and, when asked, into result_file, while
 * tool results only ever show it masked.
 *
 * @module
 */

import type { TaskSpec } from "./catalog.ts";
import { type ErrorCode, ToolError, toolError } from "./errors.ts";
import { type ApiObject, type EzProxyClient, passwordOf, stringOptions } from "./ezproxy.ts";
import { getLogger } from "./logging.ts";
import { pyRepr } from "./python.ts";
import { maskProxy, redactText } from "./redact.ts";
import { MissingKeyError, type Runtime } from "./runtime.ts";
import type { Issue } from "./validation.ts";

const logger = getLogger("ezxlabs_mcp.ezproxy_task");

/** Length of a sticky session when no ttl is given, in minutes (the platform default). */
export const DEFAULT_SESSION_MINUTES = 10;
/** Protocols the CAPTCHA service accepts, in order of preference; socks5h is not one yet. */
const PROTOCOLS = ["http", "socks5"] as const;
/** How long a subscription list is reused; listing subscriptions allows 30 calls a minute. */
const CACHE_SECONDS = 30;

const FAILURE_HINT =
  "The proxy came from EzProxy. If the failure is proxy related, check the subscription and " +
  "the credential with proxy_list_subscriptions (status, remaining traffic, whitelists). " +
  "EzProxy also blocks some target domains platform-wide; those cannot be reached through it.";

/** Session mode of an EzProxy connection string. */
export type Rotation = "sticky" | "rotating";

const SUBSCRIPTION_STATES: Readonly<Record<string, [ErrorCode, string]>> = {
  exhausted: [
    "INSUFFICIENT_BALANCE",
    "The EzProxy subscription has used up its traffic; renew it in the EzProxy console.",
  ],
  expired: [
    "NOT_ALLOWED",
    "The EzProxy subscription has expired; renew it in the EzProxy console.",
  ],
  disabled: [
    "NOT_ALLOWED",
    "The EzProxy subscription is frozen; resolve it in the EzProxy console.",
  ],
};

/** The `ezproxy_*` arguments of a solving tool, as the agent passed them. */
export interface EzProxyArgs {
  /** Credential to generate the proxy from. */
  credentialId: string | null;
  /** `sticky` (the default) or `rotating`. */
  rotation: Rotation | null;
  /** Two-letter exit country. */
  country: string | null;
  /** Sticky session length; `null` keeps the platform default. */
  ttlMinutes: number | null;
}

/** Return whether any option besides the credential was given. */
export function tunesTheSession(args: EzProxyArgs): boolean {
  return [args.rotation, args.country, args.ttlMinutes].some(
    (value) => value !== null && value !== undefined,
  );
}

/** A connection string generated for one task. */
export class TaskProxy {
  /** Full connection string, password included; never shown to the model. */
  readonly connection: string;
  /** EzProxy string format, matching the proxy format of the task type. */
  readonly layout: string;
  /** Credential the string was generated from. */
  readonly credentialId: string;
  /** Protocol of the string. */
  readonly protocol: string;
  /** Session mode. */
  readonly rotation: Rotation;
  /** Requested exit country, if any. */
  readonly country: string | null;
  /** Sticky session length; `null` for rotating strings. */
  readonly sessionMinutes: number | null;
  /** When the string was generated. */
  readonly generatedAt: Date;
  /** Credential settings that may make the task fail. */
  readonly warnings: readonly Issue[];

  /** Assemble a proxy from its parts. */
  constructor(parts: Omit<TaskProxy, "secrets" | "describe">) {
    this.connection = parts.connection;
    this.layout = parts.layout;
    this.credentialId = parts.credentialId;
    this.protocol = parts.protocol;
    this.rotation = parts.rotation;
    this.country = parts.country;
    this.sessionMinutes = parts.sessionMinutes;
    this.generatedAt = parts.generatedAt;
    this.warnings = parts.warnings;
  }

  /** Return the values that must never appear in a message. */
  secrets(): Array<string | undefined> {
    return [this.connection, passwordOf(this.connection, this.layout)];
  }

  /**
   * Describe the proxy for a tool result.
   *
   * @param full - Include the whole connection string; only for result files.
   */
  describe(full = false): Record<string, unknown> {
    const output: Record<string, unknown> = {
      source: "ezproxy",
      credential_id: this.credentialId,
      protocol: this.protocol,
      rotation: this.rotation,
      country: this.country,
      connection: full ? this.connection : maskProxy(this.connection),
    };
    if (this.sessionMinutes !== null) {
      const expires = new Date(this.generatedAt.getTime() + this.sessionMinutes * 60_000);
      output["session_minutes"] = this.sessionMinutes;
      output["session_expires_around"] = isoSeconds(expires);
    }
    return output;
  }
}

/** Generates task proxies, reusing the subscription list for a short while. */
export class TaskProxies {
  readonly #runtime: Runtime;
  #cache: [number, ApiObject[]] | undefined;

  /** Start with an empty subscription cache. */
  constructor(runtime: Runtime) {
    this.#runtime = runtime;
  }

  /**
   * Check a credential and generate one connection string for a task of `spec`.
   *
   * @throws ToolError when the credential cannot carry the traffic, or the EzProxy API failed.
   */
  async generate(spec: TaskSpec, credentialId: string, args: EzProxyArgs): Promise<TaskProxy> {
    const client = this.#client();
    const [subscription, credential] = await this.#usable(client, credentialId);
    const protocol = protocolOf(subscription);
    const layout = spec.proxyFormat === "fun" ? "host-port-user-pass" : "user-pass-at-host-port";
    const rotation: Rotation = args.rotation ?? "sticky";
    const options = stringOptions(1, rotation, protocol, args.country, args.ttlMinutes, layout);
    const strings = await client.connectionStrings(credentialId, options);
    if (!Array.isArray(strings) || strings.length === 0 || typeof strings[0] !== "string") {
      throw toolError(
        "UPSTREAM_UNAVAILABLE",
        "EzProxy returned no connection string. Nothing was submitted; try again.",
        { retryable: true },
      );
    }
    logger.info(
      `generated an EzProxy proxy from credential ${credentialId} (${protocol}, ${rotation})`,
    );
    return new TaskProxy({
      connection: strings[0],
      layout,
      credentialId,
      protocol: String(protocol),
      rotation,
      country: (options["country"] as string | undefined) ?? null,
      sessionMinutes: rotation === "sticky" ? args.ttlMinutes || DEFAULT_SESSION_MINUTES : null,
      generatedAt: new Date(),
      warnings: whitelistWarnings(credential),
    });
  }

  /**
   * Find the credential and its subscription, refusing one that cannot carry traffic.
   *
   * A cached list only answers when it shows the credential as usable. Anything
   * else is decided on a fresh list, so a credential fixed a moment ago is not
   * refused.
   */
  async #usable(client: EzProxyClient, credentialId: string): Promise<[ApiObject, ApiObject]> {
    if (this.#cache !== undefined && now() - this.#cache[0] < CACHE_SECONDS) {
      const found = find(this.#cache[1], credentialId);
      if (found !== undefined && problemOf(...found) === undefined) return found;
    }
    const subscriptions = await client.listSubscriptions();
    this.#cache = [now(), subscriptions];
    const found = find(subscriptions, credentialId);
    if (found === undefined) {
      throw toolError(
        "NOT_FOUND",
        `This account has no EzProxy credential with ID ${pyRepr(credentialId)}. Check the ID ` +
          "with proxy_list_subscriptions or in the EzProxy console.",
      );
    }
    const problem = problemOf(...found);
    if (problem !== undefined) {
      const [code, message] = problem;
      throw toolError(code, `${message} The task was not submitted.`);
    }
    return found;
  }

  /** Return the EzProxy client or explain how to configure it. */
  #client(): EzProxyClient {
    try {
      return this.#runtime.ezproxyClient();
    } catch (error) {
      if (!(error instanceof MissingKeyError)) throw error;
      throw toolError(
        "NOT_CONFIGURED",
        `Generating the proxy from EzProxy needs ${error.variable} in this MCP server's ` +
          "env. Ask the user to add their EzProxy management API key (from the EzProxy " +
          "console, not the CAPTCHA key) and restart the server; never ask for the key " +
          "in the chat.",
      );
    }
  }
}

/** Add the EzProxy proxy to any tool error thrown by `run`, masking it on the way. */
export async function withProxyContext<T>(
  proxy: TaskProxy | undefined,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (proxy === undefined || !(error instanceof ToolError)) throw error;
    throw withProxy(error, proxy);
  }
}

/** Return the error with the proxy described in it and masked wherever it was repeated. */
function withProxy(error: ToolError, proxy: TaskProxy): ToolError {
  const text = redactText(error.message, proxy.secrets());
  try {
    const payload = JSON.parse(text) as { error: Record<string, unknown> };
    payload.error["ezproxy"] = { ...proxy.describe(), hint: FAILURE_HINT };
    return new ToolError(JSON.stringify(payload));
  } catch {
    return new ToolError(text);
  }
}

/** Return the subscription and the credential with the given ID, if the account has it. */
function find(
  subscriptions: ApiObject[],
  credentialId: string,
): [ApiObject, ApiObject] | undefined {
  for (const subscription of subscriptions) {
    for (const credential of asObjects(subscription["credentials"])) {
      if (String(credential["id"]) === credentialId) return [subscription, credential];
    }
  }
  return undefined;
}

/** Return why the credential cannot carry traffic, or `undefined` when it can. */
function problemOf(
  subscription: ApiObject,
  credential: ApiObject,
): [ErrorCode, string] | undefined {
  const status = subscription["effectiveStatus"];
  if (status !== "active") {
    return (
      SUBSCRIPTION_STATES[String(status)] ?? [
        "NOT_ALLOWED",
        `The EzProxy subscription is not active (status ${pyRepr(status)}).`,
      ]
    );
  }
  if (credential["status"] !== "active") {
    return ["NOT_ALLOWED", "The EzProxy credential is disabled; enable it in the EzProxy console."];
  }
  const expiresAt = toInteger(credential["expiresAt"]);
  if (expiresAt !== undefined && expiresAt <= Date.now()) {
    return ["NOT_ALLOWED", `The EzProxy credential expired at ${isoSeconds(new Date(expiresAt))}.`];
  }
  const limit = toInteger(credential["trafficLimitBytes"]);
  if (limit !== undefined && (toInteger(credential["consumedBytes"]) ?? 0) >= limit) {
    return ["INSUFFICIENT_BALANCE", "The EzProxy credential has reached its traffic limit."];
  }
  if (protocolOf(subscription) === undefined) {
    if (asStrings(subscription["allowProtocols"]).includes("socks5h")) {
      return [
        "NOT_ALLOWED",
        "The EzProxy plan only allows socks5h, which the CAPTCHA service does not accept " +
          "yet. Use a plan that includes http or socks5.",
      ];
    }
    return [
      "NOT_ALLOWED",
      "The EzProxy plan includes neither http nor socks5, the protocols the CAPTCHA " +
        "service accepts.",
    ];
  }
  return undefined;
}

/** Pick the first protocol the plan allows that the CAPTCHA service accepts. */
function protocolOf(subscription: ApiObject): string | undefined {
  const allowed = asStrings(subscription["allowProtocols"]);
  return PROTOCOLS.find((protocol) => allowed.includes(protocol));
}

/** Warn about credential whitelists that may stop the CAPTCHA worker from using the proxy. */
function whitelistWarnings(credential: ApiObject): Issue[] {
  const warnings: Issue[] = [];
  if (isNonEmpty(credential["sourceIpWhitelist"])) {
    warnings.push({
      field: "proxy",
      message:
        "The EzProxy credential has a source IP whitelist. If the task fails with a proxy " +
        "error, the CAPTCHA worker's address may not be on it; a credential without one " +
        "avoids this.",
      severity: "warning",
    });
  }
  if (isNonEmpty(credential["targetDomainWhitelist"])) {
    warnings.push({
      field: "proxy",
      message:
        "The EzProxy credential can only reach the domains on its target domain " +
        "whitelist. Solving also loads the CAPTCHA provider's own domains, so the task " +
        "fails if one of them is missing.",
      severity: "warning",
    });
  }
  return warnings;
}

/** The objects of an array field, or none when the field is missing. */
function asObjects(value: unknown): ApiObject[] {
  return Array.isArray(value)
    ? value.filter((item): item is ApiObject => item !== null && typeof item === "object")
    : [];
}

/** The items of a list field, or none when the field is missing. */
function asStrings(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

/** Python truthiness of a field: a non-empty list, string or object. */
function isNonEmpty(value: unknown): boolean {
  if (Array.isArray(value) || typeof value === "string") return value.length > 0;
  if (value !== null && typeof value === "object") return Object.keys(value).length > 0;
  return Boolean(value);
}

/**
 * Read an integer the API sends as a number or a numeric string, as Python's `int()` would.
 *
 * @returns `undefined` when the value is absent or not a whole number.
 */
export function toInteger(value: unknown): number | undefined {
  if (value === null || value === undefined || value === "") return undefined;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return Number.isFinite(value) ? Math.trunc(value) : undefined;
  if (typeof value === "string" && /^\s*[+-]?\d+(?:_\d+)*\s*$/.test(value)) {
    return Number.parseInt(value.replaceAll("_", ""), 10);
  }
  return undefined;
}

/** Monotonic time in seconds. */
function now(): number {
  return performance.now() / 1000;
}

/** Format a UTC time as ISO 8601 to the second, with a `Z` suffix. */
export function isoSeconds(moment: Date): string {
  return moment.toISOString().replace(/\.\d{3}Z$/, "Z");
}
