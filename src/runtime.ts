/**
 * Settings, guardrails and lazily created API clients shared by all tools.
 *
 * @module
 */

import { EzCapSolverClient, type Logger as SdkLogger } from "ezcapsolver-js";
import { DocsReader } from "./docs.ts";
import { EzProxyClient } from "./ezproxy.ts";
import { Guard } from "./guard.ts";
import { getLogger } from "./logging.ts";
import type { Settings } from "./settings.ts";
import { SDK_VERSION, VERSION } from "./version.ts";

const logger = getLogger("ezxlabs_mcp.runtime");

/**
 * Developer `appId` that marks traffic coming from this MCP server. A user's
 * own appId in `EZCAPSOLVER_APP_ID` replaces it, since a task carries only one.
 * TODO: fill in once EZXLabs issues the dedicated appId; `undefined` sends nothing.
 */
export const MCP_APP_ID: number | undefined = undefined;

/** User-Agent for every API request, so the service can count MCP traffic. */
export const USER_AGENT = `ezxlabs-mcp/${VERSION} ezcapsolver-js/${SDK_VERSION}`;

/** How tasks are polled: seconds between result queries, and how many queries at most. */
export interface Polling {
  interval: number;
  maxAttempts: number;
}

/** A tool needs a key that is not configured. */
export class MissingKeyError extends Error {
  override name = "MissingKeyError";
  /** Name of the environment variable that must be set. */
  readonly variable: string;

  /** Record which environment variable is missing. */
  constructor(variable: string) {
    super(`${variable} is not set`);
    this.variable = variable;
  }
}

/** Forward the SDK's own log records to this server's log, under `ezcapsolver`. */
function sdkLogger(): SdkLogger {
  const sdk = getLogger("ezcapsolver");
  // The SDK redacts credentials from the fields before handing them over.
  const line = (fields: Record<string, unknown>, message: string): string =>
    Object.keys(fields).length > 0 ? `${message} ${JSON.stringify(fields)}` : message;
  return {
    debug: (fields, message) => sdk.debug(line(fields, message)),
    info: (fields, message) => sdk.info(line(fields, message)),
    warn: (fields, message) => sdk.warning(line(fields, message)),
    error: (fields, message) => sdk.error(line(fields, message)),
  };
}

/** Settings, guardrails and lazily created API clients shared by all tools. */
export class Runtime {
  /** Validated server settings. */
  readonly settings: Settings;
  /** Interval and attempts used while waiting for a polled task. */
  polling: Polling = { interval: 3, maxAttempts: 50 };
  /** Spending guardrails built from the settings. */
  readonly guard: Guard;
  readonly #serverAppId: number | undefined;
  #captcha: EzCapSolverClient | undefined;
  #docs: DocsReader | undefined;
  #ezproxy: EzProxyClient | undefined;

  /**
   * Build the guardrails from the settings.
   *
   * @param options - `serverAppId` replaces {@link MCP_APP_ID}; tests use it.
   */
  constructor(settings: Settings, options: { serverAppId?: number } = {}) {
    this.settings = settings;
    this.#serverAppId = options.serverAppId ?? MCP_APP_ID;
    this.guard = new Guard({
      maxTasks: settings.maxTasks,
      maxTasksPerMinute: settings.maxTasksPerMinute,
      maxConcurrency: settings.maxConcurrency,
    });
  }

  /**
   * Return the EzCaptcha client, creating it on first use.
   *
   * @throws MissingKeyError when `EZCAPSOLVER_API_KEY` is not configured.
   */
  captchaClient(): EzCapSolverClient {
    if (this.settings.apiKey === undefined) throw new MissingKeyError("EZCAPSOLVER_API_KEY");
    if (this.#captcha === undefined) {
      const appId = this.settings.appId ?? this.#serverAppId;
      this.#captcha = new EzCapSolverClient({
        clientKey: this.settings.apiKey,
        asyncBaseUrl: this.settings.asyncBaseUrl,
        syncBaseUrl: this.settings.syncBaseUrl,
        appId,
        userAgent: USER_AGENT,
        logger: sdkLogger(),
      });
      logger.debug(`created EzCaptcha client with appId ${appId ?? "None"}`);
    }
    return this.#captcha;
  }

  /**
   * Return the EzProxy client, creating it on first use.
   *
   * @throws MissingKeyError when `EZPROXY_API_KEY` is not configured.
   */
  ezproxyClient(): EzProxyClient {
    if (this.settings.ezproxyApiKey === undefined) throw new MissingKeyError("EZPROXY_API_KEY");
    this.#ezproxy ??= new EzProxyClient(this.settings.ezproxyApiKey, {
      baseUrl: this.settings.ezproxyBaseUrl,
      userAgent: USER_AGENT,
    });
    return this.#ezproxy;
  }

  /** Return the documentation reader, creating it on first use. */
  docs(): DocsReader {
    this.#docs ??= new DocsReader(USER_AGENT);
    return this.#docs;
  }

  /** Drop every client that was created; later calls create fresh ones. */
  async close(): Promise<void> {
    this.#captcha = undefined;
    await this.#docs?.close();
    this.#docs = undefined;
    this.#ezproxy = undefined;
  }
}
