/**
 * EzProxy tools: subscriptions, usage and connection strings, read-only on EzProxy's side.
 *
 * The API returns proxy passwords and full connection strings in plain text.
 * Nothing the model sees contains them: passwords are dropped, connection
 * strings are masked, and full strings are only ever written to a file the
 * user chose.
 *
 * @module
 */

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import { toolError } from "../errors.ts";
import { type ApiObject, type EzProxyClient, passwordOf, stringOptions } from "../ezproxy.ts";
import { toInteger } from "../ezproxy-task.ts";
import { writePrivateFile } from "../output.ts";
import { pyRepr, pythonFixed } from "../python.ts";
import { redactSecrets, redactText } from "../redact.ts";
import { MissingKeyError, type Runtime } from "../runtime.ts";
import { defineTool, READ_ONLY_WEB, type ToolResult, WRITES_FILE } from "./define.ts";

/** EzProxy connection string layouts. */
const LAYOUTS = ["user-pass-at-host-port", "host-port-user-pass", "user-pass-host-port"] as const;

const MAX_RANGE_DAYS = 31;
const MAX_IDS = 100;
const MAX_HOSTS = 50;
const DAY_MS = 86_400_000;

const SUBSCRIPTIONS_DESCRIPTION =
  "List the account's EzProxy subscriptions and their credentials: plan, status, remaining " +
  "traffic, expiry, allowed protocols, pools and task types, credential slots, and per " +
  "credential the limits and whitelists. Passwords are never returned and connection strings " +
  "are masked; use proxy_generate_connection_strings with output_file for usable ones.";

const USAGE_DESCRIPTION =
  "Query EzProxy traffic for a date range (at most 31 days, within the last year), grouped by " +
  "day, credential or target host, with filters, sorting and pages. The total covers the whole " +
  "filtered range: never add up the totals of several pages.";

const STRINGS_DESCRIPTION =
  "Generate connection strings from an existing EzProxy credential: rotating or sticky " +
  "sessions, protocol, exit country and string format. Generating uses no traffic and no " +
  "credential slot. The strings contain the proxy password, so they are only written to " +
  "output_file (permissions 0600); the response shows masked samples. For a CAPTCHA task, " +
  "pass ezproxy_credential_id to solve_task instead: the server generates the proxy itself.";

