// The single-writer lock's rules (src/state/writer-lock.ts; #3020, #3012):
// the statements on PGlite, and the waiting, confirmation and loss rules over
// an in-memory lock table (test/support/lock-server.ts). The same rules on a
// real server, with two sessions, are in test/pg/single-writer.pg.test.ts.

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { inspect } from "node:util";

import { PGlite } from "@electric-sql/pglite";

import { SqlError, sqlErrorOf, type SqlClient } from "../src/sql/client.ts";
import { openPgLockSession } from "../src/sql/pg.ts";
import { applySyncSchema, createCheckpointStore } from "../src/state/store.ts";
import {
  createWriterLock,
  LOCK_OWNER_SETTING,
  openSqlLockSession,
  WRITER_LOCK_KEY,
  WriterLockError,
  type LockSession,
  type LockWaitCause,
} from "../src/state/writer-lock.ts";
import { LockServer, type FakeLockSession } from "./support/lock-server.ts";
import { pgliteSqlClient } from "./support/pglite.ts";
import { refusedPort, selfSignedPgEndpoint } from "./support/tls-endpoint.ts";

const FAST = { initialBackoffMs: 5, maxBackoffMs: 20, heartbeatMs: 20, confirmTimeoutMs: 200 } as const;

const isLockError = (code: string) => (error: unknown) => {
  assert.ok(error instanceof WriterLockError, `expected a WriterLockError, got ${String(error)}`);
  assert.equal(error.code, code);
  assert.equal(error.message, code);
  return true;
};

async function waitFor(condition: () => boolean, what: string, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) assert.fail(`timed out: ${what}`);
    await delay(2);
  }
}

test("the key is the documented one: ASCII syncbrdg, shown in pg_locks as classid 1937337955, objid 1651663975", () => {
  assert.equal(WRITER_LOCK_KEY, 8_320_803_159_676_183_655n);
  assert.equal(Buffer.from(WRITER_LOCK_KEY.toString(16), "hex").toString("ascii"), "syncbrdg");
  assert.equal(WRITER_LOCK_KEY >> 32n, 1_937_337_955n);
  assert.equal(WRITER_LOCK_KEY & 0xffff_ffffn, 1_651_663_975n);
  assert.ok(WRITER_LOCK_KEY < 2n ** 63n, "a positive int8");
});

/** A lifecycle for a session over PGlite's one session, which outlives every lock. */
const PGLITE_LIFECYCLE = { ended: new Promise<void>(() => undefined), close: async () => undefined };

/** Another backend's view of the session (a transaction pooler moved the next statement). */
const otherOwner = (db: PGlite) => db.query(`SELECT set_config('${LOCK_OWNER_SETTING}', 'another-backend', false)`);

async function initialised(db: PGlite): Promise<SqlClient> {
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt: { t: 1_700_000_000, i: 1 }, t0: { t: 1_700_000_100, i: 1 } });
  return sql;
}

