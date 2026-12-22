import { readFileSync } from "node:fs";
import { EzCapSolverClient, KNOWN_TASK_TYPES } from "ezcapsolver-js";
import { expect, it } from "vitest";
import { buildCatalog, CATALOG_PATH, formatCatalog } from "../scripts/generate-catalog.ts";
import { fieldJsonSchema, loadCatalog } from "../src/catalog.ts";
import { FIELD_DEFAULTS } from "../src/task-meta.ts";

/** One task type of the Python version's catalog, dumped into a fixture. */
interface PythonSpec {
  task_type: string;
  mode: string;
  summary: string;
  family: string;
  doc_slug: string | null;
  proxy: string;
  proxy_format: string;
  hidden: boolean;
  binding: Record<string, boolean>;
  note: string;
  fields: Array<{
    wire: string;
    attribute: string;
    schema: Record<string, unknown>;
    required: boolean;
    default: unknown;
    secret: boolean;
  }>;
  solution_fields: Array<{ field: string }>;
  example_params: Record<string, unknown>;
}

const python = JSON.parse(
  readFileSync(new URL("fixtures/python-catalog.json", import.meta.url), "utf8"),
) as PythonSpec[];

/** Drop descriptions: their wording comes from each SDK and may differ. */
function withoutDescriptions(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(withoutDescriptions);
  if (schema === null || typeof schema !== "object") return schema;
  return Object.fromEntries(
    Object.entries(schema as Record<string, unknown>)
      .filter(([key]) => key !== "description")
      .map(([key, value]) => [key, key === "enum" ? value : withoutDescriptions(value)]),
  );
}

it("keeps data/catalog.json in step with the installed SDK", () => {
  expect(readFileSync(CATALOG_PATH, "utf8")).toBe(formatCatalog(buildCatalog()));
});

it.each(python.map((spec) => [spec.task_type, spec] as const))(
  "matches the Python catalog for %s",
  (taskType, expected) => {
    const spec = loadCatalog().get(taskType);
    expect(spec).toBeDefined();
    if (spec === undefined) return;

    expect({
      mode: spec.mode,
      summary: spec.summary,
      family: spec.family,
      doc_slug: spec.docSlug,
      proxy: spec.proxy,
      proxy_format: spec.proxyFormat,
      hidden: spec.hidden,
      binding: spec.binding,
      note: spec.note,
    }).toEqual({
      mode: expected.mode,
      summary: expected.summary,
      family: expected.family,
      doc_slug: expected.doc_slug,
      proxy: expected.proxy,
      proxy_format: expected.proxy_format,
      hidden: expected.hidden,
      binding: expected.binding,
      note: expected.note,
    });

    const fields = Object.fromEntries(
      spec.fields.map((field) => [
        field.wire,
        {
          attribute: field.attribute,
          schema: withoutDescriptions(fieldJsonSchema({ ...field, description: "" })),
          required: field.required,
          secret: field.secret,
        },
      ]),
    );
    const expectedFields = Object.fromEntries(
      expected.fields.map((field) => [
        field.wire,
        {
          attribute: field.attribute,
          schema: withoutDescriptions(
            field.default === null ? field.schema : { ...field.schema, default: field.default },
          ),
          required: field.required,
          secret: field.secret,
        },
      ]),
    );
    expect(fields).toEqual(expectedFields);
    expect(new Set(spec.solutionFields.map(([name]) => name))).toEqual(
      new Set(expected.solution_fields.map((field) => field.field)),
    );
    expect(spec.exampleParams()).toEqual(expected.example_params);
  },
);

it("names only existing fields in the defaults table", () => {
  const catalog = loadCatalog();
  for (const path of Object.keys(FIELD_DEFAULTS)) {
    const [taskType = "", wire = "", nested] = path.split(".");
    const field = catalog.get(taskType)?.field(wire);
    expect(field, path).toBeDefined();
    if (nested !== undefined) {
      expect(Object.keys((field?.schema["properties"] ?? {}) as object), path).toContain(nested);
    }
  }
});

it("agrees with the defaults the SDK fills in itself", async () => {
  for (const taskType of KNOWN_TASK_TYPES) {
    let body: { task: Record<string, unknown> } | undefined;
    const client = new EzCapSolverClient({
      clientKey: "test-key",
      fetch: async (_input, init) => {
        body = JSON.parse(String(init?.body)) as { task: Record<string, unknown> };
        return Response.json({ errorId: 0, taskId: "t-1" });
      },
    });
    await client.createTask({ type: taskType } as never);

    for (const [key, value] of Object.entries(body?.task ?? {})) {
      const advertised = FIELD_DEFAULTS[`${taskType}.${key}`];
      if (key !== "type" && advertised !== undefined) {
        expect(value, `${taskType}.${key}`).toEqual(advertised);
      }
    }
  }
});
