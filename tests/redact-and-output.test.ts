import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  const path = writePrivateFile(tmp, join(tmp, "out", "result.txt"), "secret");

  expect(readFileSync(path, "utf8")).toBe("secret");
  expect(mode(path)).toBe(0o600);
});

it("refuses to overwrite a file", () => {
  const target = join(tmp, "result.json");
  writeFileSync(target, "old");

  expect(() => writePrivateFile(tmp, target, "new")).toThrow(ToolError);
  expect(() => writePrivateFile(tmp, target, "new")).toThrow("overwrite=true");
  expect(readFileSync(target, "utf8")).toBe("old");
});

it("spots what a later write would refuse", () => {
  const existing = join(tmp, "result.json");
  writeFileSync(existing, "old");

  checkWritable(tmp, join(tmp, "new.json"));
  checkWritable(tmp, existing, true);
  expect(() => checkWritable(tmp, existing)).toThrow("overwrite=true");
  expect(() => checkWritable(tmp, tmp, true)).toThrow("is a directory");
});

it("tightens the permissions of an overwritten file", () => {
  const target = join(tmp, "result.json");
  writeFileSync(target, "old");
  chmodSync(target, 0o644);

  writePrivateJson(tmp, target, { a: 1 }, true);

  expect(JSON.parse(readFileSync(target, "utf8"))).toEqual({ a: 1 });
  expect(mode(target)).toBe(0o600);
});

describe("the output folder", () => {
  let folder: string;
  let outside: string;

  beforeEach(() => {
    folder = join(tmp, "project");
    outside = join(tmp, "outside");
    mkdirSync(folder);
    mkdirSync(outside);
    writeFileSync(join(outside, "profile"), "old");
  });

  it("is where a relative path starts, and is created when missing", () => {
    const configured = join(tmp, "not", "there", "yet");

    expect(writePrivateFile(configured, "a/result.txt", "ok")).toBe(
      join(configured, "a", "result.txt"),
    );
  });

  it.each([
    ["a relative path", () => "../outside/profile"],
    ["an absolute path", () => join(outside, "profile")],
    ["a file link", () => link("file", join(outside, "profile"))],
    ["a folder link", () => join(link("folder", outside), "profile")],
  ])("cannot be left through %s", (_, path) => {
    const target = path();

    expect(() => checkWritable(folder, target, true)).toThrow("the only folder files are written");
    expect(() => writePrivateFile(folder, target, "new", true)).toThrow(ToolError);
    expect(readFileSync(join(outside, "profile"), "utf8")).toBe("old");
  });

  it.each([
    ["a file link", () => link("file", join(outside, "new"))],
    ["a folder link", () => join(link("folder", join(outside, "new")), "result.json")],
    ["a link to itself", () => link("loop", join(folder, "loop"))],
  ])("cannot be left through %s that leads nowhere", (_, path) => {
    const target = path();

    expect(() => writePrivateFile(folder, target, "new", true)).toThrow("leads nowhere");
    expect(existsSync(join(outside, "new"))).toBe(false);
  });

  it("creates nothing outside", () => {
    expect(() => writePrivateFile(folder, "../elsewhere/result.json", "new")).toThrow(ToolError);
    expect(existsSync(join(tmp, "elsewhere"))).toBe(false);
  });

  it("does not tell whether a file outside exists", () => {
    const refusal = (name: string): string => {
      try {
        checkWritable(folder, join(outside, name));
      } catch (error) {
        return String(error).replace(name, "");
      }
      return "allowed";
    };

    expect(refusal("profile")).toContain("outside");
    expect(refusal("profile")).toBe(refusal("missing"));
  });

  it("can be reached and searched through links that stay inside", () => {
    symlinkSync(folder, join(tmp, "alias"));
    mkdirSync(join(folder, "build"));
    link("latest", join(folder, "build"));

    writePrivateFile(folder, join(tmp, "alias", "latest", "result.txt"), "ok");

    expect(readFileSync(join(folder, "build", "result.txt"), "utf8")).toBe("ok");
  });

  it("allows names that only look like the parent folder", () => {
    expect(writePrivateFile(folder, "..result.txt", "ok")).toBe(join(folder, "..result.txt"));
  });

  /** Put a link into the folder and return its path. */
  function link(name: string, target: string): string {
    const path = join(folder, name);
    symlinkSync(target, path);
    return path;
  }
});

describe("without a configured output folder", () => {
  let previous: string;

  beforeEach(() => {
    previous = process.cwd();
    process.chdir(tmp);
  });

  afterEach(() => {
    process.chdir(previous);
    vi.unstubAllEnvs();
  });

  it("writes to the working directory", () => {
    const path = writePrivateFile(undefined, "result.txt", "ok");

    expect(path).toBe(join(tmp, "result.txt"));
    expect(() => writePrivateFile(undefined, "../result.txt", "ok")).toThrow("outside");
  });

  it.each([
    ["the home directory", () => tmp],
    ["a folder above it", () => dirname(tmp)],
    ["the root", () => "/"],
  ])("writes nothing in %s", (_, folder) => {
    vi.stubEnv("HOME", tmp);
    process.chdir(folder());

    expect(() => checkWritable(undefined, join(tmp, "result.txt"))).toThrow("NOT_CONFIGURED");
    expect(() => writePrivateFile(undefined, ".profile", "ok")).toThrow("EZXLABS_MCP_OUTPUT_DIR");
    // Naming the folder is the user's own choice.
    checkWritable(tmp, "result.txt");
  });
});
