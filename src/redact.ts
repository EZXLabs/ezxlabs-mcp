/**
 * Masking of keys, proxy credentials and long secrets in anything shown to the model.
 *
 * @module
 */

import { createHash } from "node:crypto";

/** `scheme://user:password@` anywhere in a text. */
const URL_CREDENTIALS = /([a-z][a-z0-9+.-]*:\/\/[^\s:@/]+):([^\s@/]+)@/gi;

/**
 * Mask known secrets and any URL password in a text.
 *
 * @param text - Text that may contain credentials, such as an API error message.
 * @param secrets - Exact values to replace wherever they appear.
 * @returns The text with each secret replaced by `***`.
 */
export function redactText(
  text: string,
  secrets: Iterable<string | null | undefined> = [],
): string {
  let redacted = text;
  for (const secret of secrets) {
    if (secret) redacted = redacted.replaceAll(secret, "***");
  }
  return redacted.replace(URL_CREDENTIALS, "$1:***@");
}

/**
 * Mask known secrets in every string of a JSON-like value, however deep.
 *
 * Each string is handled on its own and only the exact secrets are replaced.
 * Running {@link redactText} over serialised JSON instead is not safe: its URL
 * pattern can reach from one field into the next, which breaks the JSON or
 * rewrites content that holds no secret.
 */
export function redactSecrets(
  value: unknown,
  secrets: ReadonlyArray<string | null | undefined>,
): unknown {
  if (typeof value === "string") {
    let redacted = value;
    for (const secret of secrets) {
      if (secret) redacted = redacted.replaceAll(secret, "***");
    }
    return redacted;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, secrets));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, redactSecrets(item, secrets)]),
    );
  }
  return value;
}

/**
 * Hide the password of a proxy string in either supported format.
 *
 * `http://user:pass@host:port` becomes `http://user:***@host:port` and
 * `http://host:port:user:pass` becomes `http://host:port:user:***`.
 */
export function maskProxy(proxy: string): string {
  if (proxy.includes("@")) return redactText(proxy);
  const separator = proxy.lastIndexOf(":");
  if (separator === -1) return "***";
  const head = proxy.slice(0, separator);
  return head.split(":").length - 1 >= 3 ? `${head}:***` : "***";
}

/**
 * Replace long strings with their length and a hash prefix, recursively.
 *
 * Used when the full value was written to a file: the model gets enough to
 * tell results apart without copying a thousand-character token around.
 * Lengths count code points, as Python does.
 */
export function summarizeLongStrings(value: unknown, limit = 64): unknown {
  if (typeof value === "string") {
    const length = Array.from(value).length;
    if (length <= limit) return value;
    const digest = createHash("sha256").update(value, "utf8").digest("hex").slice(0, 12);
    return `<${length} chars, sha256 ${digest}>`;
  }
  if (Array.isArray(value)) return value.map((item) => summarizeLongStrings(item, limit));
  if (isPlainObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, summarizeLongStrings(item, limit)]),
    );
  }
  return value;
}

/** Whether a value is a JSON-like object rather than an array, null or a class instance. */
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as unknown;
  return prototype === Object.prototype || prototype === null;
}
