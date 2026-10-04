// An in-memory stand-in for a Postgres server's advisory lock table, for the
// unit tier (#3020, #3012): one key, any number of sessions, each of which
// can be ended from outside as pg_terminate_backend or a dropped connection
// ends a real one. PGlite has a single session, so it cannot show one session
// refused while another holds the lock; the pg tier shows it on a real server.

import { SqlError } from "../../src/sql/client.ts";
import type { LockSession } from "../../src/state/writer-lock.ts";

export class LockServer {
  holder: FakeLockSession | null = null;
  readonly sessions: FakeLockSession[] = [];

  open(): FakeLockSession {
    const session = new FakeLockSession(this);
    this.sessions.push(session);
    return session;
  }
}

export class FakeLockSession implements LockSession {
  readonly ended: Promise<void>;
  #end: () => void = () => undefined;
  #ended = false;
  readonly #server: LockServer;
  /** holds() fails, as a statement on a broken session does. */
  holdsFails = false;
  /** holds() never answers, as a statement on a partitioned session does. */
  holdsHangs = false;
  /** tryLock() says yes but holds() says no: a transaction pooler. */
  pooled = false;
  tries = 0;

  constructor(server: LockServer) {
    this.#server = server;
    this.ended = new Promise<void>((resolve) => {
      this.#end = resolve;
    });
  }

  get isEnded(): boolean {
    return this.#ended;
  }

  async tryLock(): Promise<boolean> {
    if (this.#ended) throw new SqlError(null);
    this.tries += 1;
    if (this.pooled) return true;
    if (this.#server.holder === null || this.#server.holder === this) {
      this.#server.holder = this;
      return true;
    }
    return false;
  }

  async holds(): Promise<boolean> {
    if (this.#ended || this.holdsFails) throw new SqlError(null);
    if (this.holdsHangs) return new Promise<boolean>(() => undefined);
    return !this.pooled && this.#server.holder === this;
  }

  /** The server ends the session: its lock is released at once. */
  kill(): void {
    if (this.#ended) return;
    this.#ended = true;
    if (this.#server.holder === this) this.#server.holder = null;
    this.#end();
  }

  async close(): Promise<void> {
    this.kill();
  }
}
