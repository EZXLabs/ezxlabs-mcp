import { readFileSync } from "node:fs";
import { expect, it } from "vitest";

const ROOT = new URL("../", import.meta.url);

/** Read a file of the repository. */
function read(name: string): string {
  return readFileSync(new URL(name, ROOT), "utf8");
}

const manifest = JSON.parse(read("package.json")) as {
  name: string;
  version: string;
  mcpName: string;
};
const server = JSON.parse(read("server.json")) as {
  name: string;
  version: string;
  description: string;
  packages: Array<{
    identifier: string;
    version: string;
    registryType: string;
    environmentVariables: Array<{ name: string }>;
  }>;
};
const pkg = server.packages[0];

it("matches the npm package in server.json", () => {
  expect(server.version).toBe(manifest.version);
  expect(pkg?.version).toBe(manifest.version);
  expect(pkg?.identifier).toBe(manifest.name);
  expect(pkg?.registryType).toBe("npm");
  expect(server.description.length).toBeLessThanOrEqual(100);
});

it("names the Registry server in package.json, which proves the npm package's ownership", () => {
  expect(manifest.mcpName).toBe(server.name);
});

it("lists only variables the server reads in server.json", () => {
  const settingsSource = read("src/settings.ts");

  for (const variable of pkg?.environmentVariables ?? []) {
    expect(settingsSource, variable.name).toContain(`"${variable.name}"`);
  }
});

it("never mentions internal details in public docs", () => {
  for (const name of [
    "README.md",
    "README.zh-CN.md",
    "server.json",
    "skills/ezcapsolver/SKILL.md",
  ]) {
    const text = read(name).toLowerCase();
    expect(text, name).not.toContain("x-api-key");
    expect(/\bbypass/.test(text), name).toBe(false);
  }
});
