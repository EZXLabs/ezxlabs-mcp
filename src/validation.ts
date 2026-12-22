/**
 * Checks run on task parameters before anything is sent or paid for.
 *
 * The service validates too, and rejects bad requests before billing. These
 * checks exist to answer on the spot with a fix the agent can apply, instead
 * of costing a round trip. Messages never include a proxy value: it carries a
 * password.
 *
 * @module
 */

import type { FieldSpec, JsonSchema, ProxyFormat, TaskSpec } from "./catalog.ts";
import { getCloseMatches } from "./difflib.ts";
import { isPlainObject } from "./redact.ts";
import { urlsplit } from "./urls.ts";

/**
 * Protocols the service accepts (API contract, section 4). socks5h is not one
 * of them yet, although EzProxy hands it out by default, so it gets its own hint.
 */
const PROXY_PROTOCOLS: ReadonlySet<string> = new Set(["http", "https", "socks5"]);

/** Hosts the service rejects as private addresses (API contract, section 4). */
const PRIVATE_PREFIXES = ["127.0", "192.168", "172.16", "10.0"];

/** One problem found in the parameters. */
export interface Issue {
  /** Wire name of the parameter concerned, or `""` for the whole object. */
  field: string;
  /** What is wrong and how to fix it. */
  message: string;
  /** `error` blocks submission; `warning` is advice. */
  severity: "error" | "warning";
}

/** Create an issue; errors are the default. */
function issue(field: string, message: string, severity: Issue["severity"] = "error"): Issue {
  return { field, message, severity };
}

/** Return whether any issue blocks submission. */
export function hasErrors(issues: readonly Issue[]): boolean {
  return issues.some((item) => item.severity === "error");
}

/**
 * Check task parameters against the catalog entry of their type.
 *
 * @param spec - Catalog entry of the task type.
 * @param params - Parameters keyed by wire name.
 * @param defaultProxyAvailable - Whether the server can fill in its default proxy.
 * @returns The problems found, errors first.
 */
export function validateParams(
  spec: TaskSpec,
  params: Readonly<Record<string, unknown>>,
  defaultProxyAvailable = false,
): Issue[] {
  const issues: Issue[] = [];
  for (const field of spec.fields) {
    const found = fieldIssue(spec, field, params[field.wire], defaultProxyAvailable);
    if (found !== undefined) issues.push(found);
  }
  issues.push(...unknownFields(spec, params));
  // Array sort is stable, so the order within each severity is kept.
  return issues.sort((a, b) => Number(a.severity !== "error") - Number(b.severity !== "error"));
}

/**
 * Check a proxy string against the format the service accepts.
 *
 * @param value - Proxy string.
 * @param proxyFormat - `normal` (`protocol://user:pass@host:port`) or `fun`
 *   (`protocol://host:port:user:pass`).
 * @returns A description of the problem, or `undefined` when the proxy is
 *   valid. The description never repeats the proxy itself.
 */
export function checkProxy(value: string, proxyFormat: ProxyFormat): string | undefined {
  return proxyFormat === "fun" ? funProxyProblem(value) : normalProxyProblem(value);
}

/** Check one declared parameter; at most one issue is reported for it. */
function fieldIssue(
  spec: TaskSpec,
  field: FieldSpec,
  value: unknown,
  defaultProxyAvailable: boolean,
): Issue | undefined {
  if (value === undefined || value === null) {
    const satisfied = field.wire === "proxy" && defaultProxyAvailable;
    return field.required && !satisfied ? missing(field) : undefined;
  }
  const problem = typeProblem(field.schema, value);
  if (problem !== undefined) return issue(field.wire, problem);
  if (field.wire === "proxy") {
    const proxyProblem = checkProxy(value as string, spec.proxyFormat);
    return proxyProblem === undefined ? undefined : issue("proxy", proxyProblem);
  }
  if (isUrlField(field.wire)) {
    const urlProblem = urlProblemOf(value as string);
    return urlProblem === undefined ? undefined : issue(field.wire, urlProblem);
  }
  return undefined;
}

/** Describe a missing required parameter. */
function missing(field: FieldSpec): Issue {
  if (field.wire === "proxy") {
    return issue(
      "proxy",
      "This task type requires a proxy. Pass params.proxy, pass ezproxy_credential_id to " +
        "generate one from EzProxy, or set use_default_proxy=true after configuring " +
        "EZXLABS_MCP_PROXY on the server.",
    );
  }
  const description = field.description ? ` (${field.description})` : "";
  return issue(field.wire, `Missing required parameter ${pyRepr(field.wire)}${description}.`);
}

const TYPE_CHECKS: Readonly<Record<string, (value: unknown) => boolean>> = {
  string: (value) => typeof value === "string",
  boolean: (value) => typeof value === "boolean",
  integer: (value) => typeof value === "number" && Number.isInteger(value),
  number: (value) => typeof value === "number",
  object: (value) => isPlainObject(value),
  array: (value) => Array.isArray(value),
};

