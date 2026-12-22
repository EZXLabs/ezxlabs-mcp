/**
 * Read-only resources: the guide, task schemas, the error reference, SDK pages, the policy.
 *
 * @module
 */

import {
  type McpServer,
  ResourceNotFoundError,
  ResourceTemplate,
  type Variables,
} from "@modelcontextprotocol/server";
import { loadCatalog } from "./catalog.ts";
import { errorReference } from "./errors.ts";
import { installInstructions, type Language, loadIndex, normalizeLanguage } from "./examples.ts";
import { GUIDE_TOPICS, isGuideTopic, readGuide, readPolicy } from "./guide.ts";
import { pyRepr } from "./python.ts";

const MARKDOWN = "text/markdown";
const JSON_TYPE = "application/json";

/** The contents of a resource read: one text entry for the requested URI. */
function text(uri: URL, mimeType: string, body: string) {
  return { contents: [{ uri: uri.href, mimeType, text: body }] };
}

/** The value of one URI template variable. */
function variable(variables: Variables, name: string): string {
  const value = variables[name];
  return Array.isArray(value) ? value.join(",") : String(value ?? "");
}

/** Register every resource on `server`. */
export function registerResources(server: McpServer): void {
  const catalog = loadCatalog();

  server.registerResource(
    "guide",
    "ezcapsolver://guide",
    {
      title: "EzCapSolver agent guide",
      description: "How to identify a CAPTCHA, fill in its parameters, solve it and use it.",
      mimeType: MARKDOWN,
    },
    (uri) => text(uri, MARKDOWN, readGuide("overview")),
  );

  server.registerResource(
    "guide-topic",
    new ResourceTemplate("ezcapsolver://guide/{topic}", { list: undefined }),
    {
      title: "EzCapSolver guide topic",
      description: `One topic of the guide: ${GUIDE_TOPICS.join(", ")}.`,
      mimeType: MARKDOWN,
    },
    (uri, variables) => {
      const topic = variable(variables, "topic");
      if (!isGuideTopic(topic)) {
        throw new ResourceNotFoundError(
          uri.href,
          `No guide topic ${pyRepr(topic)}; topics: ${GUIDE_TOPICS.join(", ")}.`,
        );
      }
      return text(uri, MARKDOWN, readGuide(topic));
    },
  );

  server.registerResource(
    "task-schema",
    new ResourceTemplate("ezcapsolver://tasks/{task_type}", { list: undefined }),
    {
      title: "Task type schema",
      description: "Parameters, example and result fields of one task type, as JSON.",
      mimeType: JSON_TYPE,
    },
    (uri, variables) => {
      const taskType = variable(variables, "task_type");
      const spec = catalog.get(taskType);
      if (spec === undefined) {
        throw new ResourceNotFoundError(uri.href, `Unknown task type ${pyRepr(taskType)}.`);
      }
      return text(uri, JSON_TYPE, JSON.stringify(spec.detail(), null, 2));
    },
  );

  server.registerResource(
    "errors",
    "ezcapsolver://errors",
    {
      title: "Error code reference",
      description: "Every documented EzCaptcha, EzProxy and server error code, as JSON.",
      mimeType: JSON_TYPE,
    },
    (uri) => text(uri, JSON_TYPE, JSON.stringify(errorReference(), null, 2)),
  );

  server.registerResource(
    "sdk",
    new ResourceTemplate("ezcapsolver://sdk/{language}", { list: undefined }),
    {
      title: "SDK quick reference",
      description: "Install command and available examples of one SDK language.",
      mimeType: MARKDOWN,
    },
    (uri, variables) => {
      const requested = variable(variables, "language");
      const language = normalizeLanguage(requested);
      if (language === undefined) {
        throw new ResourceNotFoundError(uri.href, `Unsupported SDK language ${pyRepr(requested)}.`);
      }
      return text(uri, MARKDOWN, sdkPage(language));
    },
  );

  server.registerResource(
    "acceptable-use",
    "ezcapsolver://policy/acceptable-use",
    {
      title: "Acceptable use policy",
      description: "Where and how the service may be used.",
      mimeType: MARKDOWN,
    },
    (uri) => text(uri, MARKDOWN, readPolicy()),
  );
}

/** Render the Markdown quick reference of one SDK. */
function sdkPage(language: Language): string {
  const index = loadIndex();
  const source = index.sources[language];
  const entries = index.examples[language];
  const taskTypes = Object.keys(entries.task_types)
    .sort()
    .map((name) => `\`${name}\``)
    .join(", ");
  const topics = Object.keys(entries.topics)
    .sort()
    .map((name) => `\`${name}\``)
    .join(", ");
  return (
    `# EzCapSolver SDK for ${language}\n\n` +
    `- Install: \`${installInstructions(language)}\`\n` +
    `- Repository: ${source.repository} (examples from ${source.ref})\n` +
    "- The API key is read from the `EZCAPSOLVER_API_KEY` environment variable or passed " +
    "explicitly; never hard-code it.\n\n" +
    `Examples for task types: ${taskTypes}.\n\n` +
    `General examples: ${topics}.\n\n` +
    "Get one with the `get_sdk_example` tool.\n"
  );
}
