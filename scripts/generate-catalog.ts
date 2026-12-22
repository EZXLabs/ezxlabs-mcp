/**
 * Build `data/catalog.json` from the type declarations of ezcapsolver-js.
 *
 * The Python version of this server read its task catalog from the SDK's
 * dataclasses at runtime. TypeScript types do not exist at runtime, so this
 * script reads them once with the compiler API instead: for every task type it
 * records the request fields of `ParamsByTaskType[type]` (name, JSON Schema,
 * whether it is required, the JSDoc description) and the result fields of
 * `SolutionByTaskType[type]`.
 *
 * Run it after upgrading the SDK:
 *
 *     pnpm run generate:catalog          # rewrite data/catalog.json
 *     pnpm run generate:catalog --check  # fail if it is out of date
 *
 * A test runs the same comparison, so a stale catalog fails CI.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { KNOWN_TASK_TYPES, SDK_VERSION } from "ezcapsolver-js";
import ts from "typescript";

/** A JSON Schema fragment. */
export type JsonSchema = Record<string, unknown>;

/** One request field of a task type. */
export interface GeneratedField {
  wire: string;
  schema: JsonSchema;
  required: boolean;
  description: string;
}

/** One result field of a task type. */
export interface GeneratedSolutionField {
  field: string;
  description: string;
}

/** What the SDK's types say about one task type. */
export interface GeneratedTaskType {
  fields: GeneratedField[];
  solution_fields: GeneratedSolutionField[];
}

/** The content of `data/catalog.json`. */
export interface GeneratedCatalog {
  sdk_version: string;
  task_types: Record<string, GeneratedTaskType>;
}

/** Fields every task model inherits for pass-through parameters. */
const PASS_THROUGH = "extra";

/** Path of `data/catalog.json`. */
export const CATALOG_PATH = fileURLToPath(new URL("../data/catalog.json", import.meta.url));

/** Locate the declaration file `ezcapsolver-js` resolves to. */
function sdkDeclarations(): string {
  const manifestPath = fileURLToPath(import.meta.resolve("ezcapsolver-js/package.json"));
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    exports: { ".": { import: { types: string } } };
  };
  return join(dirname(manifestPath), manifest.exports["."].import.types);
}

/** Build the catalog from the installed SDK. */
export function buildCatalog(): GeneratedCatalog {
  const entry = sdkDeclarations();
  const program = ts.createProgram([entry], {
    strict: true,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2023,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
  });
  const reader = new DeclarationReader(program, entry);
  const params = reader.exportedType("ParamsByTaskType");
  const solutions = reader.exportedType("SolutionByTaskType");
  const taskTypes: Record<string, GeneratedTaskType> = {};
  for (const taskType of KNOWN_TASK_TYPES) {
    taskTypes[taskType] = {
      fields: reader.fields(reader.memberType(params, taskType)),
      solution_fields: reader.solutionFields(reader.memberType(solutions, taskType)),
    };
  }
  return { sdk_version: SDK_VERSION, task_types: taskTypes };
}

/** Serialise a catalog the way it is stored in the repository. */
export function formatCatalog(catalog: GeneratedCatalog): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

/** Reads the parts of the SDK's declarations the catalog needs. */
class DeclarationReader {
  readonly #checker: ts.TypeChecker;
  readonly #exports: ts.Symbol[];

  /** Open the declaration entry point and list its exports. */
  constructor(program: ts.Program, entry: string) {
    this.#checker = program.getTypeChecker();
    const source = program.getSourceFile(entry);
    if (source === undefined) throw new Error(`cannot read ${entry}`);
    const moduleSymbol = this.#checker.getSymbolAtLocation(source);
    if (moduleSymbol === undefined) throw new Error(`${entry} is not a module`);
    this.#exports = this.#checker.getExportsOfModule(moduleSymbol);
  }

  /** Return the declared type of an exported interface or type alias. */
  exportedType(name: string): ts.Type {
    let symbol = this.#exports.find((candidate) => candidate.name === name);
    if (symbol === undefined) throw new Error(`ezcapsolver-js does not export ${name}`);
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = this.#checker.getAliasedSymbol(symbol);
    return this.#checker.getDeclaredTypeOfSymbol(symbol);
  }

