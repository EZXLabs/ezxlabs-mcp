/**
 * Versions of this server and of the SDK it calls the API through.
 *
 * Both are read at runtime, so the SDK version is the one actually installed
 * rather than the one this package was built against.
 *
 * @module
 */

import { readFileSync } from "node:fs";
import { PACKAGE_JSON } from "./paths.ts";

/** Read the `version` field of a `package.json`. */
function readVersion(url: URL | string): string {
  const manifest = JSON.parse(readFileSync(url, "utf8")) as { version?: unknown };
  return typeof manifest.version === "string" ? manifest.version : "0.0.0-dev";
}

/** Version of this package. */
export const VERSION = readVersion(PACKAGE_JSON);

/** Version of the installed `ezcapsolver-js`. */
export const SDK_VERSION = readVersion(new URL(import.meta.resolve("ezcapsolver-js/package.json")));
