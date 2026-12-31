/**
 * The MCP sessions of the HTTP transport, bounded in number and idle time.
 *
 * Each session holds a server of its own, and a client that leaves rarely ends
 * its session first. So a session without a connection is closed after a while,
 * or earlier when new ones need its place. A client that comes back to a closed
 * one gets a 404 and starts another, as the MCP specification asks of it.
 *
 * @module
 */

import type { EventEmitter } from "node:events";

/** Limits of a {@link SessionPool}. */
export interface SessionLimits {
  /** Sessions kept at most. */
  max: number;
  /** How long a session without a connection is kept, in milliseconds. */
  idleMs: number;
}

/** One session and how it is used. */
interface Session<T> {
  transport: T;
  /** Responses being sent, the client's event stream included. */
  connections: number;
  /** When its last connection ended, or it was added, in milliseconds. */
  lastUsed: number;
}

/** The open sessions by their ID. */
export class SessionPool<T extends { close(): Promise<void> }> {
  readonly #max: number;
  readonly #idleMs: number;
  /** In order of last use, the longest unused first. */
  readonly #sessions = new Map<string, Session<T>>();

  /** Start without sessions; a limit left out takes its default. */
  constructor({ max = 100, idleMs = 60 * 60 * 1000 }: Partial<SessionLimits> = {}) {
    this.#max = max;
    this.#idleMs = idleMs;
  }

  /** Whether every session there may be has a connection, which leaves no room for another. */
  isFull(): boolean {
    const sessions = [...this.#sessions.values()];
    return sessions.length >= this.#max && sessions.every(({ connections }) => connections > 0);
  }

  /** Add a session, which can close the longest unused one to make room. */
  add(id: string, transport: T): void {
    this.#sessions.set(id, { transport, connections: 0, lastUsed: Date.now() });
    this.#trim();
  }

  /**
   * Use a session for a request.
   *
   * @param response - The response to it; the session counts as connected until this closes.
   * @returns The session's transport, or `undefined` when there is no such session any more.
   */
  use(id: string, response: EventEmitter): T | undefined {
    this.#trim();
    const session = this.#sessions.get(id);
    if (session === undefined) return undefined;
    session.connections += 1;
    response.once("close", () => {
      session.connections -= 1;
      this.#touch(id, session);
    });
    return session.transport;
  }

  /** Forget a session that was closed. */
  delete(id: string): void {
    this.#sessions.delete(id);
  }

  /** Close every session. */
  closeAll(): void {
    for (const { transport } of this.#sessions.values()) void transport.close();
    this.#sessions.clear();
  }

  /** Move a session that was just used behind the others, unless it is gone. */
  #touch(id: string, session: Session<T>): void {
    if (!this.#sessions.delete(id)) return;
    session.lastUsed = Date.now();
    this.#sessions.set(id, session);
  }

  /** Close the sessions without a connection that are unused for too long, or too many. */
  #trim(): void {
    const expired = Date.now() - this.#idleMs;
    for (const [id, { transport, connections, lastUsed }] of this.#sessions) {
      if (lastUsed > expired && this.#sessions.size <= this.#max) break;
      if (connections > 0) continue;
      this.#sessions.delete(id);
      void transport.close();
    }
  }
}