const epochOf = async (sql: SqlClient) =>
  (await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1")).rows[0]!.writer_epoch;

test("the lock statements on a real Postgres engine (PGlite): not held, then taken, then shown on this session with its owner marker", async () => {
  const db = new PGlite();
  try {
    const session = await openSqlLockSession(pgliteSqlClient(db), PGLITE_LIFECYCLE);
    assert.equal(await session.holds(), false, "nothing holds it on a fresh database");
    assert.equal(await session.tryLock(), true);
    assert.equal(await session.holds(), true);
    const { rows } = await db.query<{ classid: number; objid: number; objsubid: number; granted: boolean }>(
      "SELECT classid::bigint::int8 AS classid, objid::bigint::int8 AS objid, objsubid, granted FROM pg_locks WHERE locktype = 'advisory'",
    );
    assert.deepEqual(
      rows.map((row) => [String(row.classid), String(row.objid), row.objsubid, row.granted]),
      [["1937337955", "1651663975", 1, true]],
    );
    // The owner marker is a random UUID set on this session at open.
    const marker = await db.query<{ owner: string }>(`SELECT current_setting('${LOCK_OWNER_SETTING}') AS owner`);
    assert.match(marker.rows[0]!.owner, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    // Another backend's marker, with the lock still granted: not this session's lock.
    await otherOwner(db);
    assert.equal(await session.holds(), false, "a changed owner marker reads as not held");
    // Another key on the same session is not this lock either.
    const fresh = await openSqlLockSession(pgliteSqlClient(db), PGLITE_LIFECYCLE);
    assert.equal(await fresh.holds(), true);
    await db.query("SELECT pg_advisory_unlock_all()");
    await db.query("SELECT pg_advisory_lock(42)");
    assert.equal(await fresh.holds(), false);
  } finally {
    await db.close();
  }
});

test("claim confirms the lock and the owner marker and increments the writer epoch in one statement (PGlite)", async () => {
  const db = new PGlite();
  try {
    const sql = pgliteSqlClient(db);
    await applySyncSchema(sql);
    const session = await openSqlLockSession(sql, PGLITE_LIFECYCLE);
    assert.equal(await session.tryLock(), true);
    assert.deepEqual(await session.claim(), { held: true, epoch: null }, "no checkpoint row before init: nothing to claim");
    await createCheckpointStore(sql).init({ startAt: { t: 1_700_000_000, i: 1 }, t0: { t: 1_700_000_100, i: 1 } });
    assert.equal(await epochOf(sql), 0n, "a new checkpoint starts at epoch 0");
    assert.deepEqual(await session.claim(), { held: true, epoch: 1n });
    assert.deepEqual(await session.claim(), { held: true, epoch: 2n });
    // Another backend's marker: refused, and the epoch does not move.
    await otherOwner(db);
    assert.deepEqual(await session.claim(), { held: false, epoch: null });
    assert.equal(await epochOf(sql), 2n);
    // No lock at all: refused too.
    const other = await openSqlLockSession(sql, PGLITE_LIFECYCLE);
    await db.query("SELECT pg_advisory_unlock_all()");
    assert.deepEqual(await other.claim(), { held: false, epoch: null });
    assert.equal(await epochOf(sql), 2n);
  } finally {
    await db.close();
  }
});

test("acquire resolves with the epoch it claimed; every acquisition claims a new one (PGlite)", async () => {
  const db = new PGlite();
  try {
    const sql = await initialised(db);
    const first = createWriterLock(() => openSqlLockSession(sql, PGLITE_LIFECYCLE), FAST);
    assert.equal(await first.acquire(), 1n);
    assert.equal(first.held, true);
    await first.close();
    const second = createWriterLock(() => openSqlLockSession(sql, PGLITE_LIFECYCLE), FAST);
    assert.equal(await second.acquire(), 2n);
    assert.equal(await epochOf(sql), 2n);
    await second.close();
  } finally {
    await db.close();
  }
});

test("an owner marker that changed before the claim (another backend) is refused writer-lock-unconfirmed and claims no epoch (PGlite)", async () => {
  const db = new PGlite();
  try {
    const sql = await initialised(db);
    const lock = createWriterLock(async () => {
      const session = await openSqlLockSession(sql, PGLITE_LIFECYCLE);
      await otherOwner(db);
      return session;
    }, FAST);
    await assert.rejects(lock.acquire(), isLockError("writer-lock-unconfirmed"));
    assert.equal(lock.held, false);
    assert.equal(await epochOf(sql), 0n);
    await lock.close();
  } finally {
    await db.close();
  }
});

test("an owner marker that changes while the lock is held is a lost lock: the heartbeat notices (PGlite)", async () => {
  const db = new PGlite();
  try {
    const sql = await initialised(db);
    const lock = createWriterLock(() => openSqlLockSession(sql, PGLITE_LIFECYCLE), FAST);
    await lock.acquire();
    await otherOwner(db);
    await waitFor(() => !lock.held, "the heartbeat notices the changed marker");
    await assert.rejects(lock.confirm(), isLockError("writer-lock-lost"));
    await lock.close();
  } finally {
    await db.close();
  }
});

test("a free lock is taken at once and confirmed; close() ends the session and releases it", async () => {
  const server = new LockServer();
  let session: FakeLockSession | null = null;
  const lock = createWriterLock(async () => (session = server.open()), FAST);
  assert.equal(lock.held, false);
  const waits: number[] = [];
  assert.equal(await lock.acquire((attempt) => waits.push(attempt)), 1n, "the claimed epoch");
  assert.deepEqual(waits, []);
  assert.equal(lock.held, true);
  await lock.confirm();
  assert.equal(server.holder, session);
  await lock.close();
  assert.equal(lock.held, false);
  assert.equal(server.holder, null);
  assert.equal(session!.isEnded, true);
  await assert.rejects(lock.acquire(), isLockError("writer-lock-closed"));
});

test("a second lock waits with doubling backoff while the first is held, and takes it once the first session ends", async () => {
  const server = new LockServer();
  const first = createWriterLock(async () => server.open(), FAST);
  await first.acquire();
  let second: FakeLockSession | null = null;
  const lock = createWriterLock(async () => (second = server.open()), FAST);
  const waits: Array<[number, LockWaitCause]> = [];
  let taken = false;
  const acquiring = lock.acquire((attempt, _next, cause) => waits.push([attempt, cause])).then((epoch) => {
    taken = true;
    return epoch;
  });
  await waitFor(() => waits.length >= 4, "four refused attempts");
  assert.equal(taken, false);
  assert.equal(lock.held, false);
  assert.deepEqual(waits.slice(0, 4), [
    [1, "held"],
    [2, "held"],
    [3, "held"],
    [4, "held"],
  ]);
  assert.equal(second!.tries, waits.length, "the waiting session is kept between attempts");

  await first.close();
  assert.equal(await acquiring, 2n, "the second holder claims the next epoch");
  assert.equal(lock.held, true);
  assert.equal(server.holder, second);
  await lock.close();
});

test("the backoff doubles from the first wait up to its cap", async () => {
  const server = new LockServer();
  await createWriterLock(async () => server.open(), FAST).acquire();
  const waits: Array<[number, number]> = [];
  const lock = createWriterLock(async () => server.open(), { ...FAST, initialBackoffMs: 2, maxBackoffMs: 8 });
  const acquiring = lock.acquire((attempt, nextInMs) => waits.push([attempt, nextInMs]));
  await waitFor(() => waits.length >= 6, "six refused attempts");
  // The handler is attached before close(): close() rejects acquire() while
  // it runs, and an unhandled rejection fails the test.
  const closed = assert.rejects(acquiring, isLockError("writer-lock-closed"));
  await lock.close();
  await closed;
  assert.deepEqual(waits.slice(0, 6), [
    [1, 2],
    [2, 4],
    [3, 8],
    [4, 8],
    [5, 8],
    [6, 8],
  ]);
});

test("close() while waiting ends the wait (writer-lock-closed) and the waiting session", async () => {
  const server = new LockServer();
  await createWriterLock(async () => server.open(), FAST).acquire();
  let waiting: FakeLockSession | null = null;
  const lock = createWriterLock(async () => (waiting = server.open()), { ...FAST, initialBackoffMs: 60_000 });
  let waited = false;
  const acquiring = lock.acquire(() => {
    waited = true;
  });
  await waitFor(() => waited, "one refused attempt");
  // The handler is attached before close(): close() rejects acquire() while
  // it runs, and an unhandled rejection fails the test.
  const closed = assert.rejects(acquiring, isLockError("writer-lock-closed"));
  await lock.close();
  await closed;
  assert.equal(waiting!.isEnded, true);
  assert.equal(lock.held, false);
});

test("a session that ends after the lock was taken is lost at once: held is false and confirm() rejects", async () => {
  const server = new LockServer();
  let session: FakeLockSession | null = null;
  const lock = createWriterLock(async () => (session = server.open()), { ...FAST, heartbeatMs: 60_000 });
  await lock.acquire();
  session!.kill();
  await delay(0);
  assert.equal(lock.held, false, "no heartbeat needed: the session's end is heard");
  await assert.rejects(lock.confirm(), isLockError("writer-lock-lost"));
  // The lock went with the session: another process takes it at once.
  const next = createWriterLock(async () => server.open(), FAST);
  await next.acquire();
  assert.equal(next.held, true);
  await next.close();
  await lock.close();
});

test("the heartbeat marks the lock lost when a confirmation fails, or does not answer in time", async () => {
  for (const fault of ["holdsFails", "holdsHangs"] as const) {
    const server = new LockServer();
    let session: FakeLockSession | null = null;
    const lock = createWriterLock(async () => (session = server.open()), FAST);
    await lock.acquire();
    assert.equal(lock.held, true);
    session![fault] = true;
    await waitFor(() => !lock.held, `${fault}: the heartbeat notices`);
    await assert.rejects(lock.confirm(), isLockError("writer-lock-lost"));
    await lock.close();
  }
});

test("a lock granted but not shown on its own session (a transaction pooler) is refused: writer-lock-unconfirmed", async () => {
  const server = new LockServer();
  const lock = createWriterLock(async () => {
    const session = server.open();
    session.pooled = true;
    return session;
  }, FAST);
  await assert.rejects(lock.acquire(), isLockError("writer-lock-unconfirmed"));
  assert.equal(lock.held, false);
  await lock.close();
});

test("a session that cannot be opened, or fails while waiting, is waited out like a held lock: a new session is opened after the backoff (#3020, #3012)", async () => {
  // A PlanetScale failover, resize or upgrade ends every direct connection,
  // and the new primary refuses connections for a while: no Railway restart
  // is spent on that.
  const server = new LockServer();
  server.openFailures.push(new SqlError(null), new SqlError("57P03"), new SqlError("08006"));
  const causes: LockWaitCause[] = [];
  const lock = createWriterLock(async () => server.open(), FAST);
  assert.equal(await lock.acquire((_attempt, _next, cause) => causes.push(cause)), 1n);
  assert.deepEqual(causes, ["session-failed", "session-failed", "session-failed"]);
  assert.equal(lock.held, true);
  await lock.close();

  // A waiting session that is dropped is closed and replaced.
  await createWriterLock(async () => server.open(), FAST).acquire();
  const holder = server.holder!;
  const opened: FakeLockSession[] = [];
  const dropped = createWriterLock(async () => {
    const session = server.open();
    opened.push(session);
    return session;
  }, FAST);
  const waits: LockWaitCause[] = [];
  const acquiring = dropped.acquire((_attempt, _next, cause) => {
    waits.push(cause);
    if (waits.length === 1) opened[0]!.kill();
  });
  await waitFor(() => waits.length >= 3, "the dropped session is replaced and the wait goes on");
  assert.deepEqual(waits.slice(0, 3), ["held", "session-failed", "held"]);
  assert.ok(opened.length >= 2 && opened[0]!.isEnded && !opened[1]!.isEnded);
  holder.kill();
  assert.equal(await acquiring, 3n);
  assert.equal(server.holder, opened[1]);
  await dropped.close();

  // A claim that fails on a transient error (a lock wait the server cut short) is retried too.
  const busy = new LockServer();
  const first = busy.open();
  first.claimFails = new SqlError("55P03");
  let next = 0;
  const retried = createWriterLock(async () => (next++ === 0 ? first : busy.open()), FAST);
  assert.equal(await retried.acquire(), 1n);
  assert.equal(first.isEnded, true, "the session whose claim failed was closed, releasing its lock");
  await retried.close();
});

test("a failure no wait can fix rejects acquire() with its SqlError: authentication, a missing database, a missing table or column, a missing privilege", async () => {
  for (const state of ["28P01", "28000", "3D000"]) {
    const server = new LockServer();
    server.openFailures.push(new SqlError(state));
    const lock = createWriterLock(async () => server.open(), FAST);
    await assert.rejects(lock.acquire(), (error: unknown) => error instanceof SqlError && error.sqlState === state, state);
    assert.equal(lock.held, false);
    await lock.close();
  }
  for (const state of ["42P01", "42703", "42501"]) {
    const server = new LockServer();
    let session: FakeLockSession | null = null;
    const lock = createWriterLock(async () => {
      session = server.open();
      session.claimFails = new SqlError(state);
      return session;
    }, FAST);
    await assert.rejects(lock.acquire(), (error: unknown) => error instanceof SqlError && error.sqlState === state, state);
    assert.equal(lock.held, false);
    assert.equal(session!.isEnded, true, `${state}: the session is closed, so its lock is released`);
    assert.equal(server.holder, null);
    await lock.close();
  }
});

// ---------------------------------------------------------------- transport failures (#3020)

/** A host that must never leave the adapter: Node puts it in the message and in hostname, address and host. */
const SECRET_HOST = "sentinel-host.internal";

/** A transport failure as Node reports it: a code, with a message and fields that name the host. */
const transportError = (code: string) =>
  Object.assign(new Error(`${code} ${SECRET_HOST}:5432`), {
    code,
    errno: -1,
    syscall: "connect",
    hostname: SECRET_HOST,
    address: SECRET_HOST,
    host: SECRET_HOST,
  });

const renderings = (error: unknown) => [
  String(error),
  String((error as Error).stack),
  JSON.stringify(error),
  inspect(error, { depth: 5 }),
];

test("a lock session failure no wait can fix rejects acquire() at once: a TLS certificate that fails verification, a host name that does not resolve (#3020)", async () => {
  for (const code of [
    "DEPTH_ZERO_SELF_SIGNED_CERT",
    "SELF_SIGNED_CERT_IN_CHAIN",
    "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "CERT_HAS_EXPIRED",
    "ERR_TLS_CERT_ALTNAME_INVALID",
    "ENOTFOUND",
  ]) {
    const server = new LockServer();
    let opens = 0;
    const waits: number[] = [];
    // Three failures, then a session: a lock that waited it out would take
    // the lock on the fourth attempt instead of rejecting.
    const lock = createWriterLock(async () => {
      opens += 1;
      if (opens <= 3) throw sqlErrorOf(transportError(code));
      return server.open();
    }, FAST);
    let thrown: unknown;
    await assert.rejects(
      lock.acquire((attempt) => waits.push(attempt)),
      (error: unknown) => {
        thrown = error;
        return error instanceof SqlError && error.sqlState === null && error.transport === code;
      },
      code,
    );
    assert.equal(opens, 1, `${code}: one attempt, no wait`);
    assert.deepEqual(waits, [], code);
    assert.equal(lock.held, false);
    assert.equal(server.holder, null);
    for (const text of renderings(thrown)) assert.ok(!text.includes(SECRET_HOST), `${code}: the host never leaves the adapter`);
    await lock.close();
  }
});

test("a refused, timed-out or reset lock session is still waited out, and each wait carries its transport code (#3020)", async () => {
  // A failover, resize, upgrade or restart refuses, times out or resets
  // connections for a while; the code reaches onWait so run can print it.
  const server = new LockServer();
  server.openFailures.push(
    sqlErrorOf(transportError("ECONNREFUSED")),
    sqlErrorOf(transportError("ETIMEDOUT")),
    sqlErrorOf(transportError("ECONNRESET")),
    new SqlError(null),
  );
  const heard: Array<[LockWaitCause, string | null]> = [];
  const lock = createWriterLock(async () => server.open(), FAST);
  assert.equal(await lock.acquire((_attempt, _next, cause, transport) => heard.push([cause, transport])), 1n);
  assert.deepEqual(heard, [
    ["session-failed", "ECONNREFUSED"],
    ["session-failed", "ETIMEDOUT"],
    ["session-failed", "ECONNRESET"],
    ["session-failed", null],
  ]);

  // A held lock is no transport failure.
  const second = createWriterLock(async () => server.open(), FAST);
  const waits: Array<[LockWaitCause, string | null]> = [];
  const acquiring = second.acquire((_attempt, _next, cause, transport) => {
    waits.push([cause, transport]);
    if (waits.length === 1) server.holder!.kill();
  });
  assert.equal(await acquiring, 2n);
  assert.deepEqual(waits, [["held", null]]);
  await lock.close();
  await second.close();
});

test("the real lock session: a self-signed certificate under sslmode=verify-full rejects acquire() after one connection, value-free (#3020)", async () => {
  const endpoint = await selfSignedPgEndpoint();
  const [PASSWORD, USER, DATABASE] = ["SENTINELpassword7c1e", "sentineluser", "sentineldb"];
  const waits: Array<[LockWaitCause, string | null]> = [];
  const lock = createWriterLock(
    () =>
      openPgLockSession({
        connectionString: `postgres://${USER}:${PASSWORD}@127.0.0.1:${endpoint.port}/${DATABASE}?sslmode=verify-full`,
        applicationName: "sync-bridge-test",
      }),
    FAST,
  );
  try {
    let thrown: unknown;
    await assert.rejects(
      lock.acquire((_attempt, _next, cause, transport) => {
        waits.push([cause, transport]);
        // A lock that waits this out would loop; stop it after a few attempts.
        if (waits.length >= 3) void lock.close();
      }),
      (error: unknown) => {
        thrown = error;
        return error instanceof SqlError && error.sqlState === null && error.transport === "DEPTH_ZERO_SELF_SIGNED_CERT";
      },
    );
    assert.deepEqual(waits, []);
    assert.equal(endpoint.connections(), 1);
    for (const text of renderings(thrown)) {
      for (const secret of [PASSWORD, USER, DATABASE, "127.0.0.1", String(endpoint.port)]) {
        assert.ok(!text.includes(secret), "the lock session's error leaks the connection string");
      }
    }
  } finally {
    await lock.close();
    await endpoint.close();
  }
});

test("the real lock session: a refused connection is waited out, and each wait carries ECONNREFUSED (#3020)", async () => {
  const port = await refusedPort();
  const heard: Array<[LockWaitCause, string | null]> = [];
  const lock = createWriterLock(
    () =>
      openPgLockSession({
        connectionString: `postgres://sentineluser:SENTINELpassword7c1e@127.0.0.1:${port}/sentineldb?sslmode=verify-full`,
        applicationName: "sync-bridge-test",
      }),
    FAST,
  );
  await assert.rejects(
    lock.acquire((_attempt, _next, cause, transport) => {
      heard.push([cause, transport]);
      if (heard.length >= 2) void lock.close();
    }),
    isLockError("writer-lock-closed"),
  );
  assert.deepEqual(heard, [
    ["session-failed", "ECONNREFUSED"],
    ["session-failed", "ECONNREFUSED"],
  ]);
});

test("a lost lock is taken again in process: acquire() after the loss opens a new session, waits while another holds it, and claims a new epoch", async () => {
  const server = new LockServer();
  const opened: FakeLockSession[] = [];
  const lock = createWriterLock(async () => {
    const session = server.open();
    opened.push(session);
    return session;
  }, FAST);
  assert.equal(await lock.acquire(), 1n);
  opened[0]!.kill();
  await delay(0);
  assert.equal(lock.held, false);

  // Another process took it in between.
  const other = createWriterLock(async () => server.open(), FAST);
  assert.equal(await other.acquire(), 2n);
  const waits: LockWaitCause[] = [];
  const again = lock.acquire((_attempt, _next, cause) => waits.push(cause));
  await waitFor(() => waits.length >= 2, "the re-take waits for the other holder");
  assert.equal(lock.held, false);
  assert.deepEqual([...new Set(waits)], ["held"]);
  await other.close();
  assert.equal(await again, 3n);
  assert.equal(lock.held, true);
  assert.equal(opened.length, 2, "a new session, never the ended one");
  assert.equal(server.holder, opened[1]);
  await lock.confirm();
  await lock.close();
});

test("after this process held the lock, ENOTFOUND on a re-take is waited out: the name resolved before, so it is a resolver outage, not a typo; a certificate failure still rejects (#3020)", async () => {
  const server = new LockServer();
  const opened: FakeLockSession[] = [];
  const lock = createWriterLock(async () => {
    const session = server.open();
    opened.push(session);
    return session;
  }, FAST);
  assert.equal(await lock.acquire(), 1n);
  opened[0]!.kill();
  await delay(0);
  assert.equal(lock.held, false);

  server.openFailures.push(sqlErrorOf(transportError("ENOTFOUND")), sqlErrorOf(transportError("ENOTFOUND")));
  const heard: Array<[LockWaitCause, string | null]> = [];
  assert.equal(await lock.acquire((_attempt, _next, cause, transport) => heard.push([cause, transport])), 2n);
  assert.deepEqual(heard, [
    ["session-failed", "ENOTFOUND"],
    ["session-failed", "ENOTFOUND"],
  ]);
  assert.equal(lock.held, true);

  // Waiting does not change a certificate: still no wait on a re-take.
  opened[1]!.kill();
  await delay(0);
  server.openFailures.push(sqlErrorOf(transportError("DEPTH_ZERO_SELF_SIGNED_CERT")));
  const waits: number[] = [];
  await assert.rejects(
    lock.acquire((attempt) => waits.push(attempt)),
    (error: unknown) => error instanceof SqlError && error.transport === "DEPTH_ZERO_SELF_SIGNED_CERT",
  );
  assert.deepEqual(waits, []);
  assert.equal(lock.held, false);
  await lock.close();
});

test("acquire() from a held lock gives it up first: the session closes, and a new one claims the next epoch; a second acquire() at once is refused", async () => {
  const server = new LockServer();
  const opened: FakeLockSession[] = [];
  const lock = createWriterLock(async () => {
    const session = server.open();
    opened.push(session);
    return session;
  }, FAST);
  assert.equal(await lock.acquire(), 1n);
  const again = lock.acquire();
  await assert.rejects(lock.acquire(), /runs once at a time/);
  assert.equal(await again, 2n);
  assert.equal(opened[0]!.isEnded, true);
  assert.equal(server.holder, opened[1]);
  assert.equal(lock.held, true);
  await lock.close();
});

test("a confirmation still running on a lost session never marks the re-taken lock lost", async () => {
  const server = new LockServer();
  const opened: FakeLockSession[] = [];
  const lock = createWriterLock(async () => {
    const session = server.open();
    opened.push(session);
    return session;
  }, { ...FAST, heartbeatMs: 10, confirmTimeoutMs: 150 });
  await lock.acquire();
  opened[0]!.holdsHangs = true;
  await waitFor(() => opened[0]!.holdsCalls >= 1, "a heartbeat confirmation is in flight");
  opened[0]!.kill();
  await delay(0);
  assert.equal(lock.held, false);
  await lock.acquire();
  // The first session's confirmation times out after the re-take.
  await delay(300);
  assert.equal(lock.held, true, "the re-taken lock is still held");
  await lock.confirm();
  await lock.close();
});

test("a session from open() is closed when close() ran while it was opening", async () => {
  let release: (session: LockSession) => void = () => undefined;
  const server = new LockServer();
  const session = server.open();
  const lock = createWriterLock(
    () =>
      new Promise<LockSession>((resolve) => {
        release = resolve;
      }),
    FAST,
  );
  const acquiring = lock.acquire();
  const closed = assert.rejects(acquiring, isLockError("writer-lock-closed"));
  await lock.close();
  release(session);
  await closed;
  assert.equal(session.isEnded, true);
  assert.equal(server.holder, null);
});
