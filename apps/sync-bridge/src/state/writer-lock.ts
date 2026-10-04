// The bridge's single-writer lock (#3020, #3012; plan §7.1 "one ordered
// applier"). `numReplicas: 1` does not stop two bridge processes running at
// once: a Railway deploy can start the new deployment while the old one is
// still up, and the old one ignores SIGTERM until it is SIGKILLed. So `run`
// takes a session-level advisory lock on a dedicated connection before it
// reads the checkpoint:
//
// - A second process finds the lock held and waits, retrying with backoff; it
//   reads nothing and applies nothing until the first one's session ends.
// - The lock lives exactly as long as its session. A pooled connection would
//   lose it (a pool discards the connection of a failed statement), so the
//   session is one dedicated connection that runs nothing but these
//   statements (src/sql/pg.ts openPgLockSession). At open it sets a random
//   owner marker (the custom setting sync_bridge.lock_owner); every
//   confirmation checks that marker as well as pg_locks, so a pooler that
//   runs a statement on another backend is caught.
// - Each acquisition claims a writer epoch: in the one statement that
//   confirms the lock on its session, sync.checkpoint.writer_epoch is
//   incremented, and the applier then commits only while the epoch is still
//   the one this process claimed (src/apply/applier.ts, EPOCH_FENCED).
// - A held lock is confirmed on its session every few seconds. A session that
//   ends, or a confirmation that fails or does not answer in time, marks the
//   lock lost; main() then stops applying and takes the lock again in the
//   same process, with the same backoff.
// - A session that cannot be opened, or fails while waiting, is waited out
//   like a held lock (a PlanetScale failover, resize or upgrade ends every
//   direct connection; a refused, timed-out or reset connection is one), and
//   the wait carries the failure's transport code. Only a failure no wait can
//   fix rejects: a pooler (writer-lock-unconfirmed), a SqlError of an
//   authentication, catalog or schema class, or one whose transport code is a
//   certificate that fails verification or a host name that does not
//   resolve.
//
// Losing the lock is noticed only after the fact, so the lock alone proves
// nothing about a commit; the epoch and token fences in the applier are what
// refuse a stale writer.
//
// Nothing here logs. Errors carry a code only.

import { randomUUID } from "node:crypto";

import { SqlError, TLS_VERIFY_CODES, type SqlQueryable } from "../sql/client.ts";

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
 * The applier's HaltError code when the checkpoint token compare-and-set
 * refuses a group: the stored token is not the one this process last saw.
 */
export const FENCED = "checkpoint-fenced";

/**
 * The applier's HaltError code when the writer epoch refuses a group: another
 * process claimed the lock since this one did.
 */
export const EPOCH_FENCED = "writer-epoch-fenced";

/** The custom setting that carries a lock session's owner marker. */
export const LOCK_OWNER_SETTING = "sync_bridge.lock_owner";

/** Why an acquisition attempt waits: the lock is held elsewhere, or the session failed and is replaced. */
export type LockWaitCause = "held" | "session-failed";

/** What a claim found: whether this session holds the lock with its marker, and the epoch it claimed. */
export interface LockClaim {
  readonly held: boolean;
  /** The incremented sync.checkpoint.writer_epoch; null when not held or when there is no checkpoint row. */
  readonly epoch: bigint | null;
}

export type WriterLockErrorCode =
  /** The session ended, or a confirmation failed or timed out, after the lock was held. */
  | "writer-lock-lost"
  /**
   * pg_try_advisory_lock said yes, but the claim does not show the lock, or
   * the owner marker, on this session (a pooler).
   */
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
  /** Whether this session holds the lock and still carries its owner marker, in one statement. */
  holds(): Promise<boolean>;
  /**
   * In one statement: holds(), and only if so, writer_epoch + 1 on the
   * checkpoint row. It waits for the row lock of an apply transaction in
   * flight, so every group an earlier epoch commits commits before the claim.
   */
  claim(): Promise<LockClaim>;
  /** Settles once the session has ended: a dropped connection, the server ending it, or close(). */
  readonly ended: Promise<void>;
  close(): Promise<void>;
}

const TRY_LOCK = "SELECT pg_try_advisory_lock($1::bigint) AS locked";
const SET_OWNER = `SELECT set_config('${LOCK_OWNER_SETTING}', $1::text, false) AS owner`;

