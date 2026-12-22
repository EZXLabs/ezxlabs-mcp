import { readFileSync } from "node:fs";
import type { Client } from "@modelcontextprotocol/client";
import { expect, it } from "vitest";
import { GUIDE_TOPICS, readGuide } from "../src/guide.ts";
import { buildServer } from "../src/server.ts";
import { Settings } from "../src/settings.ts";
import { call, structured, withClient } from "./helpers.ts";

const SKILL = new URL("../skills/ezcapsolver/SKILL.md", import.meta.url);
const server = () => buildServer(Settings.fromEnv({}));

/** Read a resource and return its text. */
async function read(client: Client, uri: string): Promise<string> {
  const result = await client.readResource({ uri });
  const content = result.contents[0] as { text?: string } | undefined;
  expect(content?.text).toBeDefined();
  return content?.text ?? "";
}

/** The text of a prompt's first message. */
function promptText(result: { messages: Array<{ content: unknown }> }): string {
  const content = result.messages[0]?.content as { type: string; text?: string } | undefined;
  expect(content?.type).toBe("text");
  return content?.text ?? "";
}

it("lists the resources", async () => {
  await withClient(server(), async (client) => {
    const fixed = new Set((await client.listResources()).resources.map((item) => item.uri));
    const templates = new Set(
      (await client.listResourceTemplates()).resourceTemplates.map((item) => item.uriTemplate),
    );

    for (const uri of [
      "ezcapsolver://guide",
      "ezcapsolver://errors",
      "ezcapsolver://policy/acceptable-use",
    ]) {
      expect(fixed.has(uri)).toBe(true);
    }
    for (const uri of [
      "ezcapsolver://guide/{topic}",
      "ezcapsolver://tasks/{task_type}",
      "ezcapsolver://sdk/{language}",
    ]) {
      expect(templates.has(uri)).toBe(true);
    }
  });
});

it("reads the resources", async () => {
  await withClient(server(), async (client) => {
    const overview = await read(client, "ezcapsolver://guide");
    const apply = await read(client, "ezcapsolver://guide/apply");
    const schema = JSON.parse(await read(client, "ezcapsolver://tasks/HCaptcha"));
    const errors = JSON.parse(await read(client, "ezcapsolver://errors"));
    const sdk = await read(client, "ezcapsolver://sdk/typescript");
    const policy = await read(client, "ezcapsolver://policy/acceptable-use");

    expect(overview.startsWith("# EzCapSolver agent guide")).toBe(true);
    expect(apply).toContain("cf-turnstile-response");
    expect(schema.task_type).toBe("HCaptcha");
    expect(errors.captcha).toHaveProperty("ERROR_ZERO_BALANCE");
    expect(sdk).toContain("npm install ezcapsolver-js");
    expect(policy).toContain("authorized");
  });
});

it("fails cleanly on unknown resource values", async () => {
  await withClient(server(), async (client) => {
    for (const uri of [
      "ezcapsolver://guide/nope",
      "ezcapsolver://tasks/Nope",
      "ezcapsolver://sdk/cobol",
    ]) {
      await expect(client.readResource({ uri })).rejects.toThrow(
        /no guide topic|unknown task type|unsupported/i,
      );
    }
  });
});

it("serves the prompts", async () => {
  await withClient(server(), async (client) => {
    const names = new Set((await client.listPrompts()).prompts.map((prompt) => prompt.name));
    const page = await client.getPrompt({
      name: "solve_captcha_on_page",
      arguments: { url: "https://example.com/login", hints: "Turnstile" },
    });
    const code = await client.getPrompt({
      name: "integrate_into_project",
      arguments: { language: "go" },
    });

    expect(names).toEqual(
      new Set([
        "check_setup",
        "solve_captcha_on_page",
        "integrate_into_project",
        "diagnose_failure",
      ]),
    );
    expect(promptText(page)).toContain("https://example.com/login");
    expect(promptText(page)).toContain("Hints: Turnstile");
    expect(promptText(code)).toContain("EZCAPSOLVER_API_KEY");
  });
});

it("serves the guide through get_guide", async () => {
  await withClient(server(), async (client) => {
    const fallback = structured(await call(client, "get_guide"));
    const topic = structured(await call(client, "get_guide", { topic: "troubleshooting" }));

    expect(fallback["topic"]).toBe("overview");
    expect(fallback["topics"]).toEqual([...GUIDE_TOPICS]);
    expect(topic["content"]).toBe(readGuide("troubleshooting"));
  });
});

it("mentions only existing tools in the guide and the skill", async () => {
  const full = buildServer(Settings.fromEnv({ EZPROXY_API_KEY: "k".repeat(38) }));
  const registered = await withClient(
    full,
    async (client) => new Set((await client.listTools()).tools.map((tool) => tool.name)),
  );
  const pattern = /\b((?:get|list|solve|create|explain|proxy)_[a-z_]+)\b/g;
  const texts: Record<string, string> = Object.fromEntries(
    GUIDE_TOPICS.map((topic) => [topic, readGuide(topic)]),
  );
  texts["SKILL.md"] = readFileSync(SKILL, "utf8");

  for (const [name, text] of Object.entries(texts)) {
    expect(text.replace(/^-+/, "").trim(), name).toBeTruthy();
    const unknown = [...text.matchAll(pattern)]
      .map((match) => match[1])
      .filter((tool) => !registered.has(tool ?? ""));
    expect(unknown, name).toEqual([]);
  }
});

it("gives the skill a frontmatter", () => {
  const header = readFileSync(SKILL, "utf8").split("---")[1] ?? "";

  expect(header).toContain("name: ezcapsolver");
  expect(header).toContain("description:");
});
