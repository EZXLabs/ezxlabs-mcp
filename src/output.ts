/**
 * Writing results and secrets to files instead of the chat.
 *
 * The model names the file, and a web page it read may have told it which. So
 * files are only written inside one folder: `EZXLABS_MCP_OUTPUT_DIR`, or else
 * the working directory. Every function here takes that setting first.
 *
 * @module
 */

import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { toolError } from "./errors.ts";

/**
 * Fail early when writing `path` later is bound to fail.
 *
 * Lets a paid tool refuse a bad result_file before it submits anything.
 *
 * @throws ToolError when the path is outside the output folder or a directory, or the file
 *   exists and `overwrite` is false.
 */
export function checkWritable(
  outputDir: string | undefined,
  path: string,
  overwrite = false,
): void {
  const { target, real } = locate(outputDir, path);
  if (isDirectory(real)) {
    throw toolError("INVALID_PARAMS", `${target} is a directory; pass a file path.`);
  }
  if (existsSync(real) && !overwrite) {
    throw toolError(
      "INVALID_PARAMS",
      `${target} already exists. Pass overwrite=true to replace it.`,
    );
  }
}

/**
 * Write `content` to `path` readable only by the current user.
 *
 * @param outputDir - The configured output folder, if any.
 * @param path - Target path; a relative one starts in the output folder.
 * @param content - Text to write.
 * @param overwrite - Whether an existing file may be replaced.
 * @returns The absolute path written.
 * @throws ToolError when the path is outside the output folder, the file exists and
 *   `overwrite` is false, or it cannot be written.
 */
export function writePrivateFile(
  outputDir: string | undefined,
  path: string,
  content: string,
  overwrite = false,
): string {
  const { target, real } = locate(outputDir, path);
  try {
    mkdirSync(dirname(real), { recursive: true });
    // O_NOFOLLOW, which Windows does not have, refuses a link put there since the check.
    const { O_CREAT, O_EXCL, O_NOFOLLOW, O_TRUNC, O_WRONLY } = constants;
    const flags = O_WRONLY | O_CREAT | O_NOFOLLOW | (overwrite ? O_TRUNC : O_EXCL);
    const descriptor = openSync(real, flags, 0o600);
    try {
      // The creation mode only applies to new files; tighten a replaced one before it is filled.
      fchmodSync(descriptor, 0o600);
      writeSync(descriptor, content, null, "utf8");
    } finally {
      closeSync(descriptor);
    }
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
export function writePrivateJson(
  outputDir: string | undefined,
  path: string,
  data: unknown,
  overwrite = false,
): string {
  return writePrivateFile(outputDir, path, `${JSON.stringify(data, null, 2)}\n`, overwrite);
}

/** Replace a leading `~` with the home directory. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/**
 * Find the file `path` names and check that it is inside the output folder.
 *
 * Links are followed before the check, since one in the folder can lead out of it.
 *
 * @returns The path to show, and the path of the same file with every link resolved.
 * @throws ToolError when the file is outside the folder, or there is no folder to write to.
 */
function locate(outputDir: string | undefined, path: string): { target: string; real: string } {
  const folder = outputDir ?? projectFolder();
  const target = resolve(folder, expandHome(path));
  const real = realPath(target);
  if (!isInside(realPath(folder), real)) {
    throw toolError(
      "INVALID_PARAMS",
      `${target} is outside ${folder}, the only folder files are written to. Pass a relative ` +
        "path, or ask the user to set EZXLABS_MCP_OUTPUT_DIR to another folder.",
    );
  }
  return { target, real };
}

/**
 * The working directory, which most MCP clients set to the project folder.
 *
 * Some start the server in the home directory or in `/` instead. Everything
 * the user has is inside those, shell profiles and SSH keys included, so they
 * do not count as a folder to write to.
 *
 * @throws ToolError when the server runs in such a place.
 */
function projectFolder(): string {
  const folder = process.cwd();
  if (dirname(folder) === folder || isInside(realPath(folder), realPath(homedir()))) {
    throw toolError(
      "NOT_CONFIGURED",
      `The server runs in ${folder}, which is not a project folder, so it has nowhere to write ` +
        "files. Ask the user to set EZXLABS_MCP_OUTPUT_DIR to a folder for them.",
    );
  }
  return folder;
}

/**
 * Resolve every link in `path`, whose last parts may not exist yet.
 *
 * @throws ToolError when a link in it leads nowhere: writing through one would create the
 *   file it names, wherever that is.
 */
function realPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    if (isLink(path)) {
      throw toolError("INVALID_PARAMS", `${path} is a link that leads nowhere.`);
    }
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
}

/** Whether `path` is `folder` or somewhere below it; both are absolute. */
function isInside(folder: string, path: string): boolean {
  const rest = relative(folder, path);
  return rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest);
}

/** Whether `path` itself is a symbolic link, wherever it leads. */
function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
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
