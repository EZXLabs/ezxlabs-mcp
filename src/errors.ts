/**
 * The single error shape every tool returns, and the error code reference.
 *
 * A failed tool call carries a JSON object the agent can act on:
 *
 * ```json
 * {"error": {"code": "...", "message": "...", "retryable": false}}
 * ```
 *
 * `code` is one of a few stable categories; `provider_code` keeps the exact
 * API error code when there is one. The object travels as the text of an MCP
 * error result, which every client shows to the model.
 *
 * @module
 */

import {
  ApiError,
  type EzCaptchaError,
  PollingExhaustedError,
  SolutionDecodeError,
  TransportError,
  UnexpectedResponseError,
  WaitInterruptedError,
} from "ezcapsolver-js";
import { getCloseMatches } from "./difflib.ts";
import { readDataJson } from "./paths.ts";
import { redactText } from "./redact.ts";

/** Sections of the reference that hold provider codes, in lookup order. */
const CODE_SECTIONS = ["captcha", "ezproxy", "ezproxy_connection", "mcp"] as const;

/** Stable categories of a failure. */
export type ErrorCode =
  | "INVALID_PARAMS"
  | "UNKNOWN_TASK_TYPE"
  | "NOT_CONFIGURED"
  | "AUTH_FAILED"
  | "INSUFFICIENT_BALANCE"
  | "NOT_ALLOWED"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "LIMIT_REACHED"
  | "TASK_FAILED"
  | "TIMEOUT"
  | "PROXY_ERROR"
  | "NOT_FOUND"
  | "UPSTREAM_UNAVAILABLE"
  | "INTERNAL";

/** How long the service keeps a task result, in minutes. */
export const RESULT_RETENTION_MINUTES = 5;

/** One documented error code. */
export interface ErrorEntry {
  category: ErrorCode;
  http_status?: number;
  meaning: string;
  retryable: boolean;
  ban_risk: boolean;
  next_steps: string;
  [field: string]: unknown;
}

/** The bundled error reference, `data/errors.json`. */
export interface ErrorReference {
  captcha: Record<string, ErrorEntry>;
  ezproxy: Record<string, ErrorEntry>;
  ezproxy_connection: Record<string, ErrorEntry>;
  mcp: Record<string, ErrorEntry>;
  task_failed: ErrorEntry;
  [section: string]: unknown;
}

/** The error object of a failed tool call. */
export interface ToolErrorPayload {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  [detail: string]: unknown;
}

/**
 * The exception a tool throws to report a failure.
 *
 * Its message is the text of the MCP error result: the JSON error object
 * when built with {@link toolError}.
 */
export class ToolError extends Error {
  override name = "ToolError";

  /** The error object, when the message is the JSON shape tools return. */
  get error(): ToolErrorPayload | undefined {
    try {
      return (JSON.parse(this.message) as { error?: ToolErrorPayload }).error;
    } catch {
      return undefined;
    }
  }
}

/** Extra fields of a tool error, such as `provider_code` or `task_id`. */
export type ToolErrorDetails = { retryable?: boolean } & Record<string, unknown>;

/**
 * Build the exception a tool throws to report a failure.
 *
 * @param code - Stable category of the failure.
 * @param message - What happened and what to do next.
 * @param details - `retryable` (default false) and extra fields; `null` and
 *   `undefined` values are left out.
 */
export function toolError(
  code: ErrorCode,
  message: string,
  details: ToolErrorDetails = {},
): ToolError {
  const { retryable = false, ...extra } = details;
  const error: ToolErrorPayload = { code, message, retryable };
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined && value !== null) error[key] = value;
  }
  return new ToolError(JSON.stringify({ error }));
}

let reference: ErrorReference | undefined;

/** Load the bundled error code reference once per process. */
export function errorReference(): ErrorReference {
  reference ??= readDataJson<ErrorReference>("errors.json");
  return reference;
}

/**
 * Return every documented meaning of an error code.
 *
 * A few codes, such as `ERROR_REQUEST_PARAMETERS`, exist in both the EzCaptcha
 * and the EzProxy API; each meaning names the API it belongs to.
 */
export function explainCode(code: string): Array<{ api: string } & ErrorEntry> {
  const key = code.trim().toUpperCase();
  const data = errorReference();
  return CODE_SECTIONS.flatMap((section) => {
    const entry = data[section][key];
    return entry === undefined ? [] : [{ api: section, ...entry }];
  });
}

/** Return documented codes close to a misspelled one. */
export function suggestCodes(code: string): string[] {
  return getCloseMatches(code.trim().toUpperCase(), Object.keys(allCodes()), 3, 0.6);
}

/** Options shared by the SDK error translations. */
export interface SdkErrorOptions {
  /** Task the failure belongs to, when one was already created. */
  taskId?: string | undefined;
  /** Values that must not appear in the message, such as the proxy. */
  secrets?: ReadonlyArray<string | null | undefined>;
}

