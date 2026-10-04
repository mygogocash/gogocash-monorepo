// The bridge's single-writer lock (#3020, #3012; plan §7.1 "one ordered
// applier"). `numReplicas: 1` does not stop two bridge processes running at
// once: a Railway deploy can start the new deployment while the old one is
// still up, and the old one ignores SIGTERM until it is SIGKILLed. So `run`
// takes a session-level advisory lock on a dedicated connection before it
// reads the checkpoint, and holds it for the life of the process:
//
// - A second process finds the lock held and waits, retrying with backoff; it
//   reads nothing and applies nothing until the first one's session ends.
// - The lock lives exactly as long as its session. A pooled connection would
//   lose it (a pool discards the connection of a failed statement), so the
//   session is one dedicated connection that runs nothing but these
//   statements (src/sql/pg.ts openPgLockSession).
// - A held lock is confirmed on its session every few seconds. A session that
//   ends, or a confirmation that fails or does not answer in time, marks the
//   lock lost; main() then stops applying and exits without marking the store.
//
// The lock is the first half. Losing it is noticed only after the fact, so the
// applier also fences every group (src/apply/applier.ts): it commits only on
// top of the checkpoint its own process last saw (FENCED otherwise).
//
// Nothing here logs. Errors carry a code only.

import type { SqlQueryable } from "../sql/client.ts";

/**
 * The advisory lock key: the bigint whose eight bytes are the ASCII of
 * "syncbrdg" (0x73796e6362726467). pg_locks shows it as locktype `advisory`,
 * classid 1937337955, objid 1651663975 and objsubid 1. Advisory locks belong
 * to one database, so the key guards the one sync.checkpoint row of the
 * database the bridge writes; nothing else in the repository takes an
 * advisory lock.
 */
export const WRITER_LOCK_KEY = 0x7379_6e63_6272_6467n;

/**
 * The applier's HaltError code when the checkpoint compare-and-set refuses a
 * group: another process moved the checkpoint since this one last saw it.
 */
export const FENCED = "checkpoint-fenced";

export type WriterLockErrorCode =
  /** The session ended, or a confirmation failed or timed out, after the lock was held. */
  | "writer-lock-lost"
  /** pg_try_advisory_lock said yes, but pg_locks does not show the lock on this session (a pooler). */
  | "writer-lock-unconfirmed"
  /** close() ran first. */
  | "writer-lock-closed";

export class WriterLockError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: WriterLockErrorCode;

  constructor(code: WriterLockErrorCode) {
    super(code);
    this.name = "WriterLockError";
    this.code = code;
  }
}

/** One dedicated database session that can hold the lock. */
export interface LockSession {
  /** pg_try_advisory_lock on this session: true once it holds the lock. */
  tryLock(): Promise<boolean>;
  /** Whether this session holds the lock, read from pg_locks in one statement. */
  holds(): Promise<boolean>;
  /** Settles once the session has ended: a dropped connection, the server ending it, or close(). */
  readonly ended: Promise<void>;
  close(): Promise<void>;
}

const TRY_LOCK = "SELECT pg_try_advisory_lock($1::bigint) AS locked";

/**
 * The lock as pg_locks shows it for the backend running this statement. A
 * bigint key is split into classid (high 32 bits) and objid (low 32 bits),
 * with objsubid 1. PGlite's single-user backend reports pg_backend_pid() 0
 * and no pid in pg_locks; a real server never reports pid 0, so the NULLIF
 * keeps this the plain `pid = pg_backend_pid()` there.
 */
const HOLDS = `SELECT EXISTS (
  SELECT 1 FROM pg_catalog.pg_locks
  WHERE locktype = 'advisory' AND granted AND objsubid = 1
    AND classid = ($1::bigint >> 32)::oid
    AND objid = ($1::bigint & 4294967295)::oid
    AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
    AND pid IS NOT DISTINCT FROM NULLIF(pg_backend_pid(), 0)
) AS held`;

/** The lock statements over one session's queryable. */
export function sqlLockSession(
  sql: SqlQueryable,
  lifecycle: { readonly ended: Promise<void>; close(): Promise<void> },
): LockSession {
  return {
    async tryLock() {
      const { rows } = await sql.query<{ locked: boolean }>(TRY_LOCK, [WRITER_LOCK_KEY]);
      return rows[0]?.locked === true;
    },
    async holds() {
      const { rows } = await sql.query<{ held: boolean }>(HOLDS, [WRITER_LOCK_KEY]);
      return rows[0]?.held === true;
    },
    ended: lifecycle.ended,
    close: () => lifecycle.close(),
  };
}

export interface WriterLockOptions {
  /** The first wait while another session holds the lock; it doubles up to maxBackoffMs. */
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** How often a held lock is confirmed on its session. */
  readonly heartbeatMs?: number;
  /** A confirmation that has not answered by then counts as a lost lock. */
  readonly confirmTimeoutMs?: number;
}