/** Register the EzProxy tools on `server`. */
export function registerProxyTools(server: McpServer, runtime: Runtime): void {
  defineTool(
    server,
    {
      name: "proxy_list_subscriptions",
      title: "List proxy subscriptions",
      description: SUBSCRIPTIONS_DESCRIPTION,
      annotations: READ_ONLY_WEB,
      params: {},
    },
    async () => {
      const subscriptions = await clientOf(runtime).listSubscriptions();
      const passwords = subscriptions.flatMap((subscription) =>
        objects(subscription["credentials"])
          .filter((credential) => credential["password"])
          .map((credential) => String(credential["password"])),
      );
      const output = {
        count: subscriptions.length,
        subscriptions: subscriptions.map(describeSubscription),
      };
      return scrub(output, passwords);
    },
  );

  defineTool(
    server,
    {
      name: "proxy_get_usage",
      title: "Get proxy usage",
      description: USAGE_DESCRIPTION,
      annotations: READ_ONLY_WEB,
      params: {
        start_date: z.string().describe("First day, YYYY-MM-DD, included."),
        end_date: z.string().describe("Last day, YYYY-MM-DD, included."),
        group: z
          .enum(["day", "credential", "domain"])
          .default("day")
          .describe("Group rows by day, by credential or by target host."),
        zone: z
          .string()
          .nullable()
          .default(null)
          .describe("IANA time zone for the day boundaries, such as 'Asia/Shanghai'."),
        subscription_ids: z
          .array(z.string())
          .nullable()
          .default(null)
          .describe("Only these subscriptions."),
        credential_ids: z
          .array(z.string())
          .nullable()
          .default(null)
          .describe("Only these credentials."),
        hosts: z
          .array(z.string())
          .nullable()
          .default(null)
          .describe("Only these target hosts: domains, IPv4 addresses or 'udp-associate'."),
        sort_by: z
          .enum(["key", "consumedUnits", "bytesTx", "bytesRx", "eventCount"])
          .nullable()
          .default(null)
          .describe("Sort field; the default depends on the grouping."),
        sort_order: z.enum(["asc", "desc"]).nullable().default(null).describe("Sort order."),
        page: z.int().min(1).default(1).describe("Page number, from 1."),
        limit: z.int().min(1).max(500).default(100).describe("Rows per page."),
      },
    },
    async (args) => {
      const query = usageQuery(args);
      query["page"] = args.page;
      query["limit"] = args.limit;
      if (args.sort_by) query["sortBy"] = args.sort_by;
      if (args.sort_order) query["sortOrder"] = args.sort_order;
      return describeUsage(await clientOf(runtime).usage(query));
    },
  );

  defineTool(
    server,
    {
      name: "proxy_generate_connection_strings",
      title: "Generate proxy connection strings",
      description: STRINGS_DESCRIPTION,
      annotations: WRITES_FILE,
      params: {
        credential_id: z.string().describe("Credential ID from proxy_list_subscriptions."),
        rotation: z
          .enum(["rotating", "sticky"])
          .describe("'rotating' changes the exit per connection; 'sticky' keeps it."),
        output_file: z
          .string()
          .nullable()
          .default(null)
          .describe(
            "File to write the full strings to, one per line (0600). It has to be inside the " +
              "server's output folder, where a relative path starts.",
          ),
        count: z.int().min(1).max(1000).default(1).describe("Number of strings."),
        protocol: z
          .enum(["http", "socks5", "socks5h"])
          .nullable()
          .default(null)
          .describe("Protocol; must be allowed by the subscription."),
        country: z
          .string()
          .nullable()
          .default(null)
          .describe("ISO 3166-1 alpha-2 exit country, such as 'us'."),
        ttl_minutes: z
          .int()
          .min(1)
          .max(1440)
          .nullable()
          .default(null)
          .describe(
            "Sticky session length in minutes, only with 'sticky'. Omit it for the service " +
              "default of 10 minutes.",
          ),
        layout: z
          .enum(LAYOUTS)
          .default("user-pass-at-host-port")
          .describe("String format; the default suits most HTTP clients."),
        overwrite: z.boolean().default(false).describe("Allow replacing output_file."),
      },
    },
    async (args) => {
      const { rotation, protocol, country, ttl_minutes, layout } = args;
      const options = stringOptions(args.count, rotation, protocol, country, ttl_minutes, layout);
      const credentialId = args.credential_id.trim();
      const strings = await clientOf(runtime).connectionStrings(credentialId, options);
      const passwords = strings
        .map((value) => passwordOf(value, layout))
        .filter((secret): secret is string => Boolean(secret));
      const output: ToolResult = {
        credential_id: credentialId,
        count: strings.length,
        rotation,
        layout,
        samples: strings.slice(0, 3).map((value) => maskString(value, layout)),
        output_file: null,
      };
      if (args.output_file) {
        output["output_file"] = writePrivateFile(
          runtime.settings.outputDir,
          args.output_file,
          `${strings.join("\n")}\n`,
          args.overwrite,
        );
      } else {
        output["note"] =
          "The full strings contain the proxy password and are not shown. Call again with " +
          "output_file to save them.";
      }
      return scrub(output, passwords);
    },
  );
}

/** Return the EzProxy client or the setup instructions as a tool error. */
function clientOf(runtime: Runtime): EzProxyClient {
  try {
    return runtime.ezproxyClient();
  } catch (error) {
    if (!(error instanceof MissingKeyError)) throw error;
    throw toolError(
      "NOT_CONFIGURED",
      `${error.variable} is not set. Ask the user to add their EzProxy management API key ` +
        "(from the EzProxy console, not the CAPTCHA key) to this MCP server's env and " +
        "restart it; never ask for the key in the chat.",
    );
  }
}

/** Describe a subscription without any secret. */
function describeSubscription(item: ApiObject): ToolResult {
  return {
    id: item["id"] ?? null,
    plan: item["planName"] ?? null,
    status: item["effectiveStatus"] ?? null,
    remaining: size(item["remainingUnits"]),
    valid_until: timeOf(item["validUntil"]),
    created: timeOf(item["createTime"]),
    renewable: item["renewable"] ?? null,
    renewal_price: item["price"] ?? null,
    auto_renew: item["autoRenew"] ?? null,
    auto_renew_threshold: size(item["autoRenewQuotaThresholdUnits"]),
    credential_slots: { used: item["credentialCount"] ?? null, max: item["maxSlots"] ?? null },
    allow_protocols: listOr(item["allowProtocols"]),
    allow_pools: listOr(item["allowPools"]),
    allow_task_types: listOr(item["allowTaskTypes"]),
    credentials: objects(item["credentials"]).map(describeCredential),
  };
}

