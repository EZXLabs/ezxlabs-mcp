/**
 * Minimal leveled logging to stderr.
 *
 * In stdio mode stdout carries only MCP messages, so every log line goes to
 * stderr. Levels and the line format follow Python's `logging` module, which
 * the Python version of this server used: `EZXLABS_MCP_LOG_LEVEL` accepts the
 * same names and the output reads the same.
 *
 * @module
 */

/** Level names accepted by `EZXLABS_MCP_LOG_LEVEL`. */
export const LOG_LEVELS = ["DEBUG", "INFO", "WARNING", "ERROR", "CRITICAL"] as const;

/** One of {@link LOG_LEVELS}. */
export type LogLevel = (typeof LOG_LEVELS)[number];

/** A message on its way to the sink. */
export interface LogRecord {
  level: LogLevel;
  /** Dotted logger name, such as `ezxlabs_mcp.settings`. */
  name: string;
  message: string;
}

/** Receives every record at or above the configured level. */
export type LogSink = (record: LogRecord) => void;

/** A named logger. */
export interface Logger {
  debug(message: string): void;
  info(message: string): void;
  warning(message: string): void;
  error(message: string): void;
}

const SEVERITY: Readonly<Record<LogLevel, number>> = {
  DEBUG: 10,
  INFO: 20,
  WARNING: 30,
  ERROR: 40,
  CRITICAL: 50,
};

/** Format a timestamp like Python's `asctime`: `2026-12-22 15:04:05,123`. */
function asctime(date: Date): string {
  const pad = (value: number, width = 2): string => String(value).padStart(width, "0");
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ` +
    `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())},` +
    pad(date.getMilliseconds(), 3)
  );
}

/** Write a record to stderr in the `asctime LEVEL name: message` format. */
function stderrSink(record: LogRecord): void {
  process.stderr.write(
    `${asctime(new Date())} ${record.level} ${record.name}: ${record.message}\n`,
  );
}

let threshold = SEVERITY.WARNING;
let sink: LogSink = stderrSink;

/**
 * Set the lowest level that is written.
 *
 * Until this is called only warnings and errors come through, which is what
 * Python does before logging is configured.
 */
export function configureLogging(level: LogLevel): void {
  threshold = SEVERITY[level];
}

/**
 * Replace where records go; without an argument, restore stderr.
 *
 * Tests use this to capture what a module logged.
 */
export function setLogSink(next?: LogSink): void {
  sink = next ?? stderrSink;
}

/** Whether a message at this level would currently be written. */
export function isEnabledFor(level: LogLevel): boolean {
  return SEVERITY[level] >= threshold;
}

/** Return a logger that tags its records with `name`. */
export function getLogger(name: string): Logger {
  const emit = (level: LogLevel, message: string): void => {
    if (isEnabledFor(level)) sink({ level, name, message });
  };
  return {
    debug: (message) => emit("DEBUG", message),
    info: (message) => emit("INFO", message),
    warning: (message) => emit("WARNING", message),
    error: (message) => emit("ERROR", message),
  };
}
