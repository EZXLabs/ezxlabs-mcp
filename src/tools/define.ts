/**
 * Registering tools with the exact schemas the Python version advertised.
 *
 * Each tool declares its parameters once, as a zod object, for validation,
 * defaults and types. The JSON Schema clients see is derived from it and then
 * written the way pydantic wrote it: a nullable value as `anyOf` with `null`,
 * a free-form object as `additionalProperties: true`, no `$schema`. Every tool
 * returns an object, advertised as one.
 *
 * @module
 */

import { fromJsonSchema, type McpServer, type ServerContext } from "@modelcontextprotocol/server";
import * as z from "zod";
import { toolError } from "../errors.ts";

/** Behaviour hints clients use to decide on confirmation. */
export interface ToolHints {
  readOnlyHint: boolean;
  destructiveHint?: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** A free, read-only tool that needs nothing outside this server. */
export const READ_ONLY_LOCAL: ToolHints = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: false,
};

/** A free, read-only tool that calls a remote service. */
export const READ_ONLY_WEB: ToolHints = {
  readOnlyHint: true,
  idempotentHint: true,
  openWorldHint: true,
};

/** A tool that creates billed tasks. */
export const PAID: ToolHints = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

/**
 * A tool that calls a remote service and can write a file the caller names,
 * replacing one that exists when the call sets `overwrite`.
 */
export const WRITES_FILE: ToolHints = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: true,
};

/** What a tool returns: the structured result. */
export type ToolResult = Record<string, unknown>;

/** Context a tool handler receives, for progress notifications. */
export type ToolContext = ServerContext;

/** A tool's metadata and parameters. */
export interface ToolDefinition<Shape extends z.ZodRawShape> {
  name: string;
  title: string;
  description: string;
  annotations: ToolHints;
  params: Shape;
}

const OBJECT_RESULT = { type: "object", additionalProperties: true } as const;

/**
 * The input schema of each tool, by the tool's name.
 *
 * Every HTTP session registers the tools on a server of its own, and the SDK
 * never lets go of a schema it compiled. So each one is compiled once and
 * shared, or closing a session would not free its memory.
 */
const inputSchemas = new Map<string, ReturnType<typeof fromJsonSchema>>();

/**
 * Register a tool whose handler gets its arguments parsed and defaulted.
 *
 * @param server - Server to register on.
 * @param definition - Name, title, description, hints and zod parameters.
 * @param handler - Returns the structured result; throws a ToolError on failure.
 */
export function defineTool<Shape extends z.ZodRawShape>(
  server: McpServer,
  definition: ToolDefinition<Shape>,
  handler: (
    args: z.output<z.ZodObject<Shape>>,
    ctx: ToolContext,
  ) => Promise<ToolResult> | ToolResult,
): void {
  const params = z.object(definition.params);
  let inputSchema = inputSchemas.get(definition.name);
  if (inputSchema === undefined) {
    inputSchema = fromJsonSchema(pythonStyleSchema(params));
    inputSchemas.set(definition.name, inputSchema);
  }
  server.registerTool(
    definition.name,
    {
      title: definition.title,
      description: definition.description,
      inputSchema,
      outputSchema: fromJsonSchema(OBJECT_RESULT),
      annotations: definition.annotations,
    },
    async (raw: unknown, ctx: ToolContext) => {
      const parsed = params.safeParse(raw ?? {});
      if (!parsed.success) {
        throw toolError("INVALID_PARAMS", `Invalid arguments: ${z.prettifyError(parsed.error)}`);
      }
      const result = await handler(parsed.data, ctx);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
        structuredContent: result,
      };
    },
  );
}

/** Derive the JSON Schema of a parameter object, written as pydantic wrote it. */
export function pythonStyleSchema(params: z.ZodObject<z.ZodRawShape>): Record<string, unknown> {
  const generated = z.toJSONSchema(params, { io: "input", target: "draft-2020-12" }) as Record<
    string,
    unknown
  >;
  const {
    $schema: _schema,
    additionalProperties: _extra,
    required,
    properties,
    ...rest
  } = generated;
  const root: Record<string, unknown> = { ...rest, type: "object", properties: {} };
  root["properties"] = Object.fromEntries(
    Object.entries((properties ?? {}) as Record<string, Record<string, unknown>>).map(
      ([name, schema]) => [name, normalise(schema)],
    ),
  );
  if (Array.isArray(required) && required.length > 0) root["required"] = required;
  return root;
}

/** Rewrite one property schema the way pydantic writes the same type. */
function normalise(schema: Record<string, unknown>): Record<string, unknown> {
  const { type, anyOf, ...rest } = schema;
  if (Array.isArray(type) && type.includes("null")) {
    // zod writes `string | null` as a type list; pydantic as anyOf with null.
    const inner = type.filter((kind) => kind !== "null");
    const { description, default: fallback, ...constraints } = rest;
    const options = [
      ...inner.map((kind) => plainObject({ ...constraints, type: kind })),
      { type: "null" },
    ];
    return withMeta({ anyOf: options }, description, fallback, "default" in rest);
  }
  if (Array.isArray(anyOf)) {
    return {
      ...rest,
      anyOf: anyOf.map((option) => plainObject(option as Record<string, unknown>)),
    };
  }
  return plainObject({ ...rest, ...(type === undefined ? {} : { type }) });
}

/**
 * Write a free-form record as `{type: object, additionalProperties: true}`, and
 * drop the safe-integer bounds `z.int()` adds when only one bound was given.
 */
function plainObject(input: Record<string, unknown>): Record<string, unknown> {
  const schema = { ...input };
  if (schema["maximum"] === Number.MAX_SAFE_INTEGER) delete schema["maximum"];
  if (schema["minimum"] === Number.MIN_SAFE_INTEGER) delete schema["minimum"];
  if (schema["type"] !== "object" || schema["properties"] !== undefined) return schema;
  const { propertyNames: _names, additionalProperties: _values, ...rest } = schema;
  return { ...rest, additionalProperties: true };
}

/** Put the description and default back on a schema rewritten as anyOf. */
function withMeta(
  schema: Record<string, unknown>,
  description: unknown,
  fallback: unknown,
  hasDefault: boolean,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...schema };
  if (hasDefault) result["default"] = fallback;
  if (description !== undefined) result["description"] = description;
  return result;
}

/**
 * Send a progress notification, ignoring clients that went away.
 *
 * Nothing is sent unless the client asked for progress with a token.
 */
export async function reportProgress(
  ctx: ToolContext,
  progress: number,
  total: number | undefined,
  message: string,
): Promise<void> {
  const progressToken = ctx.mcpReq._meta?.progressToken;
  if (progressToken === undefined) return;
  try {
    await ctx.mcpReq.notify({
      method: "notifications/progress",
      params: { progressToken, progress, ...(total === undefined ? {} : { total }), message },
    });
  } catch {
    // The client may have disconnected; progress is best effort.
  }
}