/**
 * Translate an SDK exception into the tool error shape.
 *
 * @param exc - Exception raised by the SDK.
 * @returns The tool error to throw.
 */
export function fromSdkError(exc: EzCaptchaError, options: SdkErrorOptions = {}): ToolError {
  const { taskId, secrets = [] } = options;
  if (exc instanceof ApiError) {
    // Python's `task_id or exc.task_id`: an empty id falls back too.
    return fromApiError(exc, taskId || exc.taskId, secrets);
  }
  if (exc instanceof PollingExhaustedError || exc instanceof WaitInterruptedError) {
    return waitingFailed(exc.taskId, exc.message, secrets);
  }
  if (exc instanceof TransportError) {
    if (taskId !== undefined) return waitingFailed(taskId, exc.message, secrets);
    return toolError(
      "UPSTREAM_UNAVAILABLE",
      `Could not reach the EzCaptcha API: ${redactText(exc.message, secrets)}. ` +
        "If this happened while creating a task, the task may still have been created; " +
        "failed tasks are not charged, but a duplicate that succeeds is.",
      { retryable: true },
    );
  }
  if (exc instanceof SolutionDecodeError || exc instanceof UnexpectedResponseError) {
    return toolError(
      "UPSTREAM_UNAVAILABLE",
      `The API returned an unexpected response: ${redactText(exc.message, secrets)}`,
      { retryable: taskId !== undefined, task_id: taskId },
    );
  }
  return toolError("INTERNAL", redactText(exc.message, secrets), { task_id: taskId });
}

/** Report that a created task could not be waited for, without losing it. */
export function waitingFailed(
  taskId: string,
  reason: string,
  secrets: ReadonlyArray<string | null | undefined> = [],
): ToolError {
  return toolError(
    "TIMEOUT",
    `Task ${taskId} was created but waiting for it failed (${redactText(reason, secrets)}). ` +
      "Do not create a new task: call get_task_result with this task_id within " +
      `${RESULT_RETENTION_MINUTES} minutes of its creation to collect the result.`,
    { retryable: true, task_id: taskId },
  );
}

/** Fields of an EzProxy management API error. */
export interface EzproxyErrorDetails {
  /** `X-Request-Id` response header. */
  requestId?: string | undefined;
  /** `errors` field with per-field validation messages. */
  fieldErrors?: Record<string, string> | undefined;
}

/**
 * Translate an EzProxy management API error into the tool error shape.
 *
 * @param status - HTTP status of the response.
 * @param code - `error` field of the response body.
 * @param message - `message` field, or a description of the failure.
 */
export function fromEzproxyError(
  status: number,
  code: string | undefined,
  message: string,
  details: EzproxyErrorDetails = {},
): ToolError {
  const entry = errorReference().ezproxy[code ?? ""];
  if (entry === undefined) {
    return toolError("UPSTREAM_UNAVAILABLE", `EzProxy API error (HTTP ${status}): ${message}`, {
      retryable: status >= 500 || status === 429,
      provider_code: code,
      request_id: details.requestId,
    });
  }
  const fieldErrors = details.fieldErrors;
  return toolError(entry.category, `${message} ${entry.next_steps}`.trim(), {
    retryable: Boolean(entry.retryable),
    provider_code: code,
    request_id: details.requestId,
    field_errors: fieldErrors && Object.keys(fieldErrors).length > 0 ? fieldErrors : undefined,
  });
}

/** Translate a business error returned by the API. */
function fromApiError(
  exc: ApiError,
  taskId: string | undefined,
  secrets: ReadonlyArray<string | null | undefined>,
): ToolError {
  // The SDK reports a missing code as an empty string; the reference has none.
  const code = exc.errorCode || undefined;
  const data = errorReference();
  let entry: ErrorEntry | undefined = data.captcha[code ?? ""];
  if (entry === undefined && exc.httpStatus === 200) {
    // A worker verdict arrives with HTTP 200 and a code outside the documented table.
    entry = data.task_failed;
  }
  const description = redactText(exc.errorDescription || exc.message, secrets);
  if (entry === undefined) {
    return toolError("UPSTREAM_UNAVAILABLE", description, {
      retryable: false,
      provider_code: code,
      task_id: taskId,
      request_id: exc.requestId,
    });
  }
  const fieldErrors = exc.errors;
  return toolError(entry.category, `${description} ${entry.next_steps}`, {
    retryable: Boolean(entry.retryable),
    provider_code: code,
    task_id: taskId,
    request_id: exc.requestId,
    field_errors:
      fieldErrors && Object.keys(fieldErrors).length > 0 ? { ...fieldErrors } : undefined,
  });
}

/** Return every documented code; the first section wins for shared names. */
function allCodes(): Record<string, ErrorEntry> {
  const data = errorReference();
  const codes: Record<string, ErrorEntry> = {};
  for (const section of [...CODE_SECTIONS].reverse()) Object.assign(codes, data[section]);
  return codes;
}
