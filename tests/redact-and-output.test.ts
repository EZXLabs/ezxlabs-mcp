import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToolError } from "../src/errors.ts";
import { checkWritable, writePrivateFile, writePrivateJson } from "../src/output.ts";
import { maskProxy, redactSecrets, redactText, summarizeLongStrings } from "../src/redact.ts";

let tmp: string;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "ezxlabs-output-")));
});

const mode = (path: string): number => statSync(path).mode & 0o777;

it("masks URL passwords and known secrets", () => {
  const text = "proxy http://alice:hunter2@proxy.example.com:8080 failed for key KEY123";

  const redacted = redactText(text, ["KEY123", null]);

  expect(redacted).not.toContain("hunter2");
  expect(redacted).not.toContain("KEY123");
  expect(redacted).toContain("http://alice:***@proxy.example.com:8080");
});

it("masks known secrets at any depth and nothing else", () => {
  const untouched = {
    headers: { origin: "https://example.com", contact: "ops@example.com" },
    body: '{"site":"https://example.com","email":"ops@example.com"}',
    code: 200,
  };

  const redacted = redactSecrets(
    { ...untouched, log: ["via http://alice:hunter2@proxy.example.com:8080", null] },
    ["hunter2", undefined],
  );

  expect(redacted).toEqual({
    ...untouched,
    log: ["via http://alice:***@proxy.example.com:8080", null],
  });
});

it("masks a proxy in both formats", () => {
  expect(maskProxy("http://alice:pw@proxy.example.com:8080")).toBe(
    "http://alice:***@proxy.example.com:8080",
  );
  expect(maskProxy("http://proxy.example.com:8080:alice:pw")).toBe(
    "http://proxy.example.com:8080:alice:***",
  );
  expect(maskProxy("not-a-proxy")).toBe("***");
});

it("keeps short values when summarizing", () => {
  const value = { token: "x".repeat(100), nested: [{ ua: "Mozilla" }], count: 3 };

  const summary = summarizeLongStrings(value) as Record<string, unknown>;

  expect(String(summary["token"])).toMatch(/^<100 chars, sha256 /);
  expect(summary["nested"]).toEqual([{ ua: "Mozilla" }]);
  expect(summary["count"]).toBe(3);
});

it("writes a file only the owner can read", () => {
  const path = writePrivateFile(join(tmp, "out", "result.txt"), "secret");

  expect(readFileSync(path, "utf8")).toBe("secret");
  expect(mode(path)).toBe(0o600);
});

it("refuses to overwrite a file", () => {
  const target = join(tmp, "result.json");
  writeFileSync(target, "old");

  expect(() => writePrivateFile(target, "new")).toThrow(ToolError);
  expect(() => writePrivateFile(target, "new")).toThrow("overwrite=true");
  expect(readFileSync(target, "utf8")).toBe("old");
});

it("spots what a later write would refuse", () => {
  const existing = join(tmp, "result.json");
  writeFileSync(existing, "old");

  checkWritable(join(tmp, "new.json"));
  checkWritable(existing, true);
  expect(() => checkWritable(existing)).toThrow("overwrite=true");
  expect(() => checkWritable(tmp, true)).toThrow("is a directory");
});

it("tightens the permissions of an overwritten file", () => {
  const target = join(tmp, "result.json");
  writeFileSync(target, "old");
  chmodSync(target, 0o644);

  writePrivateJson(target, { a: 1 }, true);

  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ a: 1 });
  expect(mode(target)).toBe(0o600);
});

describe("relative paths", () => {
  let previous: string;

  beforeEach(() => {
    previous = process.cwd();
    process.chdir(tmp);
  });

  afterEach(() => {
    process.chdir(previous);
  });

  it("resolve against the working directory", () => {
    const path = writePrivateFile("result.txt", "ok");

    expect(path).toBe(join(tmp, "result.txt"));
  });
});
