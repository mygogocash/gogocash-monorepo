// The pg tier of the single-writer guarantee (#3020, #3012): the writer
// suite through main() with the bridge's own lock session (src/sql/pg.ts
// openPgLockSession) on a real postgres:18, and the lock's session rules that
// only a server with real sessions can show. Run only via `npm run test:pg`,
// never in ci.yml.
//
// SYNC_BRIDGE_TEST_PG_URL names a disposable server. Each test creates its
// own database and drops it afterwards (advisory locks belong to one
// database, so tests never see each other's lock). Without the URL the tier
// skips; with SYNC_BRIDGE_REQUIRE_PG=1 a missing URL fails. The URL is never
// printed.
//
// A pg.Pool discards the connection of a failed statement, and with it any
// session state, an advisory lock included: these tests never rely on a pool
// connection keeping session state, and one of them shows the loss. Every
// acquisition claims a writer epoch on sync.checkpoint, so each database gets
// the bridge's schema and an initialised checkpoint first.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { after, test } from "node:test";

import { SqlError } from "../../src/sql/client.ts";
import { createPgSqlClient, openPgLockSession } from "../../src/sql/pg.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { createWriterLock, WRITER_LOCK_KEY, WriterLockError, type LockWaitCause } from "../../src/state/writer-lock.ts";
import { writerSuite, type TestLock } from "../support/writer-suite.ts";

const BASE_URL = process.env.SYNC_BRIDGE_TEST_PG_URL;
const REQUIRED = process.env.SYNC_BRIDGE_REQUIRE_PG === "1";

const FAST = { initialBackoffMs: 20, maxBackoffMs: 200, heartbeatMs: 200, confirmTimeoutMs: 5_000 } as const;

async function waitFor(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await delay(10);
  }
}

