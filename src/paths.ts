/**
 * Locations of the files shipped next to the code.
 *
 * The sources live in `src/` and the bundle in `dist/`; both sit one level
 * below the package root, so the same relative URL works from either.
 *
 * @module
 */

import { readFileSync } from "node:fs";

/** Directory holding the bundled data: error reference, task catalog, examples. */
export const DATA_DIR = new URL("../data/", import.meta.url);

/** The package's own `package.json`. */
export const PACKAGE_JSON = new URL("../package.json", import.meta.url);

/**
 * Read and parse a JSON file shipped in the data directory.
 *
 * @param relativePath - Path below the data directory, such as `errors.json`.
 */
export function readDataJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(new URL(relativePath, DATA_DIR), "utf8")) as T;
}

/**
 * Read a text file shipped in the data directory.
 *
 * @param relativePath - Path below the data directory.
 */
export function readDataText(relativePath: string): string {
  return readFileSync(new URL(relativePath, DATA_DIR), "utf8");
}
