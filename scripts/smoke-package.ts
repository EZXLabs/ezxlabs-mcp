/**
 * Install a packed tarball into an empty directory and run the server from it.
 *
 * Static checks do not prove the package works: this installs it the way npx
 * does, checks `--version`, then holds a short stdio session (initialize,
 * tools/list, one tool call) against the installed command.
 *
 *     node scripts/smoke-package.ts dist-pack/ezxlabs-mcp-0.1.0.tgz 0.1.0
 */

import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

/** Install the tarball into `directory` and return the path of the installed command. */
function install(directory: string, tarball: string): string {
  execFileSync("npm", ["init", "-y"], { cwd: directory, stdio: "ignore" });
  execFileSync("npm", ["install", "--no-audit", "--no-fund", resolve(tarball)], {
    cwd: directory,
    stdio: "ignore",
  });
  return join(directory, "node_modules", ".bin", "ezxlabs-mcp");
}

/** Send JSON-RPC messages over stdio and return the replies by id. */
function session(
  command: string,
  messages: unknown[],
): Promise<Map<number, Record<string, unknown>>> {
  return new Promise((resolvePromise, reject) => {
    // No keys are passed and the only call is the free `list_task_types`, so
    // nothing reaches an API.
    const child = spawn(command, [], { env: { PATH: process.env["PATH"] ?? "" } });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`no answer within 30 seconds; stderr: ${stderr}`));
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", () => {
      clearTimeout(timer);
      const replies = new Map<number, Record<string, unknown>>();
      for (const line of stdout.split("\n").filter((item) => item.trim() !== "")) {
        const reply = JSON.parse(line) as Record<string, unknown>;
        if (typeof reply["id"] === "number") replies.set(reply["id"], reply);
      }
      resolvePromise(replies);
    });
    child.stdin.end(messages.map((message) => `${JSON.stringify(message)}\n`).join(""));
  });
}

/** Install the tarball into a temporary directory, check it, then remove the directory. */
async function main(tarball: string, expected: string): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "ezxlabs-mcp-smoke-"));
  try {
    await check(install(directory, tarball), expected);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Run the checks against the installed command; throw on the first failure. */
async function check(command: string, expected: string): Promise<void> {
  const version = execFileSync(command, ["--version"], { encoding: "utf8" }).trim();
  if (version !== `ezxlabs-mcp ${expected}`) throw new Error(`--version printed ${version}`);
  console.log(`version ok: ${version}`);

  const replies = await session(command, [
    {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "smoke", version: "0" },
      },
    },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "list_task_types", arguments: {} },
    },
  ]);
  const tools = (replies.get(2)?.["result"] as { tools?: unknown[] } | undefined)?.tools ?? [];
  const listed = (
    replies.get(3)?.["result"] as { structuredContent?: { count?: number } } | undefined
  )?.structuredContent?.count;
  if (tools.length < 10) throw new Error(`tools/list returned ${tools.length} tools`);
  if (listed !== 23) throw new Error(`list_task_types counted ${listed} task types`);
  console.log(`stdio ok: ${tools.length} tools, ${listed} task types`);
}

const [tarball, expected] = process.argv.slice(2);
if (tarball === undefined || expected === undefined) {
  console.error("usage: node scripts/smoke-package.ts <tarball> <expected version>");
  process.exitCode = 2;
} else {
  main(tarball, expected).catch((error: unknown) => {
    console.error(`smoke test failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  });
}
