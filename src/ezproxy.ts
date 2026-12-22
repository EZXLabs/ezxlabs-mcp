/**
 * Client for the read-only part of the EzProxy management API.
 *
 * Only the calls the tools need are implemented: listing subscriptions,
 * querying usage and generating connection strings. None of them changes
 * anything on the server, so each may be retried once after a 429. The helpers
 * at the end build connection string requests and read the strings back; the
 * proxy tools and the CAPTCHA tasks share them.
 *
 * @module
 */

import { STATUS_CODES } from "node:http";
import { fromEzproxyError, toolError } from "./errors.ts";
import { getLogger } from "./logging.ts";
import { pyRepr } from "./python.ts";
import { redactText } from "./redact.ts";

const logger = getLogger("ezxlabs_mcp.ezproxy");

/** Delay before retrying a throttled read; tests shorten it. */
export const timing = { retryDelayMs: 1000 };
const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Options of an {@link EzProxyClient}. */
export interface EzProxyClientOptions {
  /** API base URL, `https://api.ezxlabs.com/proxy/v1` in production. */
  baseUrl: string;
  /** User-Agent sent with every request. */
  userAgent: string;
  /** Per-request timeout in seconds. */
  timeout?: number;
}

/** A subscription or credential as the API returns it. */
export type ApiObject = Record<string, unknown>;

/** Client for the EzProxy management API. */
export class EzProxyClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #userAgent: string;
  readonly #timeoutMs: number;

  /** Remember the key and where to send requests; redirects are never followed. */
  constructor(apiKey: string, options: EzProxyClientOptions) {
    this.#apiKey = apiKey;
    this.#baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.#userAgent = options.userAgent;
    this.#timeoutMs = (options.timeout ?? 20) * 1000;
  }

  /** Return every subscription of the account with its credentials. */
  async listSubscriptions(): Promise<ApiObject[]> {
    return (await this.#request("GET", "/subscriptions")) as ApiObject[];
  }

  /** Return traffic usage for a date range, grouped as requested. */
  async usage(query: Record<string, unknown>): Promise<ApiObject> {
    return (await this.#request("POST", "/usage", query)) as ApiObject;
  }

  /** Generate connection strings from an existing credential. */
  async connectionStrings(
    credentialId: string,
    options: Record<string, unknown>,
  ): Promise<string[]> {
    if (!SAFE_ID.test(credentialId)) {
      throw toolError("INVALID_PARAMS", `${pyRepr(credentialId)} is not a credential ID.`);
    }
    const path = `/credentials/${credentialId}/connection-strings`;
    return (await this.#request("POST", path, options)) as string[];
  }

  /** Send a request and decode the JSON answer, mapping failures to tool errors. */
  async #request(method: string, path: string, body?: Record<string, unknown>): Promise<unknown> {
    const url = `${this.#baseUrl}${path}`;
    let response = await this.#send(method, url, body);
    if (response.status === 429) {
      logger.warning(`EzProxy API throttled ${method} ${path}, retrying once`);
      await new Promise((resolve) => setTimeout(resolve, timing.retryDelayMs));
      response = await this.#send(method, url, body);
    }
    if (REDIRECT_STATUSES.has(response.status) && response.headers.has("location")) {
      throw toolError(
        "UPSTREAM_UNAVAILABLE",
        "The EzProxy API answered with a redirect, which is not followed so that the " +
          "API key is never sent elsewhere.",
      );
    }
    const text = await response.text();
    if (response.ok) return text ? JSON.parse(text) : null;
    throw this.#error(response, text);
  }

  /** Send one request, reporting connection failures as a tool error. */
  async #send(method: string, url: string, body?: Record<string, unknown>): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": this.#userAgent,
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    try {
      return await fetch(url, {
        method,
        headers,
        // Following a redirect would send the Bearer key to another host.
        redirect: "manual",
        signal: AbortSignal.timeout(this.#timeoutMs),
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (error) {
      throw toolError(
        "UPSTREAM_UNAVAILABLE",
        `Could not reach the EzProxy API: ${redactText(describe(error), [this.#apiKey])}`,
        { retryable: true },
      );
    }
  }

  /** Translate an error response into a tool error. */
  #error(response: Response, text: string): Error {
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
    const data =
      body !== null && typeof body === "object" && !Array.isArray(body) ? (body as ApiObject) : {};
    const errors = data["errors"];
    // httpx fell back to the standard reason phrase; fetch often has none.
    const reason = response.statusText || STATUS_CODES[response.status];
    const message = String(data["message"] || reason || "Request failed");
    const code = data["error"];
    return fromEzproxyError(
      response.status,
      code === undefined || code === null ? undefined : String(code),
      redactText(message, [this.#apiKey]),
      {
        requestId: response.headers.get("x-request-id") ?? undefined,
        fieldErrors:
          errors !== null && typeof errors === "object" && !Array.isArray(errors)
            ? Object.fromEntries(Object.entries(errors).map(([key, value]) => [key, String(value)]))
            : undefined,
      },
    );
  }
}

/** Describe a failed fetch, including the underlying cause Node keeps separately. */
function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = error.cause instanceof Error ? error.cause.message : undefined;
  return cause && cause !== error.message ? `${error.message} (${cause})` : error.message;
}

/**
 * Build a connection string request, checking the option combinations.
 *
 * @throws ToolError for a session length without a sticky session, or a malformed country.
 */
export function stringOptions(
  count: number,
  rotation: string,
  protocol: string | null | undefined,
  country: string | null | undefined,
  ttlMinutes: number | null | undefined,
  layout: string,
): Record<string, unknown> {
  const hasTtl = ttlMinutes !== null && ttlMinutes !== undefined;
  if (hasTtl && rotation !== "sticky") {
    throw toolError(
      "INVALID_PARAMS",
      "The session length only applies to sticky sessions (rotation 'sticky').",
    );
  }
  const options: Record<string, unknown> = { count, rotation, format: layout };
  if (protocol) options["protocol"] = protocol;
  if (country !== null && country !== undefined) {
    const code = country.trim().toLowerCase();
    if (code.length !== 2 || !/^\p{L}{2}$/u.test(code)) {
      throw toolError(
        "INVALID_PARAMS",
        "The exit country must be a two-letter ISO code, such as 'us'.",
      );
    }
    options["country"] = code;
  }
  if (hasTtl) options["ttl"] = ttlMinutes;
  return options;
}

/** Extract the password from a connection string in the given layout. */
export function passwordOf(value: string, layout: string): string | undefined {
  const separator = value.indexOf("://");
  if (separator === -1) return undefined;
  const rest = value.slice(separator + 3);
  if (layout === "user-pass-at-host-port") {
    const at = rest.lastIndexOf("@");
    const credentials = at === -1 ? "" : rest.slice(0, at);
    const colon = credentials.indexOf(":");
    return (colon === -1 ? "" : credentials.slice(colon + 1)) || undefined;
  }
  const parts = rest.split(":");
  if (parts.length !== 4) return undefined;
  return layout === "host-port-user-pass" ? parts[3] : parts[1];
}
