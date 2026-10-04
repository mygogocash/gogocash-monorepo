// The single-writer lock's rules (src/state/writer-lock.ts; #3020, #3012):
// the statements on PGlite, and the waiting, confirmation and loss rules over
// an in-memory lock table (test/support/lock-server.ts). The same rules on a
// real server, with two sessions, are in test/pg/single-writer.pg.test.ts.

import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { SqlError } from "../src/sql/client.ts";
import {
  createWriterLock,
  sqlLockSession,
  WRITER_LOCK_KEY,
  WriterLockError,
  type LockSession,
} from "../src/state/writer-lock.ts";
import { LockServer, type FakeLockSession } from "./support/lock-server.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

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

test("the lock statements on a real Postgres engine (PGlite): not held, then taken, then shown on this session", async () => {
  const db = new PGlite();
  try {
    const session = sqlLockSession(pgliteSqlClient(db), { ended: new Promise(() => undefined), close: async () => undefined });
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
    // Another key on the same session is not this lock.
    await db.query("SELECT pg_advisory_unlock_all()");
    await db.query("SELECT pg_advisory_lock(42)");
    assert.equal(await session.holds(), false);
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
  await lock.acquire((attempt) => waits.push(attempt));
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
  const waits: number[] = [];
  let taken = false;
  const acquiring = lock.acquire((attempt) => waits.push(attempt)).then(() => {
    taken = true;
  });
  await waitFor(() => waits.length >= 4, "four refused attempts");
  assert.equal(taken, false);
  assert.equal(lock.held, false);
  assert.deepEqual(waits.slice(0, 4), [1, 2, 3, 4]);

  await first.close();
  await acquiring;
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
  await lock.close();
  await assert.rejects(acquiring, isLockError("writer-lock-closed"));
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
  await lock.close();
  await assert.rejects(acquiring, isLockError("writer-lock-closed"));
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

test("a session that cannot be opened, or fails while waiting, rejects acquire() with its SqlError", async () => {
  const refused = createWriterLock(async () => {
    throw new SqlError("28P01");
  }, FAST);
  await assert.rejects(refused.acquire(), (error: unknown) => error instanceof SqlError && error.sqlState === "28P01");
  assert.equal(refused.held, false);

  const server = new LockServer();
  await createWriterLock(async () => server.open(), FAST).acquire();
  let waiting: FakeLockSession | null = null;
  const dropped = createWriterLock(async () => (waiting = server.open()), FAST);
  let failure: unknown;
  const acquiring = dropped.acquire(() => waiting!.kill()).catch((error: unknown) => {
    failure = error;
  });
  await acquiring;
  assert.ok(failure instanceof SqlError && failure.sqlState === null);
  assert.equal(dropped.held, false);
  await dropped.close();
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
  await lock.close();
  release(session);
  await assert.rejects(acquiring, isLockError("writer-lock-closed"));
  assert.equal(session.isEnded, true);
  assert.equal(server.holder, null);
});
