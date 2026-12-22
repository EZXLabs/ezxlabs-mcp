import {
  ApiError,
  PollingExhaustedError,
  TransportError,
  WaitInterruptedError,
} from "ezcapsolver-js";
import { expect, it } from "vitest";
import {
  errorReference,
  explainCode,
  fromEzproxyError,
  fromSdkError,
  suggestCodes,
  type ToolError,
} from "../src/errors.ts";

/** Parse the error object out of a tool error's message, as a client would. */
function payload(error: ToolError): Record<string, unknown> {
  return (JSON.parse(error.message) as { error: Record<string, unknown> }).error;
}

it("uses the category and advice of a documented code", () => {
  const exc = new ApiError({
    errorCode: "ERROR_ZERO_BALANCE",
    errorDescription: "Balance is insufficient",
    requestId: "req-1",
    httpStatus: 500,
  });

  const error = payload(fromSdkError(exc));

  expect(error["code"]).toBe("INSUFFICIENT_BALANCE");
  expect(error["provider_code"]).toBe("ERROR_ZERO_BALANCE");
  expect(error["request_id"]).toBe("req-1");
  expect(error["retryable"]).toBe(false);
  expect(String(error["message"])).toContain("top up");
});

it("passes field errors through", () => {
  const exc = new ApiError({
    errorCode: "ERROR_REQUEST_PARAMETERS",
    errorDescription: "",
    errors: { "task.websiteKey": "Must not be blank" },
    httpStatus: 400,
  });

  const error = payload(fromSdkError(exc));

  expect(error["code"]).toBe("INVALID_PARAMS");
  expect(error["field_errors"]).toEqual({ "task.websiteKey": "Must not be blank" });
});

it("treats a worker verdict as a task failure", () => {
  const exc = new ApiError({
    errorCode: "ERROR_CAPTCHA_UNSOLVABLE",
    errorDescription: "",
    httpStatus: 200,
    taskId: "t-1",
  });

  const error = payload(fromSdkError(exc));

  expect(error["code"]).toBe("TASK_FAILED");
  expect(error["task_id"]).toBe("t-1");
  expect(String(error["message"])).toContain("not charged");
});

it("treats an unknown code on an error status as an upstream problem", () => {
  const exc = new ApiError({
    errorCode: "ERROR_SOMETHING_NEW",
    errorDescription: "",
    httpStatus: 502,
  });

  const error = payload(fromSdkError(exc));

  expect(error["code"]).toBe("UPSTREAM_UNAVAILABLE");
  expect(error["provider_code"]).toBe("ERROR_SOMETHING_NEW");
});

it("leaves out a missing provider code", () => {
  const error = payload(
    fromSdkError(new ApiError({ errorCode: "", errorDescription: "", httpStatus: 502 })),
  );

  expect(error).not.toHaveProperty("provider_code");
});

it("keeps the task id of a failed wait", () => {
  const exhausted = new PollingExhaustedError("t-2", 50, 3000);
  const interrupted = new WaitInterruptedError(
    "t-3",
    undefined,
    new TransportError("GET https://api.ez-captcha.com/getTaskResult", {
      cause: new Error("connection reset"),
    }),
  );

  for (const [exc, taskId] of [
    [exhausted, "t-2"],
    [interrupted, "t-3"],
  ] as const) {
    const error = payload(fromSdkError(exc));
    expect(error["code"]).toBe("TIMEOUT");
    expect(error["task_id"]).toBe(taskId);
    expect(String(error["message"])).toContain("get_task_result");
  }
});

it("warns about duplicates when the transport fails while creating", () => {
  const exc = new TransportError("POST https://api.ez-captcha.com/createTask", {
    cause: new Error("timed out"),
  });

  const error = payload(fromSdkError(exc));

  expect(error["code"]).toBe("UPSTREAM_UNAVAILABLE");
  expect(error["retryable"]).toBe(true);
  expect(String(error["message"])).toContain("duplicate");
});

it("masks secrets in messages", () => {
  const exc = new ApiError({
    errorCode: "ERROR_REQUEST_PROXY_MISSING",
    errorDescription: "proxy http://u:pw@1.2.3.4:80 rejected for KEY-9",
    httpStatus: 500,
  });

  const message = String(payload(fromSdkError(exc, { secrets: ["KEY-9"] }))["message"]);

  expect(message).not.toContain("pw@");
  expect(message).not.toContain("KEY-9");
});

it("covers every category used in the reference", () => {
  const reference = errorReference();
  const allowed = new Set([
    "INVALID_PARAMS",
    "UNKNOWN_TASK_TYPE",
    "NOT_CONFIGURED",
    "AUTH_FAILED",
    "INSUFFICIENT_BALANCE",
    "NOT_ALLOWED",
    "RATE_LIMITED",
    "LIMIT_REACHED",
    "TASK_FAILED",
    "TIMEOUT",
    "PROXY_ERROR",
    "NOT_FOUND",
    "UPSTREAM_UNAVAILABLE",
    "INTERNAL",
    "CONFLICT",
  ]);
  for (const section of ["captcha", "ezproxy", "ezproxy_connection", "mcp"] as const) {
    for (const [code, entry] of Object.entries(reference[section])) {
      expect(allowed.has(entry.category), code).toBe(true);
      expect(entry.next_steps, code).toBeTruthy();
    }
  }
  expect(Object.keys(reference.captcha)).toHaveLength(21);
});

it("marks exactly the authentication codes as a ban risk", () => {
  const risky = Object.entries(errorReference().captcha)
    .filter(([, entry]) => entry.ban_risk)
    .map(([code]) => code);

  expect(new Set(risky)).toEqual(
    new Set(["ERROR_KEY_DOES_NOT_EXIST", "ERROR_KEY_NOT_AVAILABLE", "ERROR_ZERO_BALANCE"]),
  );
});

it("explains codes and suggests close ones", () => {
  const meanings = explainCode(" error_zero_balance ");

  expect(meanings.map((meaning) => meaning.api)).toEqual(["captcha"]);
  expect(explainCode("ERROR_NOPE")).toEqual([]);
  expect(suggestCodes("ERROR_ZERO_BALANSE")).toContain("ERROR_ZERO_BALANCE"); // spellchecker:disable-line
});

it("gives both meanings of a code shared by both APIs", () => {
  const apis = explainCode("ERROR_REQUEST_PARAMETERS").map((meaning) => meaning.api);

  expect(apis).toEqual(["captcha", "ezproxy"]);
});

it("uses the EzProxy table for EzProxy errors", () => {
  const error = payload(
    fromEzproxyError(404, "ERROR_NOT_FOUND", "Not found", { requestId: "r-1" }),
  );

  expect(error["code"]).toBe("INTERNAL");
  expect(String(error["message"])).toContain("EZXLABS_MCP_EZPROXY_BASE_URL");
  expect(error["request_id"]).toBe("r-1");
});

it("retries an unknown EzProxy error only on server errors", () => {
  const serverSide = payload(fromEzproxyError(503, undefined, "Service Unavailable"));
  const clientSide = payload(fromEzproxyError(418, "ERROR_TEAPOT", "teapot"));

  expect(serverSide["retryable"]).toBe(true);
  expect(clientSide["retryable"]).toBe(false);
});