/** Check a value against a JSON Schema fragment produced by the catalog. */
function typeProblem(schema: JsonSchema, value: unknown): string | undefined {
  const options = schema["anyOf"];
  if (Array.isArray(options)) {
    const rejected = options.every(
      (option) => typeProblem(option as JsonSchema, value) !== undefined,
    );
    return rejected ? "Value does not match any of the accepted types." : undefined;
  }
  const kind = schema["type"];
  const check = typeof kind === "string" ? TYPE_CHECKS[kind] : undefined;
  if (check !== undefined && !check(value)) return `Expected ${kind}, got ${jsonType(value)}.`;
  const choices = schema["enum"];
  if (Array.isArray(choices) && !choices.includes(value)) {
    return `Must be one of ${choices.map((choice) => pyRepr(choice)).join(", ")}.`;
  }
  return undefined;
}

/** Name the JSON type of a decoded value. */
function jsonType(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number") return "number";
  if (typeof value === "string") return "string";
  if (Array.isArray(value)) return "array";
  return "object";
}

/** Return whether a parameter holds a page or resource URL. */
function isUrlField(wire: string): boolean {
  return wire.toLowerCase().endsWith("url") || wire === "referer";
}

/** Require an absolute http(s) URL. */
function urlProblemOf(value: string): string | undefined {
  const { scheme, netloc } = urlsplit(value);
  if ((scheme !== "http" && scheme !== "https") || !netloc) {
    return "Must be an absolute http:// or https:// URL.";
  }
  return undefined;
}

/** Check the `protocol://username:password@host:port` format. */
function normalProxyProblem(value: string): string | undefined {
  const expected = "Expected protocol://username:password@host:port";
  const schemeEnd = value.indexOf("://");
  if (schemeEnd === -1) return `${expected}.`;
  const protocol = value.slice(0, schemeEnd);
  const rest = value.slice(schemeEnd + 3);
  const at = rest.lastIndexOf("@");
  if (at === -1) return `${expected}; the proxy must include a username and password.`;
  const credentials = rest.slice(0, at);
  const address = rest.slice(at + 1);
  const colon = credentials.indexOf(":");
  const username = colon === -1 ? credentials : credentials.slice(0, colon);
  const password = colon === -1 ? "" : credentials.slice(colon + 1);
  if (colon === -1 || !username.trim() || !password.trim()) {
    return `${expected}; both username and password are required.`;
  }
  const portColon = address.lastIndexOf(":");
  if (portColon === -1) return `${expected}; the port is missing.`;
  return endpointProblem(protocol, address.slice(0, portColon), address.slice(portColon + 1));
}

/** Check the FunCaptcha `protocol://host:port:username:password` format. */
function funProxyProblem(value: string): string | undefined {
  const parts = value.split(":");
  if (parts.length !== 5) {
    return "Expected protocol://host:port:username:password for this task type.";
  }
  const [protocol, host, port, username, password] = parts as [
    string,
    string,
    string,
    string,
    string,
  ];
  if (!username.trim() || !password.trim()) {
    return "Both username and password are required in protocol://host:port:username:password.";
  }
  return endpointProblem(protocol, host.startsWith("//") ? host.slice(2) : host, port);
}

/** Check the protocol, host and port shared by both proxy formats. */
function endpointProblem(protocol: string, host: string, port: string): string | undefined {
  const scheme = protocol.toLowerCase();
  if (scheme === "socks5h") {
    return (
      "The CAPTCHA service does not accept socks5h proxies yet; " +
      "use an http or socks5 proxy instead."
    );
  }
  if (!PROXY_PROTOCOLS.has(scheme)) return "The proxy protocol must be http, https or socks5.";
  if (!host) return "The proxy host is missing.";
  if (PRIVATE_PREFIXES.some((prefix) => host.startsWith(prefix))) {
    return "The proxy host must be a public address; private and loopback ranges are rejected.";
  }
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) {
    return "The proxy port must be a number between 1 and 65535.";
  }
  return undefined;
}

/** Warn about parameters the task type does not model, suggesting fixes. */
function unknownFields(spec: TaskSpec, params: Readonly<Record<string, unknown>>): Issue[] {
  const known = new Set(spec.fields.map((field) => field.wire));
  const byAttribute = new Map(spec.fields.map((field) => [field.attribute, field.wire]));
  const byLower = new Map(spec.fields.map((field) => [field.wire.toLowerCase(), field.wire]));
  const issues: Issue[] = [];
  for (const key of Object.keys(params)) {
    if (known.has(key)) continue;
    if (key === "proxy") {
      issues.push(
        issue("proxy", `${spec.taskType} does not take a proxy parameter; remove it.`, "warning"),
      );
      continue;
    }
    let suggestion = byAttribute.get(key) ?? byLower.get(key.toLowerCase());
    if (suggestion === undefined) {
      const [close] = getCloseMatches(key.toLowerCase(), byLower.keys(), 1, 0.7);
      suggestion = close === undefined ? undefined : byLower.get(close);
    }
    const hint = suggestion ? ` Did you mean ${pyRepr(suggestion)}?` : "";
    issues.push(
      issue(
        key,
        `Unknown parameter ${pyRepr(key)}.${hint} Unknown parameters are sent to the API as-is.`,
        "warning",
      ),
    );
  }
  return issues;
}

/** Render a value like Python's `repr()` for the strings, numbers and booleans in messages. */
export function pyRepr(value: unknown): string {
  if (typeof value === "string") {
    const quote = value.includes("'") && !value.includes('"') ? '"' : "'";
    const escaped = value.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`);
    return `${quote}${escaped}${quote}`;
  }
  if (typeof value === "boolean") return value ? "True" : "False";
  if (value === null || value === undefined) return "None";
  return String(value);
}