/**
 * True when the backend running the statement holds the lock and carries the
 * owner marker ($2). A bigint key is split into classid (high 32 bits) and
 * objid (low 32 bits), with objsubid 1. PGlite's single-user backend reports
 * pg_backend_pid() 0 and no pid in pg_locks; a real server never reports pid
 * 0, so the NULLIF keeps this the plain `pid = pg_backend_pid()` there. A
 * custom setting is per backend, so another backend reads NULL or another
 * marker.
 */
const MINE = `EXISTS (
    SELECT 1 FROM pg_catalog.pg_locks
    WHERE locktype = 'advisory' AND granted AND objsubid = 1
      AND classid = ($1::bigint >> 32)::oid
      AND objid = ($1::bigint & 4294967295)::oid
      AND database = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
      AND pid IS NOT DISTINCT FROM NULLIF(pg_backend_pid(), 0)
  ) AND current_setting('${LOCK_OWNER_SETTING}', true) IS NOT DISTINCT FROM $2::text`;

const HOLDS = `SELECT ${MINE} AS held`;

/**
 * The claim: the confirmation and the epoch increment in one statement, so the
 * epoch moves only on the session that holds the lock at that moment.
 */
const CLAIM = `WITH mine AS (SELECT ${MINE} AS held),
claimed AS (
  UPDATE sync.checkpoint SET writer_epoch = writer_epoch + 1
  WHERE id = 1 AND (SELECT held FROM mine)
  RETURNING writer_epoch
)
SELECT (SELECT held FROM mine) AS held, (SELECT writer_epoch FROM claimed) AS epoch`;

interface Lifecycle {
  readonly ended: Promise<void>;
  close(): Promise<void>;
}

/** The lock statements over one session's queryable, for the owner marker that session carries. */
function sqlLockSession(sql: SqlQueryable, lifecycle: Lifecycle, owner: string): LockSession {
  return {
    async tryLock() {
      const { rows } = await sql.query<{ locked: boolean }>(TRY_LOCK, [WRITER_LOCK_KEY]);
      return rows[0]?.locked === true;
    },
    async holds() {
      const { rows } = await sql.query<{ held: boolean }>(HOLDS, [WRITER_LOCK_KEY, owner]);
      return rows[0]?.held === true;
    },
    async claim() {
      const { rows } = await sql.query<{ held: boolean; epoch: bigint | null }>(CLAIM, [WRITER_LOCK_KEY, owner]);
      const held = rows[0]?.held === true;
      const epoch = rows[0]?.epoch;
      return { held, epoch: held && typeof epoch === "bigint" ? epoch : null };
    },
    ended: lifecycle.ended,
    close: () => lifecycle.close(),
  };
}

/**
 * Sets a new random owner marker on the session (a session-level custom
 * setting) and returns the lock statements for it. Run once per session, right
 * after it opens.
 */
export async function openSqlLockSession(sql: SqlQueryable, lifecycle: Lifecycle): Promise<LockSession> {
  const owner = randomUUID();
  await sql.query(SET_OWNER, [owner]);
  return sqlLockSession(sql, lifecycle, owner);
}

/**
 * SQLSTATE classes no wait can fix: 28 (invalid authorization: a wrong
 * password or role), 3D (invalid catalog name: no such database) and 42
 * (syntax error or access rule violation: no sync.checkpoint, no writer_epoch
 * column, or no privilege on it).
 */
const FATAL_SQLSTATE_CLASSES: ReadonlySet<string> = new Set(["28", "3D", "42"]);

/** A transport failure no wait can fix: what run reports for it (src/main.ts). */
export type FatalTransport = "tls-verify" | "host-not-found";