if (BASE_URL === undefined || BASE_URL === "") {
  if (REQUIRED) {
    test("pg tier: single writer", () => {
      assert.fail("SYNC_BRIDGE_REQUIRE_PG=1 but SYNC_BRIDGE_TEST_PG_URL is not set.");
    });
  } else {
    test("pg tier: single writer", { skip: "SYNC_BRIDGE_TEST_PG_URL is not set" }, () => {});
  }
} else {
  const admin = createPgSqlClient({
    connectionString: BASE_URL,
    applicationName: "sync-bridge-test-admin",
    max: 1,
  });
  after(() => admin.end());

  /** A fresh database on the test server; `drop` removes it, sessions and all. */
  const freshDatabase = async () => {
    const name = `sync_bridge_t_${randomBytes(6).toString("hex")}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    return {
      url: url.toString(),
      drop: () => admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
    };
  };

  /** A fresh database with the bridge's schema and an initialised checkpoint, as `init` leaves it. */
  const initialisedDatabase = async () => {
    const database = await freshDatabase();
    const sql = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test-init", max: 1 });
    try {
      await applySyncSchema(sql);
      await createCheckpointStore(sql).init({ startAt: { t: 1_700_000_000, i: 1 }, t0: { t: 1_700_000_100, i: 1 } });
    } finally {
      await sql.end();
    }
    return database;
  };

  let sessions = 0;
  /** A writer lock on its own session, named so the test can find (and end) that session. */
  const lockOn = (url: string, options: Parameters<typeof createWriterLock>[1] = FAST) => {
    sessions += 1;
    const applicationName = `sync-bridge-test-lock-${sessions}`;
    return {
      applicationName,
      lock: createWriterLock(() => openPgLockSession({ connectionString: url, applicationName }), options),
    };
  };

  /** pg_terminate_backend of the named session: what a failover or a dropped connection does to it. */
  const terminate = async (applicationName: string) => {
    const { rows } = await admin.query<{ ended: boolean }>(
      "SELECT pg_terminate_backend(pid) AS ended FROM pg_stat_activity WHERE application_name = $1::text",
      [applicationName],
    );
    assert.deepEqual(rows.map((row) => row.ended), [true], "exactly one lock session ended");
  };

  writerSuite(async () => {
    const database = await freshDatabase();
    const sql = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test", max: 4 });
    return {
      sql,
      lock: async (): Promise<TestLock> => {
        const { applicationName, lock } = lockOn(database.url);
        return { lock, kill: () => terminate(applicationName) };
      },
      close: async () => {
        await sql.end();
        await database.drop();
      },
    };
  }, "pg");

  test("pg: a second session cannot take the writer lock while the first holds it; it takes it once that session ends", { timeout: 60_000 }, async () => {
    const database = await initialisedDatabase();
    const first = lockOn(database.url).lock;
    const second = lockOn(database.url).lock;
    try {
      await first.acquire();
      assert.equal(first.held, true);
      let refused = 0;
      let taken = false;
      const acquiring = second.acquire(() => {
        refused += 1;
      }).then(() => {
        taken = true;
      });
      await waitFor(() => refused >= 3, "the second session is refused three times");
      assert.equal(taken, false);
      assert.equal(second.held, false);

      await first.close();
      await acquiring;
      assert.equal(second.held, true);
      await second.confirm();
    } finally {
      await Promise.allSettled([first.close(), second.close()]);
      await database.drop();
    }
  });

  test("pg: pg_locks shows the documented key on the lock's own session", { timeout: 60_000 }, async () => {
    const database = await initialisedDatabase();
    const { applicationName, lock } = lockOn(database.url);
    try {
      await lock.acquire();
      const { rows } = await admin.query<{ classid: string; objid: string; objsubid: number; mode: string; application_name: string }>(
        `SELECT l.classid::text AS classid, l.objid::text AS objid, l.objsubid, l.mode, a.application_name
         FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
         WHERE l.locktype = 'advisory' AND l.granted AND a.datname = $1::text`,
        [new URL(database.url).pathname.slice(1)],
      );
      assert.deepEqual(rows, [
        { classid: "1937337955", objid: "1651663975", objsubid: 1, mode: "ExclusiveLock", application_name: applicationName },
      ]);
      assert.equal((WRITER_LOCK_KEY >> 32n).toString(), rows[0]!.classid);
    } finally {
      await lock.close();
      await database.drop();
    }
  });

  test("pg: a terminated lock session is noticed at once, and its lock is released with it", { timeout: 60_000 }, async () => {
    const database = await initialisedDatabase();
    // A heartbeat far away: the session's own end must be heard.
    const held = lockOn(database.url, { ...FAST, heartbeatMs: 60_000 });
    const next = lockOn(database.url).lock;
    try {
      await held.lock.acquire();
      await terminate(held.applicationName);
      await waitFor(() => !held.lock.held, "the bridge hears its lock session end");
      await assert.rejects(held.lock.confirm(), (error: unknown) => error instanceof WriterLockError && error.code === "writer-lock-lost");
      await next.acquire();
      assert.equal(next.held, true);
    } finally {
      await Promise.allSettled([held.lock.close(), next.close()]);
      await database.drop();
    }
  });

  test("pg: a failed statement on the bridge's pool leaves the writer lock held on its own session", { timeout: 60_000 }, async () => {
    const database = await initialisedDatabase();
    const pool = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test", max: 1 });
    const writer = lockOn(database.url).lock;
    const other = lockOn(database.url).lock;
    try {
      await writer.acquire();
      await assert.rejects(pool.query("SELECT 1 / 0"), (error: unknown) => error instanceof SqlError && error.sqlState === "22012");
      await assert.rejects(
        pool.transaction((tx) => tx.query("SELECT 1 / 0")),
        (error: unknown) => error instanceof SqlError && error.sqlState === "22012",
      );
      await writer.confirm();
      assert.equal(writer.held, true);
      let refused = false;
      const acquiring = other.acquire(() => {
        refused = true;
      });
      await waitFor(() => refused, "another session is still refused");
      // Attached before close(), which rejects acquire() while it runs: an
      // unhandled rejection would fail the test.
      const closed = assert.rejects(acquiring, (error: unknown) => error instanceof WriterLockError && error.code === "writer-lock-closed");
      await other.close();
      await closed;
    } finally {
      await Promise.allSettled([writer.close(), other.close(), pool.end()]);
      await database.drop();
    }
  });

  test("pg: a lock taken through a pool connection is lost with that connection's first failed statement", { timeout: 60_000 }, async () => {
    // Why the lock has its own session: node-postgres's pool discards the
    // connection of a failed statement, and the server releases the
    // connection's session-level locks as it ends.
    const database = await initialisedDatabase();
    const pool = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test", max: 1 });
    const other = lockOn(database.url).lock;
    try {
      const { rows } = await pool.query<{ locked: boolean }>("SELECT pg_try_advisory_lock($1::bigint) AS locked", [WRITER_LOCK_KEY]);
      assert.equal(rows[0]!.locked, true);
      let refused = false;
      const acquiring = other.acquire(() => {
        refused = true;
      });
      await waitFor(() => refused, "the pool connection holds it");
      await assert.rejects(pool.query("SELECT 1 / 0"), (error: unknown) => error instanceof SqlError && error.sqlState === "22012");
      await acquiring;
      assert.equal(other.held, true, "the lock went with the discarded connection");
    } finally {
      await Promise.allSettled([other.close(), pool.end()]);
      await database.drop();
    }
  });

  test("pg: each acquisition claims the next writer epoch, and a claim waits for an apply transaction's row lock until lock_timeout, then retries", { timeout: 60_000 }, async () => {
    const database = await initialisedDatabase();
    const pool = createPgSqlClient({ connectionString: database.url, applicationName: "sync-bridge-test", max: 2 });
    const first = lockOn(database.url).lock;
    // A confirm timeout above the session's 5 s lock_timeout, so the server cuts the claim short first.
    const second = lockOn(database.url, { ...FAST, confirmTimeoutMs: 15_000 }).lock;
    try {
      assert.equal(await first.acquire(), 1n);
      await first.close();
      // An apply transaction of the old epoch holds the checkpoint row (its place read).
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let locked: () => void = () => undefined;
      const rowLocked = new Promise<void>((resolve) => {
        locked = resolve;
      });
      const holding = pool.transaction(async (tx) => {
        await tx.query("SELECT 1 FROM sync.checkpoint WHERE id = 1 FOR UPDATE");
        locked();
        await gate;
      });
      await rowLocked;
      const causes: LockWaitCause[] = [];
      let epoch: bigint | null | undefined;
      const acquiring = second.acquire((_attempt, _next, cause) => causes.push(cause)).then((value) => {
        epoch = value;
      });
      await waitFor(() => causes.includes("session-failed"), "the server cuts the waiting claim short (55P03)", 20_000);
      assert.equal(epoch, undefined, "no epoch while the row is locked");
      release();
      await holding;
      await acquiring;
      assert.equal(epoch, 2n);
      const { rows } = await pool.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1");
      assert.equal(rows[0]!.writer_epoch, 2n, "the cut-short claim rolled back; only the retry counted");
    } finally {
      await Promise.allSettled([first.close(), second.close(), pool.end()]);
      await database.drop();
    }
  });

}
