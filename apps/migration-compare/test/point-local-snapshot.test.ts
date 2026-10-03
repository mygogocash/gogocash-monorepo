import assert from "node:assert/strict";
import { test } from "node:test";

import { SNAPSHOT_ID, exportSnapshot, localSnapshotProvider } from "../src/point/local-snapshot.ts";
import { ComparePointError } from "../src/point/provider.ts";
import type { ComparePoint } from "../src/point/select.ts";
import { SqlError, type PgConnection, type SqlRows } from "../src/sql/session.ts";

const ID = "00000000-0000037C-1";

const POINT: ComparePoint = {
  t0Key: 5n,
  expectedSeq: 2n,
  nextSeq: 3n,
  nextLsnBefore: "0/3000",
  notBeforeUs: 1_000n,
  beforeUs: 9_000n,
  targetUs: 8_000n,
};

interface Recorder {
  /** Every statement and lifecycle call, in order, across all connections. */
  readonly log: string[];
  connects: number;
  connect(): Promise<PgConnection>;
}

/**
 * A fake PgConnection factory. `failOn` lists statement prefixes that throw
 * a SqlError; `rows` answers a statement prefix.
 */
function recorder(options: {
  failOn?: readonly string[];
  failConnect?: boolean;
  failEnd?: boolean;
  rows?: Record<string, Record<string, unknown>[]>;
} = {}): Recorder {
  const log: string[] = [];
  const self: Recorder = {
    log,
    connects: 0,
    async connect() {
      self.connects += 1;
      log.push("connect");
      if (options.failConnect) throw new SqlError(null);
      return fakeConnection(log, options);
    },
  };
  return self;
}

function fakeConnection(
  log: string[],
  options: { failOn?: readonly string[]; failEnd?: boolean; rows?: Record<string, Record<string, unknown>[]> },
): PgConnection {
  return {
    async query<Row extends Record<string, unknown>>(text: string): Promise<SqlRows<Row>> {
      log.push(text);
      if (options.failOn?.some((prefix) => text.startsWith(prefix))) throw new SqlError("22023");
      const key = Object.keys(options.rows ?? {}).find((prefix) => text.startsWith(prefix));
      const rows = (key === undefined ? [] : options.rows![key]!) as Row[];
      return { rows, rowCount: rows.length };
    },
    async end() {
      log.push("end");
      if (options.failEnd) throw new SqlError(null);
    },
  };
}

test("SNAPSHOT_ID matches what pg_export_snapshot returns and nothing looser", () => {
  for (const id of [ID, "00000003-00000002-1", "0000000A-0000FFFF-12"]) assert.match(id, SNAPSHOT_ID);
  for (const id of ["", "00000000-0000037c-1", "0000000-0000037C-1", "00000000-0000037C-", "00000000-0000037C-1 "]) {
    assert.doesNotMatch(id, SNAPSHOT_ID);
  }
});

test("open runs BEGIN READ ONLY then SET TRANSACTION SNAPSHOT, and close runs ROLLBACK then end", async () => {
  const db = recorder();
  const provider = localSnapshotProvider({ connect: () => db.connect(), snapshotId: ID });
  assert.equal(provider.kind, "local-snapshot");
  assert.equal(db.connects, 0, "construction connects nothing");

  const opened = await provider.open(POINT);
  assert.deepEqual(db.log, [
    "connect",
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    `SET TRANSACTION SNAPSHOT '${ID}'`,
  ]);
  assert.equal(opened.label, `local-snapshot:${ID}`);

  await opened.session.query("SELECT 1");
  await opened.close();
  assert.deepEqual(db.log.slice(3), ["SELECT 1", "ROLLBACK", "end"]);
});

test("close is idempotent", async () => {
  const db = recorder();
  const opened = await localSnapshotProvider({ connect: () => db.connect(), snapshotId: ID }).open(POINT);
  await opened.close();
  await opened.close();
  await Promise.all([opened.close(), opened.close()]);
  assert.deepEqual(db.log.filter((entry) => entry === "ROLLBACK" || entry === "end"), ["ROLLBACK", "end"]);
});

