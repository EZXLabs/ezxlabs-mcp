import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { withClient } from "./helpers.ts";

/**
 * The MCP surface of the Python version, captured with both keys configured:
 * instructions, tools, prompts, resources and resource templates. What changed
 * since the port, such as the texts of get_sdk_example or the hints and file
 * parameters of the tools that write files, is updated in the fixture.
 */
const python = JSON.parse(
  readFileSync(new URL("fixtures/python-surface.json", import.meta.url), "utf8"),
) as {
  instructions: string;
  tools: Array<Record<string, unknown> & { name: string }>;
  prompts: Array<Record<string, unknown> & { name: string }>;
  resources: Array<Record<string, unknown> & { uri: string }>;
  resource_templates: Array<Record<string, unknown> & { uriTemplate: string }>;
};

const settings = Settings.fromEnv({
  EZCAPSOLVER_API_KEY: "captcha-key",
  EZPROXY_API_KEY: "p".repeat(38),
});

/** Keep only the keys a listing entry is compared on. */
function pick(entry: object, keys: readonly string[]): Record<string, unknown> {
  const record = entry as Record<string, unknown>;
  return Object.fromEntries(
    keys.filter((key) => record[key] !== undefined).map((key) => [key, record[key]]),
  );
}

const TOOL_KEYS = ["name", "title", "description", "inputSchema", "outputSchema", "annotations"];
const PROMPT_KEYS = ["name", "title", "description", "arguments"];
const RESOURCE_KEYS = ["uri", "name", "title", "description", "mimeType"];
const TEMPLATE_KEYS = ["uriTemplate", "name", "title", "description", "mimeType"];

describe("matches the MCP surface of the Python version", () => {
  it("sends the same instructions", async () => {
    await withClient(buildServer(settings), async (client) => {
      expect(client.getInstructions()).toBe(python.instructions);
    });
  });

  it("lists the same tools in the same order", async () => {
    await withClient(buildServer(settings), async (client) => {
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(python.tools.map((tool) => tool.name));
    });
  });

  it.each(python.tools.map((tool) => [tool.name, tool] as const))(
    "defines %s identically",
    async (name, expected) => {
      await withClient(buildServer(settings), async (client) => {
        const tool = (await client.listTools()).tools.find((candidate) => candidate.name === name);
        expect(tool).toBeDefined();
        expect(pick(tool ?? {}, TOOL_KEYS)).toEqual(pick(expected, TOOL_KEYS));
      });
    },
  );

  it("defines the same prompts", async () => {
    await withClient(buildServer(settings), async (client) => {
      const { prompts } = await client.listPrompts();
      expect(prompts.map((prompt) => pick(prompt, PROMPT_KEYS))).toEqual(
        python.prompts.map((prompt) => pick(prompt, PROMPT_KEYS)),
      );
    });
  });

  it("defines the same resources and templates", async () => {
    await withClient(buildServer(settings), async (client) => {
      const { resources } = await client.listResources();
      const { resourceTemplates } = await client.listResourceTemplates();
      expect(resources.map((resource) => pick(resource, RESOURCE_KEYS))).toEqual(
        python.resources.map((resource) => pick(resource, RESOURCE_KEYS)),
      );
      expect(resourceTemplates.map((template) => pick(template, TEMPLATE_KEYS))).toEqual(
        python.resource_templates.map((template) => pick(template, TEMPLATE_KEYS)),
      );
    });
  });
});