  /** Return the type of one property of a mapping interface such as `ParamsByTaskType`. */
  memberType(mapping: ts.Type, name: string): ts.Type {
    const property = mapping.getProperty(name);
    if (property === undefined) throw new Error(`no entry for ${name}`);
    return this.#checker.getTypeOfSymbol(property);
  }

  /** Describe the request fields of a task model. */
  fields(model: ts.Type): GeneratedField[] {
    return this.#checker
      .getPropertiesOfType(model)
      .filter((property) => property.name !== PASS_THROUGH)
      .map((property) => ({
        wire: property.name,
        schema: this.#propertySchema(property),
        required: (property.flags & ts.SymbolFlags.Optional) === 0,
        description: this.#description(property),
      }));
  }

  /** Describe the result fields of a solution model. */
  solutionFields(model: ts.Type): GeneratedSolutionField[] {
    return this.#checker.getPropertiesOfType(model).map((property) => ({
      field: property.name,
      description: this.#description(property),
    }));
  }

  /** Return the JSDoc of a property as one line of plain text. */
  #description(property: ts.Symbol): string {
    const text = ts.displayPartsToString(property.getDocumentationComment(this.#checker));
    return text
      .replace(
        /\{@link(?:code|plain)?\s+([^\s}|]+)(?:[\s|]+([^}]*))?\}/g,
        (_match, target, label) => String(label || target).trim(),
      )
      .replace(/\s+/g, " ")
      .trim();
  }

  /** JSON Schema of a property, keeping enum values in their declared order. */
  #propertySchema(property: ts.Symbol): JsonSchema {
    const declaration = property.valueDeclaration;
    const typeNode =
      declaration !== undefined && ts.isPropertySignature(declaration)
        ? declaration.type
        : undefined;
    const ordered = typeNode === undefined ? undefined : this.#literalsInOrder(typeNode);
    const schema = this.#schemaFor(this.#checker.getTypeOfSymbol(property));
    if (ordered !== undefined && Array.isArray(schema["enum"])) {
      const declared = new Set(schema["enum"] as unknown[]);
      if (ordered.length === declared.size && ordered.every((value) => declared.has(value))) {
        schema["enum"] = ordered;
      }
    }
    return schema;
  }

  /**
   * Return the literal values of a union in the order the source writes them.
   *
   * The checker orders union members by when it created each literal type,
   * which is not the declared order. Enum order matters because examples use
   * the first value.
   */
  #literalsInOrder(node: ts.TypeNode): unknown[] | undefined {
    if (ts.isTypeReferenceNode(node)) return this.#aliasLiterals(node);
    if (ts.isUnionTypeNode(node)) return this.#unionLiterals(node);
    return literalValue(node);
  }

  /** Follow a reference to a type alias and read its literals. */
  #aliasLiterals(node: ts.TypeReferenceNode): unknown[] | undefined {
    const symbol = this.#checker.getSymbolAtLocation(node.typeName);
    const resolved =
      symbol !== undefined && symbol.flags & ts.SymbolFlags.Alias
        ? this.#checker.getAliasedSymbol(symbol)
        : symbol;
    const alias = resolved?.declarations?.find(ts.isTypeAliasDeclaration);
    return alias === undefined ? undefined : this.#literalsInOrder(alias.type);
  }

  /** Read the literals of a union in order; `undefined` if a member is not a literal. */
  #unionLiterals(node: ts.UnionTypeNode): unknown[] | undefined {
    const values: unknown[] = [];
    for (const member of node.types) {
      if (member.kind === ts.SyntaxKind.UndefinedKeyword) continue;
      const nested = this.#literalsInOrder(member);
      if (nested === undefined) return undefined;
      values.push(...nested);
    }
    return values;
  }

  /** Translate a TypeScript type into JSON Schema, as the Python catalog did for annotations. */
  #schemaFor(type: ts.Type): JsonSchema {
    const flags = type.flags;
    if (flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) return {};
    if (type.isUnion()) return this.#unionSchema(type);
    if (type.isIntersection()) {
      // `number & {}` and `string & {}` keep literal autocompletion while
      // accepting any value of the primitive; they mean the primitive.
      const primitive = type.types.find(
        (member) => member.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.StringLike),
      );
      return primitive === undefined ? {} : this.#schemaFor(primitive);
    }
    const primitive = primitiveSchema(type);
    if (primitive !== undefined) return primitive;
    if (this.#checker.isArrayType(type)) {
      const [item] = this.#checker.getTypeArguments(type as ts.TypeReference);
      return { type: "array", items: item === undefined ? {} : this.#schemaFor(item) };
    }
    if (flags & ts.TypeFlags.Object) return this.#objectSchema(type);
    return {};
  }

  /** Schema of a union: optional `undefined` dropped, literal unions as enums. */
  #unionSchema(type: ts.UnionType): JsonSchema {
    const members = type.types.filter(
      (member) =>
        !(member.flags & (ts.TypeFlags.Undefined | ts.TypeFlags.Null | ts.TypeFlags.Void)),
    );
    // `boolean` is the union `true | false`.
    if (
      members.length > 0 &&
      members.every((member) => member.flags & ts.TypeFlags.BooleanLiteral)
    ) {
      return { type: "boolean" };
    }
    if (
      members.length > 0 &&
      members.every((member) => member.flags & ts.TypeFlags.StringLiteral)
    ) {
      return {
        type: "string",
        enum: members.map((member) => (member as ts.StringLiteralType).value),
      };
    }
    if (
      members.length > 0 &&
      members.every((member) => member.flags & ts.TypeFlags.NumberLiteral)
    ) {
      return {
        type: "number",
        enum: members.map((member) => (member as ts.NumberLiteralType).value),
      };
    }
    const schemas = members.map((member) => this.#schemaFor(member));
    if (schemas.length === 1) return schemas[0] as JsonSchema;
    const kinds = new Set(schemas.map((schema) => schema["type"]));
    if (kinds.size === 1 && !kinds.has(undefined)) return { type: [...kinds][0] };
    return { anyOf: schemas };
  }

  /** Schema of an object type: a free-form record, or a nested model with its own fields. */
  #objectSchema(type: ts.Type): JsonSchema {
    const properties = this.#checker.getPropertiesOfType(type);
    if (properties.length === 0) return { type: "object" };
    const nested: Record<string, JsonSchema> = {};
    for (const property of properties) {
      const schema = this.#propertySchema(property);
      const description = this.#description(property);
      nested[property.name] = description ? { ...schema, description } : schema;
    }
    return { type: "object", properties: nested };
  }
}

