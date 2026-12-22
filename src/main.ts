/**
 * Command-line handling of `ezxlabs-mcp`: arguments, settings and the transport.
 *
 * The flags, the help text and the exit codes follow the Python version,
 * which used argparse: 0 after `--help` or `--version`, 2 for a bad argument
 * or an invalid setting.
 *
 * @module
 */

import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { parseArgs } from "node:util";
import {
  localhostHostValidation,
  localhostOriginValidation,
  NodeStreamableHTTPServerTransport,
} from "@modelcontextprotocol/node";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { configureLogging, getLogger } from "./logging.ts";
import { Runtime } from "./runtime.ts";
import { buildServer } from "./server.ts";
import { Settings, SettingsError } from "./settings.ts";
import { VERSION } from "./version.ts";

const logger = getLogger("ezxlabs_mcp.main");

const PROG = "ezxlabs-mcp";
const USAGE = `usage: ${PROG} [-h] [--transport {stdio,http}] [--host HOST] [--port PORT] [--version]`;
const HELP = `${USAGE}

EZXLabs MCP server for the EzCaptcha and EzProxy APIs. Configure it with
environment variables.

options:
  -h, --help            show this help message and exit
  --transport {stdio,http}
                        stdio (default) for local clients, or http for
                        Streamable HTTP
  --host HOST           address for --transport http
  --port PORT           port for --transport http
  --version             show program's version number and exit
`;

/** Where the CLI writes; tests replace it. */
export interface Output {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

const PROCESS_OUTPUT: Output = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

/** Parsed command-line options. */
interface Options {
  transport: "stdio" | "http";
  host: string;
  port: number;
}

/** An argparse-style usage error. */
class UsageError extends Error {}

/** Parse the command-line arguments; `"exit"` means help or the version was printed. */
function parseOptions(argv: readonly string[], output: Output): Options | "exit" {
  let values: Record<string, string | boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: [...argv],
      options: {
        transport: { type: "string", default: "stdio" },
        host: { type: "string", default: "127.0.0.1" },
        port: { type: "string", default: "8000" },
        version: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      strict: true,
      allowPositionals: false,
    }));
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error));
  }
  if (values["help"]) {
    output.stdout(HELP);
    return "exit";
  }
  if (values["version"]) {
    output.stdout(`${PROG} ${VERSION}\n`);
    return "exit";
  }
  const transport = String(values["transport"]);
  if (transport !== "stdio" && transport !== "http") {
    throw new UsageError(
      `argument --transport: invalid choice: '${transport}' (choose from 'stdio', 'http')`,
    );
  }
  const port = String(values["port"]);
  if (!/^[+-]?\d+$/.test(port.trim())) {
    throw new UsageError(`argument --port: invalid int value: '${port}'`);
  }
  return { transport, host: String(values["host"]), port: Number.parseInt(port, 10) };
}

/**
 * Run the server until the client disconnects.
 *
 * @param argv - Arguments to parse instead of `process.argv`.
 * @param output - Where to print; defaults to the process streams.
 * @returns The exit code; the server keeps running after a 0 until the transport closes.
 */
export async function main(
  argv: readonly string[] = process.argv.slice(2),
  output: Output = PROCESS_OUTPUT,
): Promise<number> {
  let options: Options | "exit";
  try {
    options = parseOptions(argv, output);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    output.stderr(`${USAGE}\n${PROG}: error: ${error.message}\n`);
    return 2;
  }
  if (options === "exit") return 0;
  let settings: Settings;
  try {
    settings = Settings.fromEnv();
  } catch (error) {
    if (!(error instanceof SettingsError)) throw error;
    output.stderr(`${PROG}: ${error.message}\n`);
    return 2;
  }
  configureLogging(settings.logLevel);
  if (options.transport === "http") {
    await serveHttp(settings, options.host, options.port, output);
  } else {
    await buildServer(settings).connect(new StdioServerTransport());
  }
  return 0;
}

/** What every HTTP request handler needs. */
interface HttpContext {
  settings: Settings;
  runtime: Runtime;
  sessions: Map<string, NodeStreamableHTTPServerTransport>;
  /** Host and Origin checks; each answers the request itself when it refuses it. */
  checks: Array<(request: IncomingMessage, response: ServerResponse) => boolean>;
}

/**
 * Serve Streamable HTTP on `/mcp`, one MCP session per client.
 *
 * Sessions share one runtime, so the spending limits apply to the whole
 * process. On a loopback address the Host and Origin headers are checked, to
 * keep web pages from reaching the server through DNS rebinding.
 */
async function serveHttp(
  settings: Settings,
  host: string,
  port: number,
  output: Output,
): Promise<void> {
  const loopback = ["127.0.0.1", "localhost", "::1", "[::1]"].includes(host);
  const context: HttpContext = {
    settings,
    runtime: new Runtime(settings),
    sessions: new Map(),
    checks: loopback ? [localhostHostValidation(), localhostOriginValidation()] : [],
  };
  const server = createServer((request, response) => {
    handleRequest(request, response, context).catch((error: unknown) => {
      logger.error(
        `HTTP request failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      if (!response.headersSent) response.writeHead(500).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });
  const shown = host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
  output.stderr(`${PROG}: serving Streamable HTTP on http://${shown}:${port}/mcp\n`);
  const stop = (): void => {
    for (const transport of context.sessions.values()) void transport.close();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

/** Answer one HTTP request: `/mcp` goes to its session's transport, anything else is 404. */
async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: HttpContext,
): Promise<void> {
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  if (path !== "/mcp") {
    response.writeHead(404, { "content-type": "text/plain" }).end("Not Found");
    return;
  }
  if (!context.checks.every((check) => check(request, response))) return;
  const transport = transportFor(request, response, context);
  if (transport !== undefined) await transport.handleRequest(request, response);
}

/**
 * Return the transport of the request's session, opening one for a request
 * without a session; answer and return `undefined` for an unknown session.
 */
function transportFor(
  request: IncomingMessage,
  response: ServerResponse,
  context: HttpContext,
): NodeStreamableHTTPServerTransport | undefined {
  const header = request.headers["mcp-session-id"];
  const sessionId = Array.isArray(header) ? header[0] : header;
  if (sessionId !== undefined) {
    const transport = context.sessions.get(sessionId);
    if (transport === undefined) refuse(response, 404, "Session not found");
    return transport;
  }
  if (request.method !== "POST") {
    refuse(response, 400, "Bad Request: no session");
    return undefined;
  }
  // The transport itself refuses a first request that is not an initialize.
  return openSession(context.settings, context.runtime, context.sessions);
}

/** Answer with a JSON-RPC error object. */
function refuse(response: ServerResponse, status: number, message: string): void {
  response
    .writeHead(status, { "content-type": "application/json" })
    .end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message }, id: null }));
}

/** Start a session: a transport and a server of its own, sharing the runtime. */
function openSession(
  settings: Settings,
  runtime: Runtime,
  sessions: Map<string, NodeStreamableHTTPServerTransport>,
): NodeStreamableHTTPServerTransport {
  const transport: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.set(id, transport);
    },
    onsessionclosed: (id) => {
      sessions.delete(id);
    },
  });
  transport.onclose = () => {
    if (transport.sessionId !== undefined) sessions.delete(transport.sessionId);
  };
  void buildServer(settings, runtime).connect(transport);
  return transport;
}
