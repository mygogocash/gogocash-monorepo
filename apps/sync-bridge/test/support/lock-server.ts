// An in-memory stand-in for a Postgres server's advisory lock table, for the
// unit tier (#3020, #3012): one key, any number of sessions, each of which
// can be ended from outside as pg_terminate_backend or a dropped connection
// ends a real one. PGlite has a single session, so it cannot show one session
// refused while another holds the lock; the pg tier shows it on a real server.
//
// A claim confirms the session holds the lock and increments the writer
// epoch, as the real claim statement does on its session: in the database the
// server was given (sync.checkpoint.writer_epoch), or in a counter of its own.

import { SqlError, type SqlQueryable } from "../../src/sql/client.ts";
import type { LockClaim, LockSession } from "../../src/state/writer-lock.ts";

export class LockServer {
  holder: FakeLockSession | null = null;
  readonly sessions: FakeLockSession[] = [];
  /** The epoch counter when no database was given. */
  epoch = 0n;
  /** Thrown by open() while it has entries left, one per call: a session that cannot be opened. */
  readonly openFailures: unknown[] = [];
  readonly #epochs: SqlQueryable | null;

  constructor(epochs: SqlQueryable | null = null) {
    this.#epochs = epochs;
  }

  open(): FakeLockSession {
    if (this.openFailures.length > 0) throw this.openFailures.shift();
    const session = new FakeLockSession(this);
    this.sessions.push(session);
    return session;
  }

  /** The new writer epoch, or null when there is no checkpoint row. */
  async nextEpoch(): Promise<bigint | null> {
    if (this.#epochs === null) {
      this.epoch += 1n;
      return this.epoch;
    }
    const { rows } = await this.#epochs.query<{ writer_epoch: bigint }>(
      "UPDATE sync.checkpoint SET writer_epoch = writer_epoch + 1 WHERE id = 1 RETURNING writer_epoch",
    );
    return rows[0]?.writer_epoch ?? null;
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
  /** tryLock() says yes but holds() and claim() say no: a transaction pooler. */
  pooled = false;
  /** claim() fails with this error, as a statement the server refuses does. */
  claimFails: unknown = null;
  tries = 0;
  holdsCalls = 0;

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
    this.holdsCalls += 1;
    if (this.#ended || this.holdsFails) throw new SqlError(null);
    if (this.holdsHangs) return new Promise<boolean>(() => undefined);
    return !this.pooled && this.#server.holder === this;
  }

  async claim(): Promise<LockClaim> {
    if (this.#ended) throw new SqlError(null);
    if (this.claimFails !== null) throw this.claimFails;
    if (this.pooled || this.#server.holder !== this) return { held: false, epoch: null };
    return { held: true, epoch: await this.#server.nextEpoch() };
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