/** The value of a string or number literal type node, as a one-element list. */
function literalValue(node: ts.TypeNode): unknown[] | undefined {
  if (!ts.isLiteralTypeNode(node)) return undefined;
  const literal = node.literal;
  if (ts.isStringLiteral(literal)) return [literal.text];
  if (ts.isNumericLiteral(literal)) return [Number(literal.text)];
  return undefined;
}

/** Schema of a boolean, string or number type, literal or not; `undefined` for anything else. */
function primitiveSchema(type: ts.Type): JsonSchema | undefined {
  const flags = type.flags;
  if (flags & ts.TypeFlags.BooleanLike) return { type: "boolean" };
  if (flags & ts.TypeFlags.StringLiteral) {
    return { type: "string", enum: [(type as ts.StringLiteralType).value] };
  }
  if (flags & ts.TypeFlags.NumberLiteral) {
    return { type: "number", enum: [(type as ts.NumberLiteralType).value] };
  }
  if (flags & ts.TypeFlags.StringLike) return { type: "string" };
  if (flags & ts.TypeFlags.NumberLike) return { type: "number" };
  return undefined;
}

/** Write the catalog, or with `--check` compare it with the stored one. */
function main(argv: readonly string[]): number {
  const generated = formatCatalog(buildCatalog());
  if (argv.includes("--check")) {
    const stored = readFileSync(CATALOG_PATH, "utf8");
    if (stored !== generated) {
      console.error("data/catalog.json is out of date; run pnpm run generate:catalog");
      return 1;
    }
    console.log("data/catalog.json is up to date");
    return 0;
  }
  writeFileSync(CATALOG_PATH, generated);
  const count = Object.keys((JSON.parse(generated) as GeneratedCatalog).task_types).length;
  console.log(`wrote ${count} task types to data/catalog.json (ezcapsolver-js ${SDK_VERSION})`);
  return 0;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = main(process.argv.slice(2));
}
