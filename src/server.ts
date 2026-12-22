/**
 * Assembly of the MCP server: metadata, instructions and tool groups.
 *
 * @module
 */

import { McpServer } from "@modelcontextprotocol/server";
import { getLogger } from "./logging.ts";
import { registerPrompts } from "./prompts.ts";
import { registerResources } from "./resources.ts";
import { Runtime } from "./runtime.ts";
import type { Settings } from "./settings.ts";
import { registerCoreTools } from "./tools/core.ts";
import { registerKnowledgeTools } from "./tools/knowledge.ts";
import { registerProxyTools } from "./tools/proxy.ts";
import { VERSION } from "./version.ts";

const logger = getLogger("ezxlabs_mcp.server");

/** Sent to the client when it connects. Kept short: it is read on every session. */
export const INSTRUCTIONS =
  "EzCapSolver solves CAPTCHAs through the EzCaptcha API.\n" +
  "- Look up the task type and its parameters first (list_task_types, get_task_schema), " +
  "then call solve_task.\n" +
  "- Never ask the user to paste an API key, a proxy password or a proxy connection string " +
  "into the chat. Keys are configured as environment variables, and secrets can be written " +
  "to a file instead.\n" +
  "- Use a result the way its binding_requirements say (same IP, User-Agent or TLS " +
  "fingerprint), use tokens in the same page session, and check that the website accepted " +
  'them: page_acceptance is always "unknown".\n' +
  "- Only successful tasks are charged; failed and timed-out tasks are refunded. If waiting " +
  "fails, recover the result with get_task_result instead of creating a new task.\n";

/**
 * Create the MCP server with the tool groups enabled in `settings`.
 *
 * @param settings - Validated settings.
 * @param runtime - Shared state; tests and HTTP sessions pass their own.
 * @returns A server ready to connect to any transport.
 */
export function buildServer(settings: Settings, runtime?: Runtime): McpServer {
  const state = runtime ?? new Runtime(settings);
  const server = new McpServer(
    {
      name: "ezxlabs",
      title: "EZXLabs",
      description: "Solve CAPTCHAs with EzCaptcha and manage EzProxy proxies from AI agents.",
      websiteUrl: "https://ezxlabs.com",
      version: VERSION,
    },
    { instructions: INSTRUCTIONS },
  );
  // A server built for its own runtime releases it when the session ends; a
  // shared one outlives the session.
  if (runtime === undefined) {
    server.server.onclose = () => {
      void state.close();
    };
  }
  logger.debug(`building server with tool groups ${[...settings.toolGroups].sort().join(", ")}`);
  if (settings.toolGroups.has("knowledge")) {
    registerKnowledgeTools(server, state);
    registerResources(server);
    registerPrompts(server);
  }
  if (settings.toolGroups.has("core")) registerCoreTools(server, state);
  if (settings.toolGroups.has("proxy")) registerProxyTools(server, state);
  return server;
}
