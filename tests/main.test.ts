import { lookup } from "node:dns/promises";
import { type IncomingMessage, request } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { allowedHostnames, loopbackAddress, main, type Output, serveHttp } from "../src/main.ts";
import { Settings } from "../src/settings.ts";
import { VERSION } from "../src/version.ts";

vi.mock("node:dns/promises", async (importOriginal) => {
  const dns = await importOriginal<typeof import("node:dns/promises")>();
  return { ...dns, lookup: vi.fn(dns.lookup) };
});

/** Output that is collected instead of printed. */
function captured(): Output & { out: string; err: string } {
  const output = {
    out: "",
    err: "",
    stdout: (text: string) => {
      output.out += text;
    },
    stderr: (text: string) => {
      output.err += text;
    },
  };
  return output;
}

/** A message that starts a session. */
const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "test-harness", version: "1.0.0" },
  },
};
const PING = { jsonrpc: "2.0", id: 2, method: "ping" };

/**
 * Send a request to 127.0.0.1 with these headers added or replaced: a POST of
 * `message`, or without one the GET that opens a session's event stream.
 * Returns the response once its headers are there.
 */
function send(
  port: number,
  message: object | undefined,
  headers: Record<string, string> = {},
): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const sent = request(
      {
        host: "127.0.0.1",
        port,
        path: "/mcp",
        method: message === undefined ? "GET" : "POST",
        // A connection of its own, so that closing the server does not wait for it.
        agent: false,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...headers,
        },
      },
      resolve,
    );
    sent.on("error", reject).end(message === undefined ? undefined : JSON.stringify(message));
  });
}

/** Read a response to its end; return its status and the session it started, if any. */
async function finish(sent: Promise<IncomingMessage>): Promise<{ status: number; id: string }> {
  const response = await sent;
  await new Promise((resolve) => response.resume().on("end", resolve));
  return {
    status: response.statusCode ?? 0,
    id: String(response.headers["mcp-session-id"] ?? ""),
  };
}

/** Send an initialize request with these headers added or replaced; return its status. */
async function initialize(port: number, headers: Record<string, string> = {}): Promise<number> {
  return (await finish(send(port, INITIALIZE, headers))).status;
}

