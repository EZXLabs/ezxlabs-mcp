import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { McpServer } from "@modelcontextprotocol/server";
import { expect } from "vitest";
import { type LogRecord, setLogSink } from "../src/logging.ts";

/** Base URLs the SDK talks to by default. */
export const ASYNC_API = "https://api.ez-captcha.com";
export const SYNC_API = "https://sync.ez-captcha.com";

/** A tool result as the client returns it. */
export interface CallResult {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: Record<string, unknown>;
}

/** Connect an in-process client to `server`, run `body` with it, then disconnect. */
export async function withClient<T>(
  server: McpServer,
  body: (client: Client) => Promise<T>,
): Promise<T> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: "test-harness", version: "1.0.0" });
  await client.connect(clientSide);
  try {
    return await body(client);
  } finally {
    await client.close();
  }
}

/** Call a tool and return its result; `options` can ask for progress notifications. */
export async function call(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
  options: Parameters<Client["callTool"]>[1] = {},
): Promise<CallResult> {
  return (await client.callTool({ name, arguments: args }, options)) as CallResult;
}

/** Return the structured content of a successful tool result. */
export function structured(result: CallResult): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
  expect(result.structuredContent).toBeDefined();
  return result.structuredContent as Record<string, unknown>;
}

/** Return the error object of a failed tool result. */
export function errorOf(result: CallResult): Record<string, unknown> {
  expect(result.isError, JSON.stringify(result.structuredContent)).toBe(true);
  const text = result.content?.[0]?.text ?? "";
  return (JSON.parse(text) as { error: Record<string, unknown> }).error;
}

/** Return every text block of a result joined, plus the structured content, for leak checks. */
export function textOf(result: CallResult): string {
  const texts = (result.content ?? []).map((block) => block.text ?? "");
  return `${texts.join("\n")}${JSON.stringify(result.structuredContent ?? null)}`;
}

/** What {@link captureLogs} collected, and how to stop collecting. */
export interface CapturedLogs {
  records: LogRecord[];
  /** Every message, one per line, like pytest's `caplog.text`. */
  text(): string;
  /** Send records to stderr again. */
  restore(): void;
}

/** Collect log records instead of writing them to stderr. */
export function captureLogs(): CapturedLogs {
  const records: LogRecord[] = [];
  setLogSink((record) => records.push(record));
  return {
    records,
    text: () =>
      records.map((record) => `${record.level} ${record.name}: ${record.message}`).join("\n"),
    restore: () => setLogSink(),
  };
}

/** A request the fake fetch received. */
export interface RecordedRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: string | undefined;
  /** Aborts when the caller gives up on the request. */
  signal: AbortSignal;
}

/** Answers one route of the fake fetch. */
export type Route = (request: RecordedRequest) => Response | Promise<Response>;

/**
 * A stand-in for `fetch`, like respx for httpx.
 *
 * Routes match on the method and the URL without its query, so a route for
 * `GET https://host/path` answers `https://host/path?page=2` too. Anything
 * unmatched throws, so no test can reach a real API.
 */
export class FakeFetch {
  readonly calls: RecordedRequest[] = [];
  readonly #routes = new Map<string, Route>();

  /** Answer `method url` with a response, or with a function of the request. */
  on(method: string, url: string, answer: Response | Route): this {
    const route: Route = answer instanceof Response ? () => answer.clone() : answer;
    this.#routes.set(`${method.toUpperCase()} ${withoutQuery(new URL(url))}`, route);
    return this;
  }

  /** Requests that were sent to `method url`, ignoring the query. */
  callsTo(method: string, url: string): RecordedRequest[] {
    const key = withoutQuery(new URL(url));
    return this.calls.filter(
      (call) => call.method === method.toUpperCase() && withoutQuery(call.url) === key,
    );
  }

  /** The function to install as `fetch`. */
  readonly fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const recorded: RecordedRequest = {
      method: request.method.toUpperCase(),
      url: new URL(request.url),
      headers: request.headers,
      body: request.body === null ? undefined : await request.text(),
      signal: init?.signal ?? request.signal,
    };
    this.calls.push(recorded);
    const route = this.#routes.get(`${recorded.method} ${withoutQuery(recorded.url)}`);
    if (route === undefined) {
      throw new TypeError(`fetch failed: no route for ${recorded.method} ${recorded.url.href}`);
    }
    return route(recorded);
  };
}

/** The URL without its query string or fragment. */
function withoutQuery(url: URL): string {
  return `${url.origin}${url.pathname}`;
}

/** A JSON response. */
export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(body, { status, headers });
}

/** A plain-text or HTML response. */
export function text(body: string, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", ...headers },
  });
}

/**
 * Answer successive requests with successive responses, like respx's side_effect list.
 *
 * Asking for more responses than were given fails the request, as respx does.
 */
export function sequence(...responses: Response[]): Route {
  let index = 0;
  return () => {
    const response = responses[index];
    index += 1;
    if (response === undefined) throw new TypeError("fetch failed: no more responses");
    return response;
  };
}

/** A successful EzCaptcha API answer. */
export function ok(body: Record<string, unknown>, status = 200): Response {
  return json({ errorId: 0, ...body }, status);
}

/** A failed EzCaptcha API answer. */
export function failed(code: string, status = 500, body: Record<string, unknown> = {}): Response {
  return json({ errorId: 1, errorCode: code, ...body }, status);
}
