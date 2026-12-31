import { EventEmitter } from "node:events";
import { fromJsonSchema } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildServer } from "../src/server.ts";
import { SessionPool } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";

vi.mock("@modelcontextprotocol/server", async (importOriginal) => {
  const sdk = await importOriginal<typeof import("@modelcontextprotocol/server")>();
  return { ...sdk, fromJsonSchema: vi.fn(sdk.fromJsonSchema) };
});

const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
});

afterEach(() => {
  vi.useRealTimers();
});

/** A transport that only records whether it was closed. */
function transport() {
  return { close: vi.fn(async () => {}) };
}

/** A pool with sessions of these IDs, added a second apart, and their transports. */
function pool(max: number, ids: string) {
  const sessions = new SessionPool<ReturnType<typeof transport>>({ max });
  const transports = new Map([...ids].map((id) => [id, transport()] as const));
  for (const [id, own] of transports) {
    sessions.add(id, own);
    vi.advanceTimersByTime(1000);
  }
  return { sessions, closed: (id: string) => transports.get(id)?.close.mock.calls.length === 1 };
}

/** Send a request to a session and finish it at once; tells whether the session is there. */
function request(sessions: SessionPool<ReturnType<typeof transport>>, id: string): boolean {
  const response = new EventEmitter();
  const found = sessions.use(id, response) !== undefined;
  response.emit("close");
  return found;
}

it("closes the longest unused session when a new one needs its place", () => {
  const { sessions, closed } = pool(3, "abc");
  request(sessions, "a");

  sessions.add("d", transport());

  expect(["a", "b", "c"].map(closed)).toEqual([false, true, false]);
  expect(["a", "b", "c", "d"].map((id) => request(sessions, id))).toEqual([
    true,
    false,
    true,
    true,
  ]);
});

it("keeps a session with an open connection, however old", () => {
  const { sessions, closed } = pool(3, "abc");
  const stream = new EventEmitter();
  sessions.use("a", stream);

  vi.advanceTimersByTime(2 * HOUR);
  sessions.add("d", transport());

  expect(["a", "b", "c"].map(closed)).toEqual([false, true, true]);
  // Its hour starts when the connection ends.
  stream.emit("close");
  vi.advanceTimersByTime(HOUR - 1);
  expect(request(sessions, "a")).toBe(true);
});

it("closes a session that was unused for an hour", () => {
  const { sessions, closed } = pool(3, "ab");
  vi.advanceTimersByTime(HOUR - 2000);
  request(sessions, "b");
  vi.advanceTimersByTime(2000);

  expect(request(sessions, "a")).toBe(false);
  expect(closed("a")).toBe(true);
  expect(request(sessions, "b")).toBe(true);
});

it("is full when every session has a connection", () => {
  const { sessions } = pool(2, "ab");
  const streams = [new EventEmitter(), new EventEmitter()];

  sessions.use("a", streams[0] as EventEmitter);
  expect(sessions.isFull()).toBe(false);
  sessions.use("b", streams[1] as EventEmitter);
  expect(sessions.isFull()).toBe(true);
  streams[0]?.emit("close");
  expect(sessions.isFull()).toBe(false);
});

it("forgets a session that ended, even when a response of it closes later", () => {
  const { sessions } = pool(2, "a");
  const response = new EventEmitter();
  sessions.use("a", response);

  sessions.delete("a");
  response.emit("close");

  expect(request(sessions, "a")).toBe(false);
});

it("closes every session on request", () => {
  const { sessions, closed } = pool(3, "abc");

  sessions.closeAll();

  expect(["a", "b", "c"].map(closed)).toEqual([true, true, true]);
  expect(request(sessions, "a")).toBe(false);
});

it("compiles the tool schemas once for all sessions, since the SDK never frees one", () => {
  const settings = Settings.fromEnv({
    EZCAPSOLVER_API_KEY: "captcha-key",
    EZPROXY_API_KEY: "p".repeat(38),
  });
  const compiled = () =>
    new Set(vi.mocked(fromJsonSchema).mock.calls.map(([schema]) => schema)).size;

  buildServer(settings);
  const first = compiled();
  buildServer(settings);

  expect(first).toBeGreaterThan(1);
  expect(compiled()).toBe(first);
});