/**
 * Whether a SqlError's transport code is a failure no wait can fix, and which:
 * - `tls-verify`: the server's certificate failed verification under
 *   sslmode=verify-full (a self-signed certificate or chain, an unknown or
 *   expired issuer, a host name the certificate does not name). Waiting does
 *   not change the certificate or the trust store.
 * - `host-not-found`: ENOTFOUND, the resolver's answer that the name does not
 *   exist (a typo in SYNC_BRIDGE_PG_URL). A resolver that could not answer is
 *   EAI_AGAIN, and is waited out. Only before this process first held the
 *   lock: once the name has resolved, ENOTFOUND on a re-take is a resolver
 *   outage, and is waited out too (waitable).
 * Every other code, and none, is waited out: ECONNREFUSED, ETIMEDOUT and
 * ECONNRESET are what a failover, resize, upgrade or restart looks like from
 * here (a wrong port refuses the same way), and the waiting line prints the
 * code so an operator can tell.
 */
export function fatalTransport(transport: string | null): FatalTransport | null {
  if (transport === null) return null;
  if (TLS_VERIFY_CODES.has(transport) || transport.startsWith("ERR_TLS_CERT_ALTNAME_")) return "tls-verify";
  if (transport === "ENOTFOUND") return "host-not-found";
  return null;
}

/**
 * Whether acquire() waits a failure out: only a SqlError, and only when
 * neither its SQLSTATE class nor its transport code is one no wait can fix.
 * After this process has held the lock (`retaking`), the host name has
 * resolved before, so ENOTFOUND is waited out like a failover instead of
 * spending a Railway ON_FAILURE retry; a certificate failure never is.
 */
function waitable(error: unknown, retaking: boolean): boolean {
  if (!(error instanceof SqlError)) return false;
  if (error.sqlState !== null) return !FATAL_SQLSTATE_CLASSES.has(error.sqlState.slice(0, 2));
  const fatal = fatalTransport(error.transport);
  return fatal === null || (fatal === "host-not-found" && retaking);
}

export interface WriterLockOptions {
  /** The first wait while another session holds the lock; it doubles up to maxBackoffMs. */
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  /** How often a held lock is confirmed on its session. */
  readonly heartbeatMs?: number;
  /** A confirmation or a claim that has not answered by then counts as a failed session. */
  readonly confirmTimeoutMs?: number;
}

