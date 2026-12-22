/**
 * Versions of this server and of the SDK it calls the API through.
 *
 * Both come from the installed packages at runtime, not from the build.
 *
 * @module
 */

import { readFileSync } from "node:fs";
import { SDK_VERSION as INSTALLED_SDK_VERSION } from "ezcapsolver-js";
import { PACKAGE_JSON } from "./paths.ts";

/** Read the `version` field of a `package.json`. */
function readVersion(url: URL | string): string {
  const manifest = JSON.parse(readFileSync(url, "utf8")) as { version?: unknown };
  return typeof manifest.version === "string" ? manifest.version : "0.0.0-dev";
}

/** Version of this package. */
export const VERSION = readVersion(PACKAGE_JSON);

/** Version of the installed `ezcapsolver-js`. */
export const SDK_VERSION: string = INSTALLED_SDK_VERSION;