export interface WriterLock {
  /**
   * Opens the session and resolves once it holds the lock, waiting with
   * backoff while another session holds it; `onWait` hears each attempt that
   * found it held, and the wait before the next one. Rejects with the session's SqlError when the session cannot
   * be opened or fails while waiting, with WriterLockError
   * `writer-lock-unconfirmed` when pg_locks does not show the lock on the
   * session, and with `writer-lock-closed` once close() has run.
   */
  acquire(onWait?: (attempt: number, nextInMs: number) => void): Promise<void>;
  /** True from a resolved acquire() until the lock is known lost or closed. */
  readonly held: boolean;
  /** One confirmation on the session; rejects with `writer-lock-lost` (and marks it lost) unless it holds the lock. */
  confirm(): Promise<void>;
  /** Ends the session, which releases the lock, and stops any wait. */
  close(): Promise<void>;
}

const DEFAULTS = {
  initialBackoffMs: 250,
  maxBackoffMs: 15_000,
  heartbeatMs: 5_000,
  confirmTimeoutMs: 10_000,
} as const;

/** The waiting, confirmation and loss rules over sessions from `open` (one per acquire). */
export function createWriterLock(open: () => Promise<LockSession>, options: WriterLockOptions = {}): WriterLock {
  const initialBackoffMs = options.initialBackoffMs ?? DEFAULTS.initialBackoffMs;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULTS.maxBackoffMs;
  const heartbeatMs = options.heartbeatMs ?? DEFAULTS.heartbeatMs;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? DEFAULTS.confirmTimeoutMs;

  let phase: "idle" | "acquiring" | "held" | "lost" | "closed" = "idle";
  let session: LockSession | null = null;
  let sessionEnded = false;
  let heartbeat: NodeJS.Timeout | null = null;
  /** Cuts the current backoff wait short (close()). */
  let wake: (() => void) | null = null;

  /** The phase as it is now: close() can change it across any await. */
  const current = () => phase;
  const stopHeartbeat = () => {
    if (heartbeat !== null) clearTimeout(heartbeat);
    heartbeat = null;
  };
  const lose = () => {
    if (phase === "held") phase = "lost";
    stopHeartbeat();
  };

  const backoff = (ms: number) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        wake = null;
        resolve();
      }, ms);
      wake = () => {
        clearTimeout(timer);
        wake = null;
        resolve();
      };
    });

  /** holds(), with a silent session (a partition) counted as not holding. */
  async function holdsWithin(target: LockSession): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), confirmTimeoutMs);
    });
    try {
      return await Promise.race([target.holds(), timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** One confirmation; marks the lock lost unless it is still held. */
  async function check(): Promise<boolean> {
    const target = session;
    if (phase !== "held" || sessionEnded || target === null) {
      lose();
      return false;
    }
    let ok = false;
    try {
      ok = await holdsWithin(target);
    } catch {
      ok = false;
    }
    if (!ok || sessionEnded) {
      lose();
      return false;
    }
    return phase === "held";
  }

  function scheduleHeartbeat(): void {
    heartbeat = setTimeout(() => {
      heartbeat = null;
      void check().then((ok) => {
        if (ok) scheduleHeartbeat();
      });
    }, heartbeatMs);
    // The heartbeat never keeps a process alive on its own.
    heartbeat.unref();
  }

  return {
    async acquire(onWait) {
      if (phase === "closed") throw new WriterLockError("writer-lock-closed");
      if (phase !== "idle") throw new Error("acquire() runs once per lock");
      phase = "acquiring";
      const opened = await open();
      if (current() !== "acquiring") {
        await opened.close().catch(() => undefined);
        throw new WriterLockError("writer-lock-closed");
      }
      session = opened;
      void opened.ended.then(
        () => {
          sessionEnded = true;
          lose();
        },
        () => {
          sessionEnded = true;
          lose();
        },
      );
      let delayMs = initialBackoffMs;
      for (let attempt = 1; ; attempt += 1) {
        if (await opened.tryLock()) break;
        if (current() !== "acquiring") throw new WriterLockError("writer-lock-closed");
        onWait?.(attempt, delayMs);
        await backoff(delayMs);
        if (current() !== "acquiring") throw new WriterLockError("writer-lock-closed");
        delayMs = Math.min(delayMs * 2, maxBackoffMs);
      }
      // Through a transaction pooler the lock may sit on another backend than
      // the next statement's; refuse rather than run without a writer lock.
      const confirmed = await holdsWithin(opened);
      if (current() !== "acquiring") throw new WriterLockError("writer-lock-closed");
      if (!confirmed || sessionEnded) throw new WriterLockError("writer-lock-unconfirmed");
      phase = "held";
      scheduleHeartbeat();
    },

    get held() {
      return phase === "held" && !sessionEnded;
    },

    async confirm() {
      if (!(await check())) throw new WriterLockError("writer-lock-lost");
    },

    async close() {
      phase = "closed";
      stopHeartbeat();
      wake?.();
      const target = session;
      session = null;
      if (target !== null) await target.close();
    },
  };
}
