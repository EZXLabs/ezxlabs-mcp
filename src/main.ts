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
import { lookup } from "node:dns/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { type AddressInfo, BlockList, isIP } from "node:net";
import { parseArgs } from "node:util";
import {
  hostHeaderValidation,
  NodeStreamableHTTPServerTransport,
  originValidation,
} from "@modelcontextprotocol/node";
import { localhostAllowedHostnames } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { configureLogging, getLogger } from "./logging.ts";
import { Runtime } from "./runtime.ts";
import { buildServer } from "./server.ts";
import { SessionPool } from "./sessions.ts";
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
  --host HOST           loopback address for --transport http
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
  /** With `http`, the loopback address `--host` resolved to. */
  host: string;
  port: number;
}

/** An argparse-style usage error. */
class UsageError extends Error {}

/**
 * The loopback addresses, 127.0.0.0/8 and ::1. BlockList also matches the
 * IPv4-mapped form of an address, such as ::ffff:127.0.0.1, against its IPv4 rule.
 */
const LOOPBACK = new BlockList();
LOOPBACK.addSubnet("127.0.0.0", 8, "ipv4");
LOOPBACK.addAddress("::1", "ipv6");

/** Parse the command-line arguments; `"exit"` means help or the version was printed. */
async function parseOptions(argv: readonly string[], output: Output): Promise<Options | "exit"> {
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
  const host = String(values["host"]);
  return {
    transport,
    // Resolved now, so that a host the server must not listen on is a bad argument too.
    host: transport === "http" ? await loopbackAddress(host) : host,
    port: Number.parseInt(port, 10),
  };
}

/**
 * Resolve `--host` to the address to listen on, refusing one off this machine.
 *
 * The HTTP transport has no authentication of its own, so only this machine
 * may reach it. The host is resolved before it is checked, so that every
 * spelling of an address counts the same: `127.1`, `2130706433` and
 * `::ffff:127.0.0.1` are all 127.0.0.1.
 *
 * @param host - The `--host` argument; an IPv6 address may be in brackets.
 * @returns The address to listen on.
 * @throws UsageError when the host does not resolve or is not a loopback address.
 */
export async function loopbackAddress(host: string): Promise<string> {
  // A URL puts an IPv6 address in brackets; lookup() and listen() take it bare.
  const name = host.startsWith("[") && host.endsWith("]") ? host.slice(1, -1) : host;
  // An empty host would listen on every interface.
  let address = "";
  if (name !== "") {
    try {
      address = ipv4Address(name) ?? (await lookup(name)).address;
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new UsageError(`argument --host: cannot resolve '${host}': ${reason}`);
    }
  }
  if (address === "" || !LOOPBACK.check(address, isIP(address) === 6 ? "ipv6" : "ipv4")) {
    throw new UsageError(
      `argument --host: '${host}' is not a loopback address. The HTTP transport has no ` +
        "authentication, so it only listens on this machine: use 127.0.0.1, localhost or ::1.",
    );
  }
  return address;
}

/**
 * Read an IPv4 address in any spelling: `127.1`, `2130706433` and `0x7f000001`
 * all give `127.0.0.1`. Returns `undefined` for any other host.
 *
 * lookup() leaves these spellings to the operating system, and Windows cannot
 * resolve them. The URL parser reads them the same way everywhere.
 */
function ipv4Address(host: string): string | undefined {
  // Nothing but a host: the URL parser would also take a port or a path after it.
  if (!/^[\da-fx.]+$/i.test(host)) return undefined;
  const hostname = URL.parse(`http://${host}`)?.hostname ?? "";
  return isIP(hostname) === 4 ? hostname : undefined;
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
    options = await parseOptions(argv, output);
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
  sessions: SessionPool<NodeStreamableHTTPServerTransport>;
  /** Host and Origin checks; each answers the request itself when it refuses it. */
  checks: Array<(request: IncomingMessage, response: ServerResponse) => boolean>;
}

/**
 * The host names the Host and Origin headers of a request may carry.
 *
 * Only names of this machine get through: a page that DNS rebinding pointed
 * at the server still sends its own name. The address the server listens on
 * counts too, so that a client can connect to, say, http://127.0.0.2:8000.
 */
export function allowedHostnames(address: string): string[] {
  return [...new Set([...localhostAllowedHostnames(), urlHostname(address)])];
}

/**
 * Write an address the way the Host check normalises a header: as a URL's
 * hostname, IPv6 in brackets and shortened. A zone ID has no place there.
 */
function urlHostname(address: string): string {
  const bare = address.replace(/%.*$/, "");
  return new URL(`http://${isIP(bare) === 6 ? `[${bare}]` : bare}`).hostname;
}

/**
 * Serve Streamable HTTP on `/mcp`, one MCP session per client.
 *
 * Sessions share one runtime, so the spending limits apply to the whole
 * process. The Host and Origin headers of every request are checked against
 * {@link allowedHostnames}, to keep web pages from reaching the server through
 * DNS rebinding.
 *
 * @param address - A loopback address, as {@link loopbackAddress} returns it.
 * @param port - Port to listen on; 0 picks a free one.
 * @returns The listening server, which closes on SIGINT or SIGTERM.
 */
export async function serveHttp(
  settings: Settings,
  address: string,
  port: number,
  output: Output,
): Promise<Server> {
  const allowed = allowedHostnames(address);
  const context: HttpContext = {
    settings,
    runtime: new Runtime(settings),
    sessions: new SessionPool(),
    checks: [hostHeaderValidation(allowed), originValidation(allowed)],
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
    server.listen(port, address, () => resolve());
  });
  const { port: bound } = server.address() as AddressInfo;
  output.stderr(
    `${PROG}: serving Streamable HTTP on http://${urlHostname(address)}:${bound}/mcp\n`,
  );
  const stop = (): void => {
    context.sessions.closeAll();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  // A signal listener keeps the process from exiting on that signal; drop
  // both once the server is closed some other way.
  server.once("close", () => {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  });
  return server;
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
  // The transport refuses an address that a URL spells differently, such as
  // [::ffff:127.0.0.1] for [::ffff:7f00:1], though the checks accept both.
  request.headers.host = new URL(`http://${request.headers.host}`).host;
  const transport = transportFor(request, response, context);
  if (transport !== undefined) await transport.handleRequest(request, response);
}

/**
 * Return the transport of the request's session, opening one for a request
 * without a session; answer and return `undefined` for an unknown session, or
 * when there is no room for another.
 */
function transportFor(
  request: IncomingMessage,
  response: ServerResponse,
  context: HttpContext,
): NodeStreamableHTTPServerTransport | undefined {
  const header = request.headers["mcp-session-id"];
  const sessionId = Array.isArray(header) ? header[0] : header;
  if (sessionId !== undefined) {
    const transport = context.sessions.use(sessionId, response);
    if (transport === undefined) refuse(response, 404, "Session not found");
    return transport;
  }
  if (request.method !== "POST") {
    refuse(response, 400, "Bad Request: no session");
    return undefined;
  }
  if (context.sessions.isFull()) {
    refuse(response, 503, "Too many sessions");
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
  sessions: SessionPool<NodeStreamableHTTPServerTransport>,
): NodeStreamableHTTPServerTransport {
  const transport: NodeStreamableHTTPServerTransport = new NodeStreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
    onsessioninitialized: (id) => {
      sessions.add(id, transport);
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