/** Serve HTTP on a free port of 127.0.0.1 while `body` runs. */
async function withServer(body: (port: number) => Promise<void>): Promise<void> {
  const server = await serveHttp(Settings.fromEnv({}), "127.0.0.1", 0, captured());
  try {
    await body((server.address() as AddressInfo).port);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

it("prints the version", async () => {
  const output = captured();

  expect(await main(["--version"], output)).toBe(0);

  expect(output.out.trim()).toBe(`ezxlabs-mcp ${VERSION}`);
});

it("exits with code 2 on invalid settings", async () => {
  vi.stubEnv("EZXLABS_MCP_MAX_TASKS", "many");
  const output = captured();

  expect(await main([], output)).toBe(2);

  expect(output.out).toBe("");
  expect(output.err).toContain("EZXLABS_MCP_MAX_TASKS");
});

it("rejects an unknown transport like argparse", async () => {
  const output = captured();

  expect(await main(["--transport", "carrier-pigeon"], output)).toBe(2);

  expect(output.err).toContain("usage: ezxlabs-mcp");
  expect(output.err).toContain("invalid choice: 'carrier-pigeon'");
});

it("prints the help", async () => {
  const output = captured();

  expect(await main(["--help"], output)).toBe(0);

  expect(output.out).toContain("--transport {stdio,http}");
});

it.each(["0.0.0.0", "0", "::", "", "192.0.2.10", "0xc000020a", "::ffff:192.0.2.10"])(
  "refuses to listen on %j, which other machines could reach",
  async (host) => {
    const output = captured();

    expect(await main(["--transport", "http", "--host", host], output)).toBe(2);

    expect(output.err).toContain("usage: ezxlabs-mcp");
    expect(output.err).toContain(`argument --host: '${host}' is not a loopback address`);
  },
);

it.each([
  ["127.1", "127.0.0.1"],
  ["2130706433", "127.0.0.1"],
  ["0x7f000001", "127.0.0.1"],
  ["127.0.0.2", "127.0.0.2"],
  ["[::1]", "::1"],
  ["::ffff:127.0.0.1", "::ffff:127.0.0.1"],
])("resolves --host %j to the loopback address %s", async (host, address) => {
  expect(await loopbackAddress(host)).toBe(address);
});

it.each(["127.1", "2130706433", "0x7f000001", "0177.0.0.1"])(
  "reads --host %j without the system resolver, which cannot on Windows",
  async (host) => {
    expect(await loopbackAddress(host)).toBe("127.0.0.1");

    expect(lookup).not.toHaveBeenCalled();
  },
);

it("does not take an address with a port for a host", async () => {
  vi.mocked(lookup).mockRejectedValueOnce(new Error("getaddrinfo ENOTFOUND 127.0.0.1:9000"));
  const output = captured();

  expect(await main(["--transport", "http", "--host", "127.0.0.1:9000"], output)).toBe(2);

  expect(output.err).toContain("argument --host: cannot resolve '127.0.0.1:9000'");
});

it("resolves localhost to a loopback address", async () => {
  expect(["127.0.0.1", "::1"]).toContain(await loopbackAddress("localhost"));
});

it("also lets clients name the server by the address it listens on", () => {
  const localhost = ["localhost", "127.0.0.1", "[::1]"];

  expect(allowedHostnames("127.0.0.1")).toEqual(localhost);
  expect(allowedHostnames("127.0.0.2")).toEqual([...localhost, "127.0.0.2"]);
  // Written as the Host check normalises the header: in brackets, shortened, no zone ID.
  expect(allowedHostnames("::ffff:127.0.0.1")).toEqual([...localhost, "[::ffff:7f00:1]"]);
  expect(allowedHostnames("::1%lo0")).toEqual(localhost);
});

it.each(["127.0.0.1", "127.1", "2130706433", "0x7f000001"])(
  "checks Host and Origin on --host %j, which DNS rebinding cannot get past",
  async (host) => {
    const output = captured();
    const server = await serveHttp(Settings.fromEnv({}), await loopbackAddress(host), 0, output);
    const { port } = server.address() as AddressInfo;
    try {
      // A page that DNS rebinding pointed here sends its own name in both headers.
      expect(await initialize(port, { host: `attacker.example:${port}` })).toBe(403);
      expect(await initialize(port, { origin: `http://attacker.example:${port}` })).toBe(403);
      expect(await initialize(port)).toBe(200);
      expect(
        await initialize(port, { host: `localhost:${port}`, origin: "http://localhost:6274" }),
      ).toBe(200);
      expect(output.err).toContain(`serving Streamable HTTP on http://127.0.0.1:${port}/mcp`);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  },
);

it("serves a client that spells the address in its Host header another way", async () => {
  await withServer(async (port) => {
    // The transport itself only takes it the way a URL spells it, [::1].
    expect(await initialize(port, { host: `[0:0:0:0:0:0:0:1]:${port}` })).toBe(200);
  });
});

it("keeps a hundred sessions, closing the longest unused for another", async () => {
  await withServer(async (port) => {
    const ids: string[] = [];
    for (let count = 0; count <= 100; count += 1) {
      ids.push((await finish(send(port, INITIALIZE))).id);
    }
    const ping = async (id: string | undefined) =>
      (await finish(send(port, PING, { "mcp-session-id": id ?? "" }))).status;

    expect(new Set(ids).size).toBe(101);
    expect(await ping(ids[0])).toBe(404);
    expect(await ping(ids[1])).toBe(200);
    expect(await ping(ids[100])).toBe(200);
  });
});

it("refuses another session while a hundred have their client connected", async () => {
  await withServer(async (port) => {
    const streams: IncomingMessage[] = [];
    for (let count = 0; count < 100; count += 1) {
      const { id } = await finish(send(port, INITIALIZE));
      streams.push(await send(port, undefined, { "mcp-session-id": id }));
    }

    expect(await initialize(port)).toBe(503);
    streams[50]?.destroy();
    // The server notices the closed connection a moment later.
    await vi.waitFor(async () => expect(await initialize(port)).toBe(200));
  });
});