export interface WriterLock {
  /**
   * Opens a session and resolves with the writer epoch it claimed (null when
   * there is no checkpoint row) once that session holds the lock. While
   * another session holds the lock, and while a session cannot be opened or
   * fails, it waits with backoff, closing a failed session and opening a new
   * one after the wait; `onWait` hears each attempt that waits, the wait
   * before the next one, why, and for a failed session its transport code
   * (null for a held lock, and for a failure without one). Rejects with
   * WriterLockError `writer-lock-unconfirmed` when the claim does not show
   * the lock or the owner marker on the session, with `writer-lock-closed`
   * once close() has run, and with the SqlError of a failure no wait can
   * fix (a fatal SQLSTATE class or transport code; ENOTFOUND only before the
   * first acquire() resolved).
   *
   * Runs again after the lock is lost, and from a held lock, which it gives
   * up first: the old session is closed (releasing the lock, if the server
   * still has it on that session) before a new one is opened.
   */
  acquire(
    onWait?: (attempt: number, nextInMs: number, cause: LockWaitCause, transport: string | null) => void,
  ): Promise<bigint | null>;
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

/** One opened session and whether it has ended; a lost session is never reused. */
interface Opened {
  readonly session: LockSession;
  ended: boolean;
}

/** The waiting, confirmation, loss and re-take rules over sessions from `open` (one per attempt that needs one). */
export function createWriterLock(open: () => Promise<LockSession>, options: WriterLockOptions = {}): WriterLock {
  const initialBackoffMs = options.initialBackoffMs ?? DEFAULTS.initialBackoffMs;
  const maxBackoffMs = options.maxBackoffMs ?? DEFAULTS.maxBackoffMs;
  const heartbeatMs = options.heartbeatMs ?? DEFAULTS.heartbeatMs;
  const confirmTimeoutMs = options.confirmTimeoutMs ?? DEFAULTS.confirmTimeoutMs;

  let phase: "idle" | "acquiring" | "held" | "lost" | "closed" = "idle";
  /** Whether any acquire() has resolved: the host name resolved for this process. */
  let heldOnce = false;
  let current: Opened | null = null;
  let heartbeat: NodeJS.Timeout | null = null;
  /** Cuts the current backoff wait short (close()). */
  let wake: (() => void) | null = null;

  /** The phase as it is now: close() can change it across any await. */
  const phaseNow = () => phase;
  const stopHeartbeat = () => {
    if (heartbeat !== null) clearTimeout(heartbeat);
    heartbeat = null;
  };
  /** Marks a held lock lost, but only for the session that holds it. */
  const lose = (entry: Opened) => {
    if (current !== entry) return;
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

  /** `work`, or a SqlError without a SQLSTATE once confirmTimeoutMs passes (a silent session: a partition). */
  async function within<T>(work: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new SqlError(null)), confirmTimeoutMs);
    });
    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** Closes the current session, if any, and forgets it. */
  async function dropSession(): Promise<void> {
    const entry = current;
    current = null;
    if (entry !== null) await entry.session.close().catch(() => undefined);
  }

  /** The session to try on: the current one, or a newly opened one. */
  async function sessionForAttempt(): Promise<Opened> {
    if (current !== null) return current;
    const session = await open();
    if (phaseNow() !== "acquiring") {
      await session.close().catch(() => undefined);
      throw new WriterLockError("writer-lock-closed");
    }
    const entry: Opened = { session, ended: false };
    current = entry;
    const ended = () => {
      entry.ended = true;
      lose(entry);
    };
    void session.ended.then(ended, ended);
    return entry;
  }

  /** One confirmation; marks the lock lost unless it is still held. A result for an old session changes nothing. */
  async function check(): Promise<boolean> {
    const entry = current;
    if (phase !== "held" || entry === null || entry.ended) {
      if (entry !== null) lose(entry);
      return false;
    }
    let ok = false;
    try {
      ok = await within(entry.session.holds());
    } catch {
      ok = false;
    }
    if (current !== entry) return false;
    if (!ok || entry.ended) {
      lose(entry);
      return false;
    }
    return phase === "held";
  }

  function scheduleHeartbeat(): void {
    heartbeat = setTimeout(() => {
      heartbeat = null;
      void check().then((ok) => {
        if (ok && heartbeat === null) scheduleHeartbeat();
      });
    }, heartbeatMs);
    // The heartbeat never keeps a process alive on its own.
    heartbeat.unref();
  }

  return {
    async acquire(onWait) {
      if (phase === "closed") throw new WriterLockError("writer-lock-closed");
      if (phase === "acquiring") throw new Error("acquire() runs once at a time");
      stopHeartbeat();
      phase = "acquiring";
      // A lost session is never reused: its lock, if the server still has
      // it, goes when the session closes.
      await dropSession();
      let delayMs = initialBackoffMs;
      for (let attempt = 1; ; attempt += 1) {
        let cause: LockWaitCause;
        let transport: string | null = null;
        try {
          const entry = await sessionForAttempt();
          if (await entry.session.tryLock()) {
            // Through a transaction pooler the lock may sit on another
            // backend than the claim's; refuse rather than run without a
            // writer lock.
            const claim = await within(entry.session.claim());
            if (phaseNow() !== "acquiring") throw new WriterLockError("writer-lock-closed");
            if (!claim.held) throw new WriterLockError("writer-lock-unconfirmed");
            if (entry.ended) throw new SqlError(null);
            phase = "held";
            heldOnce = true;
            scheduleHeartbeat();
            return claim.epoch;
          }
          cause = "held";
        } catch (error) {
          if (phaseNow() !== "acquiring") throw new WriterLockError("writer-lock-closed");
          if (error instanceof WriterLockError || !waitable(error, heldOnce)) {
            await dropSession();
            phase = "idle";
            throw error;
          }
          await dropSession();
          cause = "session-failed";
          transport = (error as SqlError).transport;
        }
        onWait?.(attempt, delayMs, cause, transport);
        await backoff(delayMs);
        if (phaseNow() !== "acquiring") throw new WriterLockError("writer-lock-closed");
        delayMs = Math.min(delayMs * 2, maxBackoffMs);
      }
    },

    get held() {
      return phase === "held" && current !== null && !current.ended;
    },

    async confirm() {
      if (!(await check())) throw new WriterLockError("writer-lock-lost");
    },

    async close() {
      phase = "closed";
      stopHeartbeat();
      wake?.();
      const entry = current;
      current = null;
      if (entry !== null) await entry.session.close();
    },
  };
}
