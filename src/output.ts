/**
 * Writing results and secrets to files the user chose instead of the chat.
 *
 * @module
 */

import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { toolError } from "./errors.ts";

/**
 * Fail early when writing `path` later is bound to fail.
 *
 * Lets a paid tool refuse a bad result_file before it submits anything.
 *
 * @throws ToolError when the path is a directory, or the file exists and `overwrite` is false.
 */
export function checkWritable(path: string, overwrite = false): void {
  const target = resolvePath(path);
  if (isDirectory(target)) {
    throw toolError("INVALID_PARAMS", `${target} is a directory; pass a file path.`);
  }
  if (existsSync(target) && !overwrite) {
    throw toolError(
      "INVALID_PARAMS",
      `${target} already exists. Pass overwrite=true to replace it.`,
    );
  }
}

/**
 * Write `content` to `path` readable only by the current user.
 *
 * @param path - Target path; relative paths resolve against the server's
 *   working directory, which MCP clients set to the project folder.
 * @param content - Text to write.
 * @param overwrite - Whether an existing file may be replaced.
 * @returns The absolute path written.
 * @throws ToolError when the file exists and `overwrite` is false, or it cannot be written.
 */
export function writePrivateFile(path: string, content: string, overwrite = false): string {
  const target = resolvePath(path);
  try {
    mkdirSync(dirname(target), { recursive: true });
    // "wx" fails when the file exists, like O_EXCL.
    const descriptor = openSync(target, overwrite ? "w" : "wx", 0o600);
    try {
      writeSync(descriptor, content, null, "utf8");
    } finally {
      closeSync(descriptor);
    }
    // The creation mode only applies to new files; tighten an overwritten one too.
    chmodSync(target, 0o600);
  } catch (error) {
    if (isErrno(error, "EEXIST")) {
      throw toolError(
        "INVALID_PARAMS",
        `${target} already exists. Pass overwrite=true to replace it.`,
      );
    }
    throw toolError("INVALID_PARAMS", `Cannot write ${target}: ${describeSystemError(error)}.`);
  }
  return target;
}

/** Write `data` as indented JSON with {@link writePrivateFile}. */
export function writePrivateJson(path: string, data: unknown, overwrite = false): string {
  return writePrivateFile(path, `${JSON.stringify(data, null, 2)}\n`, overwrite);
}

/** Expand `~` and resolve a relative path against the server's working directory. */
export function resolvePath(path: string): string {
  let target = path;
  if (target === "~") target = homedir();
  else if (target.startsWith("~/")) target = join(homedir(), target.slice(2));
  return isAbsolute(target) ? target : join(process.cwd(), target);
}

/** Whether `path` is an existing directory. */
function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** Whether `error` is a Node system error with this code. */
function isErrno(error: unknown, code: string): boolean {
  return error instanceof Error && (error as NodeJS.ErrnoException).code === code;
}

/** Turn a Node system error into a short reason such as `Permission denied`. */
function describeSystemError(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const { code, syscall } = error as NodeJS.ErrnoException;
  // Node prefixes the reason with the code and appends the syscall and path:
  // "EACCES: permission denied, open '/x'". Keep only the reason.
  const match = /^[A-Z]+: ([^,]+)/.exec(error.message);
  const reason = match?.[1] ?? (code ? `${code}${syscall ? ` (${syscall})` : ""}` : error.message);
  return reason.charAt(0).toUpperCase() + reason.slice(1);
}
