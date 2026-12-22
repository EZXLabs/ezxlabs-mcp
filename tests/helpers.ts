import { type LogRecord, setLogSink } from "../src/logging.ts";

/** What {@link captureLogs} collected, and how to stop collecting. */
export interface CapturedLogs {
  records: LogRecord[];
  /** Every message, one per line, like pytest's `caplog.text`. */
  text(): string;
  /** Send records to stderr again. */
  restore(): void;
}

/** Collect log records instead of writing them to stderr. */
export function captureLogs(): CapturedLogs {
  const records: LogRecord[] = [];
  setLogSink((record) => records.push(record));
  return {
    records,
    text: () =>
      records.map((record) => `${record.level} ${record.name}: ${record.message}`).join("\n"),
    restore: () => setLogSink(),
  };
}