/** Describe a credential with its password removed and strings masked. */
function describeCredential(item: ApiObject): ToolResult {
  const strings = item["connectionStrings"];
  const entries =
    strings !== null && typeof strings === "object" && !Array.isArray(strings)
      ? Object.entries(strings as Record<string, unknown>)
      : [];
  return {
    id: item["id"] ?? null,
    username: item["username"] ?? null,
    status: item["status"] ?? null,
    remark: item["remark"] ?? null,
    expires_at: timeOf(item["expiresAt"]),
    traffic_limit: size(item["trafficLimitBytes"]),
    consumed: size(item["consumedBytes"]),
    task_type_mode: item["taskTypeMode"] ?? null,
    allow_task_types: listOr(item["allowTaskTypes"]),
    source_ip_whitelist: listOr(item["sourceIpWhitelist"]),
    target_domain_whitelist: listOr(item["targetDomainWhitelist"]),
    created: timeOf(item["createTime"]),
    connection_strings: Object.fromEntries(
      entries
        .filter(([, value]) => typeof value === "string")
        .map(([name, value]) => [name, maskString(value as string, "user-pass-at-host-port")]),
    ),
  };
}

/** The arguments of proxy_get_usage that shape the query. */
interface UsageArgs {
  start_date: string;
  end_date: string;
  group: string;
  zone: string | null;
  subscription_ids: string[] | null;
  credential_ids: string[] | null;
  hosts: string[] | null;
}

/** Build the usage query after checking the API's documented limits. */
function usageQuery(args: UsageArgs): Record<string, unknown> {
  const start = parseDate(args.start_date, "start_date");
  const end = parseDate(args.end_date, "end_date");
  if (end < start) {
    throw toolError("INVALID_PARAMS", "end_date must not be earlier than start_date.");
  }
  if (end - start >= MAX_RANGE_DAYS) {
    throw toolError(
      "INVALID_PARAMS",
      `A query covers at most ${MAX_RANGE_DAYS} days; split the range into parts.`,
    );
  }
  const today = todayIn(args.zone);
  const earliest = oneYearBefore(today) + (args.zone ? 1 : 0);
  if (start < earliest) {
    throw toolError(
      "INVALID_PARAMS",
      `start_date must be within the last year (on or after ${formatDate(earliest)}).`,
    );
  }
  const query: Record<string, unknown> = {
    startDate: formatDate(start),
    endDate: formatDate(end),
    group: args.group,
  };
  if (args.zone) query["zone"] = args.zone;
  const filters: Array<[string, string, string[] | null, number]> = [
    ["subscription_ids", "subscriptionIds", args.subscription_ids, MAX_IDS],
    ["credential_ids", "credentialIds", args.credential_ids, MAX_IDS],
    ["hosts", "hosts", args.hosts, MAX_HOSTS],
  ];
  for (const [name, key, values, maximum] of filters) {
    if (!values || values.length === 0) continue;
    const unique = [...new Set(values.map((value) => value.trim()).filter((value) => value))];
    if (unique.length > maximum) {
      throw toolError("INVALID_PARAMS", `${name} accepts at most ${maximum} values.`);
    }
    query[key] = unique;
  }
  return query;
}

/** Describe a usage page with sizes in bytes and readable units. */
function describeUsage(data: ApiObject): ToolResult {
  const page = data["page"] ?? 1;
  const limit = data["limit"] ?? 0;
  const totalRows = data["totalRows"] ?? 0;
  const hasMore =
    Number.isInteger(page) &&
    Number.isInteger(limit) &&
    (page as number) * (limit as number) < (totalRows as number);
  return {
    zone: data["zone"] ?? null,
    start_date: data["startDate"] ?? null,
    end_date: data["endDate"] ?? null,
    group: data["group"] ?? null,
    total: traffic(data),
    rows: objects(data["rows"]).map((row) => ({ key: row["key"] ?? null, ...traffic(row) })),
    page,
    limit,
    total_rows: totalRows,
    next_page: hasMore ? (page as number) + 1 : null,
    note: "total covers the whole filtered range; do not add up totals across pages.",
  };
}

/** Extract the four usage metrics of a row or of the totals. */
function traffic(data: ApiObject): ToolResult {
  const events = data["eventCount"];
  return {
    consumed: size(data["consumedUnits"]),
    upload: size(data["bytesTx"]),
    download: size(data["bytesRx"]),
    events: events === null || events === undefined ? null : integerOf(events),
  };
}

