import { afterEach, expect, it, vi } from "vitest";
import { main, type Output } from "../src/main.ts";
import { VERSION } from "../src/version.ts";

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

afterEach(() => {
  vi.unstubAllEnvs();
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
