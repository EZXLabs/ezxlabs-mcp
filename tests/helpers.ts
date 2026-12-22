import { type LogRecord, setLogSink } from "../src/logging.ts";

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