/** Replace the password in a connection string with `***`. */
function maskString(value: string, layout: string): string {
  const password = passwordOf(value, layout);
  if (!password) return "***";
  const separator = value.indexOf("://");
  const scheme = value.slice(0, separator);
  const rest = value.slice(separator + 3);
  if (layout === "user-pass-at-host-port") return redactText(value);
  const parts = rest.split(":");
  parts[layout === "host-port-user-pass" ? 3 : 1] = "***";
  return `${scheme}://${parts.join(":")}`;
}

/** Guarantee that no known password survives anywhere in a tool result. */
function scrub(output: ToolResult, secrets: readonly string[]): ToolResult {
  // A shorter one would also match unrelated text.
  const relevant = secrets.filter((secret) => secret.length >= 4);
  return redactSecrets(output, relevant) as ToolResult;
}

/** Describe a byte count, given as a number or a numeric string. */
function size(value: unknown): ToolResult | null {
  if (value === null || value === undefined || value === "") return null;
  const count = integerOf(value);
  return { bytes: count, readable: readable(count) };
}

/** Format a byte count with decimal units, as EzProxy bills them. */
function readable(count: number): string {
  let value = count;
  for (const unit of ["B", "KB", "MB", "GB", "TB"]) {
    if (Math.abs(value) < 1000 || unit === "TB") {
      return unit === "B" ? `${pythonFixed(value, 0)} ${unit}` : `${pythonFixed(value, 2)} ${unit}`;
    }
    value /= 1000;
  }
  return `${pythonFixed(value, 2)} TB`;
}

/** Read an integer like Python's `int()`, failing the call when the value is not one. */
function integerOf(value: unknown): number {
  const count = toInteger(value);
  if (count === undefined) throw new TypeError(`invalid literal for int(): ${pyRepr(value)}`);
  return count;
}

/** Convert a UTC millisecond timestamp to ISO 8601, as Python's `isoformat()` writes it. */
function timeOf(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const milliseconds = integerOf(value);
  const iso = new Date(milliseconds).toISOString();
  // isoformat() leaves out a zero fraction and writes microseconds otherwise.
  return milliseconds % 1000 === 0 ? iso.replace(/\.000Z$/, "Z") : iso.replace(/Z$/, "000Z");
}

/** Parse `YYYY-MM-DD` (or `YYYYMMDD`, which Python also accepts) into a day number. */
function parseDate(value: string, name: string): number {
  const match = /^(\d{4})-?(\d{2})-?(\d{2})$/.exec(value.trim());
  const consistent = match !== null && (value.trim().length === 10 || value.trim().length === 8);
  if (match !== null && consistent) {
    const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
    const time = Date.UTC(year, month - 1, day);
    const date = new Date(time);
    if (
      year >= 1 &&
      date.getUTCFullYear() === year &&
      date.getUTCMonth() === month - 1 &&
      date.getUTCDate() === day
    ) {
      return Math.round(time / DAY_MS);
    }
  }
  throw toolError("INVALID_PARAMS", `${name} must be a date in YYYY-MM-DD form.`);
}

/** Today's date in an IANA zone (UTC by default), as a day number. */
function todayIn(zone: string | null): number {
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone || "UTC",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
  } catch {
    throw toolError("INVALID_PARAMS", `${pyRepr(zone)} is not an IANA time zone.`);
  }
  const parts = Object.fromEntries(
    formatter.formatToParts(new Date()).map((part) => [part.type, part.value]),
  );
  return Math.round(
    Date.UTC(Number(parts["year"]), Number(parts["month"]) - 1, Number(parts["day"])) / DAY_MS,
  );
}

/** Return the same calendar day one year earlier (28 February for 29 February). */
function oneYearBefore(day: number): number {
  const date = new Date(day * DAY_MS);
  const year = date.getUTCFullYear() - 1;
  const month = date.getUTCMonth();
  let target = date.getUTCDate();
  if (month === 1 && target === 29 && new Date(Date.UTC(year, 1, 29)).getUTCMonth() !== 1) {
    target = 28;
  }
  return Math.round(Date.UTC(year, month, target) / DAY_MS);
}

/** Format a day number as `YYYY-MM-DD`. */
function formatDate(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** The objects of an array field, or none when the field is missing. */
function objects(value: unknown): ApiObject[] {
  return Array.isArray(value)
    ? value.filter((item): item is ApiObject => item !== null && typeof item === "object")
    : [];
}

/** A list field, or an empty list when it is missing or empty, like Python's `or []`. */
function listOr(value: unknown): unknown {
  const falsy = value === null || value === undefined || value === "" || value === false;
  return falsy || value === 0 ? [] : value;
}