test("an invalid snapshot id is refused before any connection", () => {
  for (const snapshotId of ["", "00000000-0000037c-1", "00000000-0000037C-1'; DROP TABLE raw.docs; --"]) {
    const db = recorder();
    assert.throws(
      () => localSnapshotProvider({ connect: () => db.connect(), snapshotId }),
      (error) => {
        assert.ok(error instanceof ComparePointError);
        assert.equal(error.code, "SNAPSHOT_ID_INVALID");
        // The rejected text is never echoed.
        assert.equal(error.message, "SNAPSHOT_ID_INVALID");
        return true;
      },
    );
    assert.equal(db.connects, 0);
    assert.deepEqual(db.log, []);
  }
});

test("a failed open rolls back, ends the session and throws OPEN_FAILED with the cause kept", async () => {
  const db = recorder({ failOn: ["SET TRANSACTION SNAPSHOT"] });
  await assert.rejects(
    localSnapshotProvider({ connect: () => db.connect(), snapshotId: ID }).open(POINT),
    (error) => {
      assert.ok(error instanceof ComparePointError);
      assert.equal(error.code, "OPEN_FAILED");
      assert.ok(error.cause instanceof SqlError);
      assert.equal((error.cause as SqlError).sqlState, "22023");
      return true;
    },
  );
  assert.deepEqual(db.log, [
    "connect",
    "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY",
    `SET TRANSACTION SNAPSHOT '${ID}'`,
    "ROLLBACK",
    "end",
  ]);

  // A failing BEGIN takes the same path.
  const begin = recorder({ failOn: ["BEGIN"] });
  await assert.rejects(
    localSnapshotProvider({ connect: () => begin.connect(), snapshotId: ID }).open(POINT),
    (error) => error instanceof ComparePointError && error.code === "OPEN_FAILED",
  );
  assert.deepEqual(begin.log.slice(-2), ["ROLLBACK", "end"]);

  // A failed ROLLBACK still ends the session, and the open error survives.
  const both = recorder({ failOn: ["SET TRANSACTION SNAPSHOT", "ROLLBACK"] });
  await assert.rejects(
    localSnapshotProvider({ connect: () => both.connect(), snapshotId: ID }).open(POINT),
    (error) => error instanceof ComparePointError && error.code === "OPEN_FAILED",
  );
  assert.equal(both.log.at(-1), "end");
});

test("a failed connect is OPEN_FAILED with nothing to roll back", async () => {
  const db = recorder({ failConnect: true });
  await assert.rejects(
    localSnapshotProvider({ connect: () => db.connect(), snapshotId: ID }).open(POINT),
    (error) => error instanceof ComparePointError && error.code === "OPEN_FAILED" && error.cause instanceof SqlError,
  );
  assert.deepEqual(db.log, ["connect"]);
});

test("a failed close still ends the session and reports CLOSE_FAILED", async () => {
  const db = recorder({ failOn: ["ROLLBACK"] });
  const opened = await localSnapshotProvider({ connect: () => db.connect(), snapshotId: ID }).open(POINT);
  await assert.rejects(opened.close(), (error) => error instanceof ComparePointError && error.code === "CLOSE_FAILED");
  assert.deepEqual(db.log.slice(-2), ["ROLLBACK", "end"]);
});

test("exportSnapshot runs BEGIN, then the export, and release COMMITs once", async () => {
  const db = recorder({ rows: { "SELECT pg_export_snapshot()": [{ id: ID }] } });
  const holder = await db.connect();
  const exported = await exportSnapshot(holder);
  assert.equal(exported.snapshotId, ID);
  assert.deepEqual(db.log, [
    "connect",
    "BEGIN ISOLATION LEVEL REPEATABLE READ",
    "SELECT pg_export_snapshot() AS id",
  ]);
  await exported.release();
  await exported.release();
  assert.deepEqual(db.log.slice(3), ["COMMIT"]);
});

test("exportSnapshot refuses an id that is not a snapshot id and rolls back", async () => {
  const db = recorder({ rows: { "SELECT pg_export_snapshot()": [{ id: "x'; --" }] } });
  await assert.rejects(exportSnapshot(await db.connect()), (error) => {
    assert.ok(error instanceof ComparePointError);
    assert.equal(error.code, "SNAPSHOT_ID_INVALID");
    assert.equal(error.message, "SNAPSHOT_ID_INVALID");
    return true;
  });
  assert.equal(db.log.at(-1), "ROLLBACK");
});
