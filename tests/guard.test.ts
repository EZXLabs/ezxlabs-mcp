import { expect, it } from "vitest";
import { ToolError } from "../src/errors.ts";
import { Guard } from "../src/guard.ts";

/** A clock the test moves by hand. */
class FakeClock {
  now = 1000;
  readonly read = (): number => this.now;
}

/** Build a guard with no limits except the ones overridden. */
function guard(
  overrides: Partial<{ maxTasks: number; maxTasksPerMinute: number; maxConcurrency: number }> = {},
): [Guard, FakeClock] {
  const clock = new FakeClock();
  const limits = { maxTasks: 0, maxTasksPerMinute: 0, maxConcurrency: 4, ...overrides };
  return [new Guard({ ...limits, clock: clock.read }), clock];
}

/** Return the error object of a rejected call. */
async function errorOf(promise: Promise<unknown>): Promise<Record<string, unknown>> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(ToolError);
  return (JSON.parse((error as ToolError).message) as { error: Record<string, unknown> }).error;
}

const noop = async (): Promise<void> => {};

it("enforces the total limit", async () => {
  const [limited] = guard({ maxTasks: 2 });
  for (let index = 0; index < 2; index += 1) await limited.submission(noop);

  const error = await errorOf(limited.submission(noop));

  expect(error["code"]).toBe("LIMIT_REACHED");
  expect(limited.submitted).toBe(2);
});

it("slides the per-minute limit", async () => {
  const [limited, clock] = guard({ maxTasksPerMinute: 2 });
  for (let index = 0; index < 2; index += 1) await limited.submission(noop);

  const error = await errorOf(limited.submission(noop));
  expect(error["retryable"]).toBe(true);

  clock.now += 61;
  await limited.submission(noop);
});

it("counts tasks in flight against the concurrency limit", async () => {
  const [limited] = guard({ maxConcurrency: 1 });

  await limited.submission(async () => {
    const error = await errorOf(limited.submission(noop));
    expect(String(error["message"])).toContain("in flight");
  });

  await limited.submission(noop);
});

it("lets zero disable the limits", async () => {
  const [unlimited] = guard();
  for (let index = 0; index < 500; index += 1) await unlimited.submission(noop);
});

it("blocks until the breaker is reset", async () => {
  const [breaker] = guard();
  breaker.trip("ERROR_ZERO_BALANCE");

  const error = await errorOf(Promise.resolve().then(() => breaker.checkBreaker()));
  expect(error["code"]).toBe("INSUFFICIENT_BALANCE");
  expect(error["provider_code"]).toBe("ERROR_ZERO_BALANCE");
  await errorOf(breaker.submission(noop));

  breaker.reset();
  breaker.checkBreaker();
});

it("reports key errors as AUTH_FAILED", async () => {
  const [breaker] = guard();
  breaker.trip("ERROR_KEY_DOES_NOT_EXIST");

  const error = await errorOf(Promise.resolve().then(() => breaker.checkBreaker()));

  expect(error["code"]).toBe("AUTH_FAILED");
});

it("does not count a rejected submission", async () => {
  const [limited] = guard({ maxTasks: 1 });
  limited.trip("ERROR_KEY_NOT_AVAILABLE");
  await errorOf(limited.submission(noop));

  limited.reset();
  await limited.submission(noop);
  expect(limited.submitted).toBe(1);
});
