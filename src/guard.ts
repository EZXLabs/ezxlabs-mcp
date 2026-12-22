/**
 * Spending guardrails: limits on task submissions and a circuit breaker.
 *
 * The limits count submissions, successful or not: their job is to stop an
 * agent stuck in a retry loop, and a loop of rejected submissions is still a
 * loop.
 *
 * @module
 */

import { type ErrorCode, toolError } from "./errors.ts";
import { getLogger } from "./logging.ts";

const logger = getLogger("ezxlabs_mcp.guard");

const WINDOW_SECONDS = 60;

/** Limits of a {@link Guard}. */
export interface GuardLimits {
  /** Maximum submissions per process; `0` means unlimited. */
  maxTasks: number;
  /** Maximum submissions per minute; `0` means unlimited. */
  maxTasksPerMinute: number;
  /** Maximum tasks in flight at once. */
  maxConcurrency: number;
  /** Monotonic clock in seconds, replaceable in tests. */
  clock?: () => number;
}

/** Return a monotonic time in seconds. */
function monotonicSeconds(): number {
  return performance.now() / 1000;
}

/** Per-process limits and the authentication circuit breaker. */
export class Guard {
  readonly #maxTasks: number;
  readonly #maxPerMinute: number;
  readonly #maxConcurrency: number;
  readonly #clock: () => number;
  #submitted = 0;
  #recent: number[] = [];
  #inFlight = 0;
  #trippedBy: string | undefined;

  /** Start with no submissions recorded and the breaker closed. */
  constructor(limits: GuardLimits) {
    this.#maxTasks = limits.maxTasks;
    this.#maxPerMinute = limits.maxTasksPerMinute;
    this.#maxConcurrency = limits.maxConcurrency;
    this.#clock = limits.clock ?? monotonicSeconds;
  }

  /** How many tasks were submitted in this process. */
  get submitted(): number {
    return this.#submitted;
  }

  /**
   * Admit one task submission while `run` executes.
   *
   * @throws ToolError when the breaker is open or a limit is reached; nothing is recorded then.
   */
  async submission<T>(run: () => Promise<T>): Promise<T> {
    this.checkBreaker();
    this.#checkLimits();
    this.#submitted += 1;
    this.#recent.push(this.#clock());
    this.#inFlight += 1;
    try {
      return await run();
    } finally {
      this.#inFlight -= 1;
    }
  }

  /**
   * Refuse paid calls while an authentication error is unresolved.
   *
   * @throws ToolError when the breaker is open.
   */
  checkBreaker(): void {
    if (this.#trippedBy === undefined) return;
    const category: ErrorCode =
      this.#trippedBy === "ERROR_ZERO_BALANCE" ? "INSUFFICIENT_BALANCE" : "AUTH_FAILED";
    throw toolError(
      category,
      `Paid tools are paused after ${this.#trippedBy}: repeating it would get the key ` +
        "temporarily blocked. Fix the key or top up the balance, then call get_balance, " +
        "which resumes the paid tools when it succeeds.",
      { provider_code: this.#trippedBy },
    );
  }

  /** Open the breaker after an authentication or balance error. */
  trip(errorCode: string): void {
    logger.warning(`pausing paid tools after ${errorCode}`);
    this.#trippedBy = errorCode;
  }

  /** Close the breaker after a successful balance check. */
  reset(): void {
    if (this.#trippedBy !== undefined) logger.info("resuming paid tools");
    this.#trippedBy = undefined;
  }

  /** Throw when a submission would exceed one of the limits. */
  #checkLimits(): void {
    if (this.#maxTasks && this.#submitted >= this.#maxTasks) {
      throw toolError(
        "LIMIT_REACHED",
        `This session reached its limit of ${this.#maxTasks} task submissions ` +
          "(EZXLABS_MCP_MAX_TASKS). Ask the user before raising it.",
      );
    }
    const now = this.#clock();
    while (this.#recent.length > 0 && now - (this.#recent[0] as number) >= WINDOW_SECONDS) {
      this.#recent.shift();
    }
    if (this.#maxPerMinute && this.#recent.length >= this.#maxPerMinute) {
      const oldest = this.#recent[0] as number;
      const wait = Math.max(1, Math.trunc(WINDOW_SECONDS - (now - oldest)) + 1);
      throw toolError(
        "LIMIT_REACHED",
        `More than ${this.#maxPerMinute} task submissions in one minute ` +
          `(EZXLABS_MCP_MAX_TASKS_PER_MINUTE). Wait ${wait} seconds; if you are ` +
          "retrying the same failure, fix its cause first.",
        { retryable: true },
      );
    }
    if (this.#inFlight >= this.#maxConcurrency) {
      throw toolError(
        "LIMIT_REACHED",
        `${this.#inFlight} tasks are already in flight ` +
          "(EZXLABS_MCP_MAX_CONCURRENCY). Wait for one to finish.",
        { retryable: true },
      );
    }
  }
}
