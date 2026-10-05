// The in-window delta verify (#3011, #3017) on PGlite with a synthetic
// stand-in for the fenced, read-only Mongo. Nothing here is real data.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, beforeEach, test } from "node:test";

import {
  compareTs,
  type OplogTs,
} from "../../../packages/data-model/src/archive/index.ts";
import { doubleBits } from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { keyHex } from "../src/compare/key.ts";
import { sqlTargetReader } from "../src/compare/target.ts";
import {
  DeltaInputError,
  runDeltaVerify,
  type DeltaOptions,
  type DeltaRun,
  type LiveChange,
  type LiveSource,
} from "../src/delta/run-delta.ts";
import { sqlChangedRowsReader } from "../src/delta/target.ts";
import type { SqlParam, SqlQueryable } from "../src/sql/session.ts";
import {
  clusterTimeOf,
  doc,
  int32,
  keyOf,
  objectId,
  seedRawDocs,
  str,
  sub,
  type SeedRow,
} from "./support/archives.ts";
import { applySyncSchema, pgliteConnection } from "./support/pglite.ts";

const CODE_CONTRACTS = fileURLToPath(
  new URL("../../../packages/db/contracts/code/", import.meta.url),
);
const HMAC_ID = /^hmac:[0-9a-f]{64}$/;
/** The T-60 barrier's clusterTime and the in-window (T+15) barrier's. */
const SINCE: OplogTs = { t: 1000, i: 1 };
const UNTIL: OplogTs = { t: 4600, i: 1 };
const RAW_DOCS_READ = "SELECT id, doc FROM raw.docs WHERE ns";
/** The bridge's schema: its sync.delete_log DDL is applied as written. */
const BRIDGE_SCHEMA = new URL(
  "../../sync-bridge/src/state/sync-schema.sql",
  import.meta.url,
);

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x60, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const user = (n: number, version = 0) =>
  doc(objectId("_id", oid(n)), str("name", `user-${n}`), int32("v", version));
const order = (n: number) => doc(int32("_id", n), int32("total", n * 10));

const row = (ns: string, d: Uint8Array, t = 900, i = 1): SeedRow => ({
  ns,
  doc: d,
  clusterTime: clusterTimeOf(t, i),
});
/** One delete the bridge applied and logged: the key of `d` at (t, i). */
interface LoggedDelete {
  readonly ns: string;
  readonly key: Uint8Array;
  readonly clusterTime: bigint;
}
const deleted = (ns: string, d: Uint8Array, t: number, i = 1): LoggedDelete => ({
  ns,
  key: keyOf(d),
  clusterTime: clusterTimeOf(t, i),
});
const write = (t: number, ns: string, d: Uint8Array): LiveChange => ({
  kind: "document",
  clusterTime: { t, i: 1 },
  ns,
  key: keyOf(d),
});

interface LiveDouble extends LiveSource {
  /** Every key documents() was asked for, as `<ns> <keyHex>`. */
  readonly asked: string[];
  /** Every documents() call's key count. */
  readonly calls: number[];
  /** The `since` of every changesAfter() read. */
  readonly reads: OplogTs[];
}

/**
 * The fenced Mongo: `docs` per namespace and the change history. `onDocuments`
 * runs before each documents() answer, so a test can move a store mid-run.
 */
function liveDouble(
  docs: Readonly<Record<string, readonly Uint8Array[]>>,
  changes: LiveChange[],
  onDocuments: () => Promise<void> = async () => {},
): LiveDouble {
  const byNs = new Map(
    Object.entries(docs).map(([ns, list]) => [
      ns,
      new Map(list.map((d) => [keyHex(keyOf(d)), d])),
    ]),
  );
  const asked: string[] = [];
  const calls: number[] = [];
  const reads: OplogTs[] = [];
  return {
    asked,
    calls,
    reads,
    async *changesAfter(_database, since) {
      reads.push(since);
      for (const change of [...changes]) {
        if (compareTs(change.clusterTime, since) > 0) yield change;
      }
    },
    async documents(ns, keys) {
      await onDocuments();
      calls.push(keys.length);
      const found = new Map<string, Uint8Array>();
      for (const key of keys) {
        const hex = keyHex(key);
        asked.push(`${ns} ${hex}`);
        const d = byNs.get(ns)?.get(hex);
        if (d !== undefined) found.set(hex, d);
      }
      return found;
    },
  };
}

/** A SqlQueryable that records every statement and its parameters. */
function recording(
  inner: SqlQueryable,
): SqlQueryable & { calls: { text: string; params: readonly SqlParam[] }[] } {
  const calls: { text: string; params: readonly SqlParam[] }[] = [];
  return {
    calls,
    query: <Row extends Record<string, unknown>>(
      text: string,
      params?: readonly SqlParam[],
    ) => {
      calls.push({ text, params: params ?? [] });
      return inner.query<Row>(text, params);
    },
  };
}

/** `<ns> <keyHex>` of every key a raw.docs read asked for. */
function rawDocsAsked(
  calls: readonly { text: string; params: readonly SqlParam[] }[],
): string[] {
  return calls
    .filter((call) => call.text.startsWith(RAW_DOCS_READ))
    .flatMap((call) =>
      (call.params[1] as readonly Uint8Array[]).map(
        (key) => `${call.params[0] as string} ${keyHex(key)}`,
      ),
    );
}

type Connection = Awaited<ReturnType<typeof pgliteConnection>>;
let conn: Connection;
let dir: string;
let EMPTY: string;

/** The bridge's own CREATE TABLE for sync.delete_log, which the shared test schema does not carry. */
function deleteLogDdl(): string {
  const statement = readFileSync(BRIDGE_SCHEMA, "utf8")
    .split(/;[ \t]*$/m)
    .find((chunk) => /CREATE TABLE IF NOT EXISTS sync\.delete_log \(/.test(chunk));
  assert.ok(statement !== undefined, "the bridge schema must create sync.delete_log");
  return statement;
}

async function seedDeletes(
  sql: SqlQueryable,
  deletes: readonly LoggedDelete[],
): Promise<void> {
  for (const { ns, key, clusterTime } of deletes) {
    await sql.query(
      "INSERT INTO sync.delete_log (ns, id, cluster_time) VALUES ($1, $2, $3)",
      [ns, key, clusterTime],
    );
  }
}

async function seedCheckpoint(sql: SqlQueryable, at: bigint): Promise<void> {
  await sql.query(
    `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before)
     VALUES ($1, $2, '0/0')`,
    [at, new Uint8Array([1])],
  );
}

async function verify(
  live: LiveSource,
  rows: readonly SeedRow[],
  options: Partial<DeltaOptions> = {},
  session: SqlQueryable = conn,
  checkpoint: bigint | null = clusterTimeOf(UNTIL.t, UNTIL.i),
  deletes: readonly LoggedDelete[] = [],
): Promise<DeltaRun> {
  await seedRawDocs(conn, rows);
  await seedDeletes(conn, deletes);
  if (checkpoint !== null) await seedCheckpoint(conn, checkpoint);
  const batch =
    options.batchSize === undefined ? {} : { batchSize: options.batchSize };
  return runDeltaVerify(
    {
      live,
      target: sqlTargetReader(session, batch),
      changed: sqlChangedRowsReader(session, batch),
    },
    { since: SINCE, until: UNTIL, database: "app", contractsDir: EMPTY, ...options },
  );
}

// The cutover window in miniature. Users 1 and 2 and order 1 did not change
// after the T-60 barrier; user 3 was updated, user 4 inserted and user 5
// deleted after it, and the bridge applied all three.
const LIVE_USERS = [user(1), user(2), user(3, 1), user(4)];
const LIVE = { "app.users": LIVE_USERS, "app.orders": [order(1)] };
const CHANGES = (): LiveChange[] => [
  write(2000, "app.users", user(3)),
  write(2100, "app.users", user(4)),
  write(2200, "app.users", user(5)),
];
const APPLIED: readonly SeedRow[] = [
  row("app.users", user(1)),
  row("app.users", user(2)),
  row("app.users", user(3, 1), 2000),
  row("app.users", user(4), 2100),
  row("app.orders", order(1)),
];

const keyOfUser = (n: number) => `app.users ${keyHex(keyOf(user(n)))}`;
const withoutKey = (rows: readonly SeedRow[], d: Uint8Array) =>
  rows.filter((r) => keyHex(keyOf(r.doc)) !== keyHex(keyOf(d)));

before(async () => {
  conn = await pgliteConnection();
  await applySyncSchema(conn);
  await conn.query(deleteLogDdl());
  dir = mkdtempSync(join(tmpdir(), "compare-delta-"));
  EMPTY = mkdtempSync(join(dir, "empty-"));
});

beforeEach(async () => {
  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
  await conn.query("TRUNCATE sync.delete_log");
});

after(async () => {
  await conn.end();
  rmSync(dir, { recursive: true, force: true });
});

test("identical stores pass: every changed key reads the same on both sides, a delete included", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const run = await verify(live, APPLIED, {}, conn, undefined, [
    deleted("app.users", user(5), 2200),
  ]);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.verdict, "PASS");
  assert.deepEqual(run.report.reasons, []);
  assert.equal(run.report.relation, "v1");
  assert.equal(run.report.typed, "not-checked");
  assert.equal(run.report.disposition, "none");
  assert.deepEqual(run.report.checkpoint_at, UNTIL);
  assert.equal(run.report.live_changes, 3);
  assert.equal(run.report.target_keys_listed, 3);
  assert.equal(run.report.target_rows_after_since, 3);
  assert.equal(run.report.target_rows_after_until, 0);
  assert.equal(run.report.changed_after_barrier, 0);
  assert.equal(run.report.keys, 3);
  assert.equal(run.report.checked, 3);
  assert.equal(run.report.equal, 3);
  assert.equal(run.report.absent, 1);
  assert.equal(run.report.diff_count, 0);
  assert.deepEqual(run.report.namespaces, [
    {
      ns: "app.users",
      model: "raw-only",
      live_keys: 3,
      target_keys: 3,
      keys: 3,
      diffs: 0,
    },
  ]);
  // The closing read starts at the in-window barrier.
  assert.deepEqual(live.reads, [SINCE, UNTIL]);
});

test("a changed key missing in Postgres fails as missing-in-target", async () => {
  const run = await verify(
    liveDouble(LIVE, CHANGES()),
    APPLIED.filter((r) => r.clusterTime !== clusterTimeOf(2100, 1)),
  );
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["diff"]);
  assert.equal(run.report.diff_count, 1);
  assert.equal(run.diffs.length, 1);
  assert.equal(run.diffs[0]!.ns, "app.users");
  assert.match(run.diffs[0]!.id!, HMAC_ID);
  assert.equal(run.diffs[0]!.path, "");
  assert.equal(run.diffs[0]!.kind, "missing-in-target");
  assert.equal(run.report.checked, 3);
  assert.equal(run.report.equal, 2);
});

test("a changed key that differs in Postgres fails with relation v1's path, even when the bridge never wrote it", async () => {
  // The bridge missed user 3's update: its row still holds v 0 at 900, so
  // only the live side lists the key.
  const rows = APPLIED.map((r) =>
    r.clusterTime === clusterTimeOf(2000, 1) ? row("app.users", user(3)) : r,
  );
  const run = await verify(liveDouble(LIVE, CHANGES()), rows);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["diff"]);
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [["app.users", "v", "value"]],
  );
  assert.match(run.diffs[0]!.id!, HMAC_ID);
  assert.equal(run.report.target_keys_listed, 1);
  assert.equal(run.report.keys, 3);
});

test("a v1-equal row whose bytes differ fails raw-bytes-differ without a diff", async () => {
  const nan = (bits: bigint) => doc(int32("_id", 70), doubleBits("x", bits));
  const run = await verify(
    liveDouble({ "app.nan": [nan(0x7ff8000000000001n)] }, [
      write(3000, "app.nan", nan(0n)),
    ]),
    [row("app.nan", nan(0x7ff8000000000002n), 3000)],
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.equal, 1);
  assert.equal(run.report.raw_bytes_differ, 1);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["raw-bytes-differ"]);
});

test("an unchanged key is never read from either side", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const session = recording(conn);
  const run = await verify(live, APPLIED, {}, session);
  assert.equal(run.report.verdict, "PASS");
  const changedKeys = [keyOfUser(3), keyOfUser(4), keyOfUser(5)].sort();
  assert.deepEqual([...live.asked].sort(), changedKeys);
  assert.deepEqual(rawDocsAsked(session.calls).sort(), changedKeys);
  const unchanged = [
    keyOfUser(1),
    keyOfUser(2),
    `app.orders ${keyHex(keyOf(order(1)))}`,
  ];
  for (const key of unchanged) {
    assert.equal(live.asked.includes(key), false);
    assert.equal(rawDocsAsked(session.calls).includes(key), false);
  }
  // No statement reads a whole namespace or every row.
  for (const { text } of session.calls) {
    assert.equal(/FROM raw\.docs WHERE ns = \$1 AND id > \$2/.test(text), false);
    assert.equal(/GROUP BY ns/.test(text), false);
  }
});

test("a delete the bridge missed fails as extra-in-target", async () => {
  const run = await verify(liveDouble(LIVE, CHANGES()), [
    ...APPLIED,
    row("app.users", user(5)),
  ]);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [["app.users", "", "extra-in-target"]],
  );
  assert.equal(run.report.absent, 0);
});

test("a delete the bridge logged with no live change for it is read, and fails as missing-in-target", async () => {
  // The bridge removed user 1's row at 2500, but Mongo never deleted user 1:
  // neither raw.docs nor the live changes list the key, only the delete log.
  const live = liveDouble(LIVE, CHANGES());
  const run = await verify(
    live,
    withoutKey(APPLIED, user(1)),
    {},
    conn,
    undefined,
    [deleted("app.users", user(5), 2200), deleted("app.users", user(1), 2500)],
  );
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["diff"]);
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [["app.users", "", "missing-in-target"]],
  );
  assert.ok(live.asked.includes(keyOfUser(1)));
  assert.equal(run.report.target_keys_listed, 4);
  assert.equal(run.report.target_rows_after_since, 4);
  assert.equal(run.report.keys, 4);
});

test("a delete logged after the in-window barrier fails target-moved", async () => {
  const run = await verify(
    liveDouble(LIVE, CHANGES()),
    APPLIED,
    {},
    conn,
    undefined,
    [deleted("app.users", user(5), 2200), deleted("app.users", user(5), 4700)],
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.target_rows_after_until, 1);
  assert.deepEqual(run.report.reasons, ["target-moved"]);
});

test("a row the bridge wrote after the T-60 barrier is compared even when the live source lists no change for it", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const run = await verify(live, [
    ...withoutKey(APPLIED, user(1)),
    row("app.users", user(1, 9), 2500),
    // The bridge mirrors one database: a row of any other is an extra.
    row("crm.users", user(30), 2600),
  ]);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [
      ["app.users", "v", "value"],
      ["crm.users", "", "extra-in-target"],
    ],
  );
  assert.match(run.diffs[1]!.id!, HMAC_ID);
  assert.ok(live.asked.includes(keyOfUser(1)));
  assert.equal(live.asked.some((key) => key.startsWith("crm.")), false);
  assert.equal(run.report.target_keys_listed, 4);
  assert.equal(run.report.keys, 4);
});

test("a delete logged in another database fails as extra-in-target, as a row written there does", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const run = await verify(live, APPLIED, {}, conn, undefined, [
    deleted("app.users", user(5), 2200),
    deleted("crm.users", user(31), 2600),
  ]);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["diff"]);
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [["crm.users", "", "extra-in-target"]],
  );
  assert.match(run.diffs[0]!.id!, HMAC_ID);
  assert.equal(live.asked.some((key) => key.startsWith("crm.")), false);
  assert.equal(run.report.target_keys_listed, 4);
  assert.equal(run.report.target_rows_after_since, 4);
  assert.deepEqual(
    run.report.namespaces.find((n) => n.ns === "crm.users"),
    { ns: "crm.users", model: "raw-only", live_keys: 0, target_keys: 1, keys: 0, diffs: 1 },
  );
});

test("a raw.docs row after the T-60 barrier whose id is not an {_id} document fails as malformed, and is not read", async () => {
  const session = recording(conn);
  const run = await verify(
    liveDouble(LIVE, CHANGES()),
    [...APPLIED, { ns: "app.users", doc: user(6), key: user(6), clusterTime: clusterTimeOf(2600, 1) }],
    {},
    session,
  );
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.id, d.path, d.kind]),
    [["app.users", null, "", "malformed"]],
  );
  assert.deepEqual(run.report.reasons, ["diff"]);
  assert.equal(run.report.target_keys_listed, 3);
  assert.equal(run.report.keys, 3);
  assert.deepEqual(
    rawDocsAsked(session.calls).sort(),
    [keyOfUser(3), keyOfUser(4), keyOfUser(5)].sort(),
  );
});

test("a live change after the in-window barrier fails changed-after-barrier", async () => {
  const run = await verify(
    liveDouble(LIVE, [...CHANGES(), write(4700, "app.users", user(3))]),
    APPLIED,
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.changed_after_barrier, 1);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["changed-after-barrier"]);
});

test("a live change that lands during the verify is caught by the closing read", async () => {
  const changes = CHANGES();
  const live = liveDouble(LIVE, changes, async () => {
    if (changes.length === 3) changes.push(write(4800, "app.orders", order(1)));
  });
  const run = await verify(live, APPLIED);
  assert.equal(run.report.changed_after_barrier, 1);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["changed-after-barrier"]);
});

test("a drop of the compared database during the verify is caught by the closing read; another database's is not", async () => {
  for (const [database, expected] of [["app", 1], ["crm", 0]] as const) {
    await conn.query("TRUNCATE raw.docs");
    await conn.query("TRUNCATE sync.checkpoint_history");
    const changes = CHANGES();
    const live = liveDouble(LIVE, changes, async () => {
      if (changes.length === 3) {
        changes.push({ kind: "database", clusterTime: { t: 4800, i: 1 }, database });
      }
    });
    const run = await verify(live, APPLIED);
    assert.equal(run.report.changed_after_barrier, expected, database);
    assert.deepEqual(
      run.report.reasons,
      expected === 0 ? [] : ["changed-after-barrier"],
      database,
    );
  }
});

test("a raw.docs row past the in-window barrier fails target-moved", async () => {
  const run = await verify(liveDouble(LIVE, CHANGES()), [
    ...withoutKey(APPLIED, user(2)),
    row("app.users", user(2), 4700),
  ]);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.target_rows_after_until, 1);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["target-moved"]);
});

test("a raw.docs row written during the verify fails target-moved at the closing read, before or past the in-window barrier", async () => {
  for (const [t, afterUntil] of [[3000, 0], [4700, 1]] as const) {
    await conn.query("TRUNCATE raw.docs");
    await conn.query("TRUNCATE sync.checkpoint_history");
    let wrote = false;
    const live = liveDouble(LIVE, CHANGES(), async () => {
      if (wrote) return;
      wrote = true;
      await seedRawDocs(conn, [row("app.orders", order(2), t)]);
    });
    const run = await verify(live, APPLIED);
    assert.equal(run.report.target_keys_listed, 2, `${t}`);
    assert.equal(run.report.target_rows_after_since, 3, `${t}`);
    assert.equal(run.report.target_rows_after_until, afterUntil, `${t}`);
    assert.equal(run.report.verdict, "FAIL", `${t}`);
    assert.deepEqual(run.report.reasons, ["target-moved"], `${t}`);
  }
});

test("a raw.docs row past the in-window barrier that leaves before the listing still fails target-moved, by the opening count", async () => {
  // Something other than a logged delete (an erasure scan, say) removes the
  // row between the opening count and the listing, so only the opening count
  // ever sees it.
  const inner = liveDouble(LIVE, CHANGES());
  let removed = false;
  const live: LiveSource = {
    async *changesAfter(database, since) {
      if (!removed) {
        removed = true;
        await conn.query("DELETE FROM raw.docs WHERE cluster_time > $1", [
          clusterTimeOf(UNTIL.t, UNTIL.i),
        ]);
      }
      yield* inner.changesAfter(database, since);
    },
    documents: (ns, keys) => inner.documents(ns, keys),
  };
  const run = await verify(live, [
    ...withoutKey(APPLIED, user(2)),
    row("app.users", user(2), 4700),
  ]);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.target_keys_listed, 2);
  assert.equal(run.report.target_rows_after_since, 2);
  assert.equal(run.report.target_rows_after_until, 1);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["target-moved"]);
});

test("a bridge behind the in-window barrier fails barrier-not-applied", async () => {
  const behind = await verify(
    liveDouble(LIVE, CHANGES()),
    APPLIED,
    {},
    conn,
    clusterTimeOf(4500, 9),
  );
  assert.deepEqual(behind.report.checkpoint_at, { t: 4500, i: 9 });
  assert.equal(behind.report.verdict, "FAIL");
  assert.deepEqual(behind.report.reasons, ["barrier-not-applied"]);

  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
  const none = await verify(liveDouble(LIVE, CHANGES()), APPLIED, {}, conn, null);
  assert.equal(none.report.checkpoint_at, null);
  assert.deepEqual(none.report.reasons, ["barrier-not-applied"]);
});

test("a drop or rename in the compared database fails namespace-unresolved; another database's changes are ignored", async () => {
  const run = await verify(
    liveDouble(LIVE, [
      ...CHANGES(),
      { kind: "namespace", clusterTime: { t: 3000, i: 1 }, ns: "app.orders" },
      { kind: "namespace", clusterTime: { t: 3001, i: 1 }, ns: "crm.users" },
      { kind: "database", clusterTime: { t: 3002, i: 1 }, database: "crm" },
      write(3003, "crm.users", user(31)),
    ]),
    APPLIED,
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.unresolved_namespaces, 1);
  assert.equal(run.report.other_database_changes, 3);
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, ["namespace-unresolved"]);

  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
  const dropped = await verify(
    liveDouble(LIVE, [
      ...CHANGES(),
      { kind: "database", clusterTime: { t: 3000, i: 1 }, database: "app" },
    ]),
    APPLIED,
  );
  assert.equal(dropped.report.unresolved_namespaces, 1);
  assert.deepEqual(dropped.report.reasons, ["namespace-unresolved"]);
});

test("a rename into the compared database from another one fails namespace-unresolved, and changed-after-barrier when it lands during the verify", async () => {
  // The change names its source in ns and its destination in to, as the
  // change stream's rename event does.
  const rename = (t: number): LiveChange => ({
    kind: "namespace",
    clusterTime: { t, i: 1 },
    ns: "crm.staging",
    to: "app.users",
  });
  const options = { collections: ["users"], contractsDir: contractsOf("users") };
  const run = await verify(liveDouble(LIVE, [...CHANGES(), rename(3000)]), APPLIED, options);
  assert.equal(run.report.unresolved_namespaces, 1);
  assert.equal(run.report.other_database_changes, 0);
  assert.deepEqual(run.report.reasons, ["namespace-unresolved"]);

  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
  const changes = CHANGES();
  const live = liveDouble(LIVE, changes, async () => {
    if (changes.length === 3) changes.push(rename(4800));
  });
  const during = await verify(live, APPLIED, options);
  assert.equal(during.report.changed_after_barrier, 1);
  assert.deepEqual(during.report.reasons, ["changed-after-barrier"]);
});

/** A contracts directory where rate_limit_hits is exclude-ephemeral. */
function excludedContracts(): string {
  const contractsDir = mkdtempSync(join(dir, "excluded-"));
  const hits = JSON.parse(
    readFileSync(join(CODE_CONTRACTS, "rate_limit_hits.json"), "utf8"),
  ) as { collection_disposition: string };
  hits.collection_disposition = "exclude-ephemeral";
  writeFileSync(join(contractsDir, "rate_limit_hits.json"), JSON.stringify(hits));
  return contractsDir;
}

/** A contracts directory holding only the code contracts of `collections`: a wave's. */
function contractsOf(...collections: string[]): string {
  const contractsDir = mkdtempSync(join(dir, "wave-"));
  for (const collection of collections) {
    copyFileSync(
      join(CODE_CONTRACTS, `${collection}.json`),
      join(contractsDir, `${collection}.json`),
    );
  }
  return contractsDir;
}

test("a drop or rename of an exclude-ephemeral namespace still fails namespace-unresolved", async () => {
  // A rename's event names its source only, so a rename of an excluded
  // collection onto a compared one would otherwise go unseen.
  const run = await verify(
    liveDouble(LIVE, [
      ...CHANGES(),
      { kind: "namespace", clusterTime: { t: 3000, i: 1 }, ns: "app.rate_limit_hits" },
    ]),
    APPLIED,
    { contractsDir: excludedContracts() },
  );
  assert.equal(run.report.unresolved_namespaces, 1);
  assert.deepEqual(run.report.reasons, ["namespace-unresolved"]);
});

test("an exclude-ephemeral namespace is counted and never read, whenever it changed", async () => {
  const contractsDir = excludedContracts();
  const live = liveDouble(LIVE, [
    ...CHANGES(),
    write(3000, "app.rate_limit_hits", user(20)),
    write(4700, "app.rate_limit_hits", user(21)),
  ]);
  const session = recording(conn);
  const run = await verify(
    live,
    [...APPLIED, row("app.rate_limit_hits", user(20, 5), 3000)],
    { contractsDir },
    session,
  );
  assert.equal(run.report.verdict, "PASS");
  assert.equal(run.report.excluded, 2);
  assert.equal(run.report.changed_after_barrier, 0);
  assert.equal(run.report.keys, 3);
  assert.equal(live.asked.some((key) => key.startsWith("app.rate_limit_hits")), false);
  assert.equal(
    rawDocsAsked(session.calls).some((key) => key.startsWith("app.rate_limit_hits")),
    false,
  );
});

test("the disposition is applied to every live document read, and only to those", async () => {
  // A stand-in register that drops the name field of app.users.
  const stripped = (n: number, version: number) =>
    doc(objectId("_id", oid(n)), int32("v", version));
  const register = new Map(
    [user(1), user(2), user(3, 1), user(4)].map((d, k) => [
      keyHex(keyOf(d)),
      stripped(k + 1, k === 2 ? 1 : 0),
    ]),
  );
  const disposed: string[] = [];
  const dispose = (ns: string, raw: Uint8Array): Uint8Array => {
    disposed.push(`${ns} ${keyHex(keyOf(raw))}`);
    return register.get(keyHex(keyOf(raw))) ?? raw;
  };
  const run = await verify(
    liveDouble(LIVE, CHANGES()),
    [
      row("app.users", user(1)),
      row("app.users", stripped(3, 1), 2000),
      row("app.users", stripped(4, 0), 2100),
    ],
    { dispose },
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.verdict, "PASS");
  assert.equal(run.report.disposition, "applied");
  assert.deepEqual(disposed.sort(), [keyOfUser(3), keyOfUser(4)].sort());
});

test("bad options are refused before any read", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const session = recording(conn);
  const sources = {
    live,
    target: sqlTargetReader(session),
    changed: sqlChangedRowsReader(session),
  };
  const base: DeltaOptions = { since: SINCE, until: UNTIL, database: "app", contractsDir: EMPTY };
  const cases: [Partial<DeltaOptions>, string][] = [
    [{ since: { t: -1, i: 0 } }, "since-invalid"],
    [{ until: { t: 1, i: 2 ** 32 } }, "until-invalid"],
    [{ since: UNTIL }, "window-invalid"],
    [{ since: { t: 4601, i: 0 } }, "window-invalid"],
    [{ database: "admin" }, "database-invalid"],
    [{ database: "a.b" }, "database-invalid"],
    [{ batchSize: 0 }, "batch-size-invalid"],
    [{ diffCap: -1 }, "diff-cap-invalid"],
    [{ collections: [] }, "collections-invalid"],
    [{ collections: ["users", "users"] }, "collections-invalid"],
    [{ collections: [""] }, "collections-invalid"],
    [{ collections: ["a$b"] }, "collections-invalid"],
    [{ collections: ["a\u0000b"] }, "collections-invalid"],
    [{ collections: ["system.views"] }, "collections-invalid"],
    [{ collections: ["x".repeat(256)] }, "collections-invalid"],
    [{ collections: [7 as unknown as string] }, "collections-invalid"],
    [{ collections: "users" as unknown as string[] }, "collections-invalid"],
  ];
  for (const [patch, code] of cases) {
    await assert.rejects(
      runDeltaVerify(sources, { ...base, ...patch }),
      (error) => error instanceof DeltaInputError && error.code === code && error.message === code,
    );
  }
  assert.deepEqual(session.calls, []);
  assert.deepEqual(live.reads, []);
});

test("a change at or before the T-60 barrier, with a key that is not an {_id} document or with a rename destination that is not a name, is refused", async () => {
  const early: LiveSource = {
    async *changesAfter() {
      yield write(SINCE.t, "app.users", user(3));
    },
    documents: async () => new Map(),
  };
  const badKey: LiveSource = {
    async *changesAfter() {
      yield {
        kind: "document",
        clusterTime: { t: 2000, i: 1 },
        ns: "app.users",
        key: user(3),
      };
    },
    documents: async () => new Map(),
  };
  // After the in-window barrier, so the closing read cannot refuse it first.
  const badRename: LiveSource = {
    async *changesAfter() {
      yield {
        kind: "namespace",
        clusterTime: { t: 4700, i: 1 },
        ns: "crm.staging",
        to: 7 as unknown as string,
      };
    },
    documents: async () => new Map(),
  };
  for (const live of [early, badKey, badRename]) {
    await conn.query("TRUNCATE raw.docs");
    await conn.query("TRUNCATE sync.checkpoint_history");
    // A row of the database, before the T-60 barrier: the mirrored one.
    await assert.rejects(
      verify(live, [row("app.users", user(1))]),
      (error) => error instanceof DeltaInputError && error.code === "change-invalid",
    );
  }
});

test("a live document whose _id is not the key asked for is refused", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const swapped: LiveSource = {
    changesAfter: (database, since) => live.changesAfter(database, since),
    documents: async (ns, keys) =>
      new Map(keys.map((key) => [keyHex(key), user(1)])),
  };
  await assert.rejects(
    verify(swapped, APPLIED),
    (error) => error instanceof DeltaInputError && error.code === "live-document-mismatch",
  );
});

test("a disposition that returns no bytes is refused", async () => {
  await assert.rejects(
    verify(liveDouble(LIVE, CHANGES()), APPLIED, {
      dispose: () => "x" as unknown as Uint8Array,
    }),
    (error) => error instanceof DeltaInputError && error.code === "dispose-not-bytes",
  );
});

test("the report and diffs hold no value, no _id and no undeclared nested name", async () => {
  const STR = "sentinel-str-5b1e";
  const STRING_ID = "sentinel-id-77aa";
  const CODE_NAME = "GOGO8ZQ";
  const vault = (secret: string) => doc(str("_id", STRING_ID), str("secret", secret));
  const invite = (uses: number) =>
    doc(objectId("_id", oid(60)), sub("referrals", int32(CODE_NAME, uses)));
  const run = await verify(
    liveDouble(
      { "app.vaults": [vault(STR)], "app.invites": [invite(2)] },
      [write(3000, "app.vaults", vault(STR)), write(3001, "app.invites", invite(2))],
    ),
    [
      row("app.vaults", vault(`${STR}-old`), 3000),
      row("app.invites", invite(1), 3001),
    ],
  );
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]).sort(),
    [
      ["app.invites", "referrals.<key:undeclared>", "value"],
      ["app.vaults", "secret", "value"],
    ],
  );
  const text = JSON.stringify({ report: run.report, diffs: run.diffs });
  for (const sentinel of [STR, STRING_ID, CODE_NAME, keyHex(keyOf(vault(STR)))]) {
    assert.equal(text.includes(sentinel), false, "a value reached the output");
  }
  for (const diff of run.diffs) assert.match(diff.id!, HMAC_ID);
});

test("diffs past the cap are counted, not listed", async () => {
  const run = await verify(
    liveDouble(LIVE, CHANGES()),
    APPLIED.filter((r) => r.clusterTime === clusterTimeOf(900, 1)),
    { diffCap: 1 },
  );
  assert.equal(run.report.diff_count, 2);
  assert.equal(run.diffs.length, 1);
  assert.equal(run.report.diffs_truncated, true);
  assert.equal(run.report.verdict, "FAIL");
});

test("changed keys are read in batches from both sides", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const session = recording(conn);
  const run = await verify(live, APPLIED, { batchSize: 2 }, session);
  assert.equal(run.report.verdict, "PASS");
  assert.deepEqual(live.calls, [2, 1]);
  assert.equal(
    session.calls.filter((call) => call.text.startsWith(RAW_DOCS_READ)).length,
    2,
  );
});

// A Route A wave window: the wave is app.users, fenced; the rest of the api
// keeps serving app.orders, so orders change before and after the in-window
// barrier, and the bridge keeps applying them (order 4 not yet).
const SERVING = (): LiveChange[] => [
  write(3000, "app.orders", order(2)),
  write(4700, "app.orders", order(3)),
  write(4800, "app.orders", order(4)),
];
const SERVING_LIVE = {
  ...LIVE,
  "app.orders": [order(1), order(2), order(3), order(4)],
};
const SERVING_ROWS: readonly SeedRow[] = [
  row("app.orders", order(2), 3000),
  row("app.orders", order(3), 4700),
];

test("a Route A scope compares only the wave's collections while the rest of the database keeps changing", async () => {
  const live = liveDouble(SERVING_LIVE, [...CHANGES(), ...SERVING()]);
  const session = recording(conn);
  const run = await verify(
    live,
    [...APPLIED, ...SERVING_ROWS],
    { collections: ["users"], contractsDir: contractsOf("users") },
    session,
    undefined,
    // The serving collections delete too, after the barrier as well.
    [deleted("app.orders", order(7), 3100), deleted("app.orders", order(8), 4900)],
  );
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.verdict, "PASS");
  assert.deepEqual(run.report.reasons, []);
  assert.deepEqual(run.report.collections, ["users"]);
  assert.equal(run.report.live_changes, 6);
  assert.equal(run.report.out_of_scope_changes, 3);
  assert.equal(run.report.changed_after_barrier, 0);
  assert.equal(run.report.target_keys_listed, 2);
  assert.equal(run.report.target_rows_after_since, 2);
  assert.equal(run.report.target_rows_after_until, 0);
  assert.equal(run.report.keys, 3);
  assert.deepEqual(
    run.report.namespaces.map((n) => n.ns),
    ["app.users"],
  );
  // No key of the serving collections is read from either side.
  assert.equal(live.asked.some((key) => key.startsWith("app.orders")), false);
  assert.equal(
    rawDocsAsked(session.calls).some((key) => key.startsWith("app.orders")),
    false,
  );

  // The same window over the whole database fails: the rest of it moved.
  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
  const whole = await verify(
    liveDouble(SERVING_LIVE, [...CHANGES(), ...SERVING()]),
    [...APPLIED, ...SERVING_ROWS],
  );
  assert.equal(whole.report.collections, null);
  assert.equal(whole.report.out_of_scope_changes, 0);
  assert.equal(whole.report.verdict, "FAIL");
  assert.deepEqual(whole.report.reasons, [
    "changed-after-barrier",
    "diff",
    "target-moved",
  ]);
});

test("a Route A scope still fails a wave key missing in Postgres, a wave change after the barrier and a wave row after it", async () => {
  const run = await verify(
    liveDouble(SERVING_LIVE, [
      ...CHANGES(),
      ...SERVING(),
      write(4900, "app.users", user(2)),
    ]),
    [
      ...withoutKey(withoutKey(APPLIED, user(4)), user(1)),
      row("app.users", user(1), 4950),
      ...SERVING_ROWS,
    ],
    { collections: ["users", "pushdevices"], contractsDir: contractsOf("users", "pushdevices") },
  );
  assert.equal(run.report.verdict, "FAIL");
  assert.deepEqual(run.report.reasons, [
    "changed-after-barrier",
    "diff",
    "target-moved",
  ]);
  assert.deepEqual(
    run.diffs.map((d) => [d.ns, d.path, d.kind]),
    [["app.users", "", "missing-in-target"]],
  );
  assert.equal(run.report.changed_after_barrier, 1);
  assert.equal(run.report.target_rows_after_until, 1);
  assert.equal(run.report.out_of_scope_changes, 3);
  // Every scoped collection is reported, one nothing touched with zeros.
  assert.deepEqual(
    run.report.namespaces.map((n) => [n.ns, n.model, n.live_keys, n.target_keys, n.keys]),
    [
      ["app.pushdevices", "contract", 0, 0, 0],
      ["app.users", "contract", 4, 2, 5],
    ],
  );
});

test("a scoped collection that is not a contracted, compared collection is refused before any read", async () => {
  // A mistyped name lists nothing on either side, so it would compare
  // nothing and pass: here user 4's insert is missing in Postgres.
  const live = liveDouble(LIVE, CHANGES());
  const session = recording(conn);
  await seedRawDocs(conn, withoutKey(APPLIED, user(4)));
  await seedCheckpoint(conn, clusterTimeOf(UNTIL.t, UNTIL.i));
  const sources = {
    live,
    target: sqlTargetReader(session),
    changed: sqlChangedRowsReader(session),
  };
  const base: DeltaOptions = {
    since: SINCE,
    until: UNTIL,
    database: "app",
    contractsDir: contractsOf("users"),
  };
  const cases: Partial<DeltaOptions>[] = [
    // Mistyped.
    { collections: ["user"] },
    { collections: ["users", "user"] },
    // Raw-only: no contract.
    { collections: ["users"], contractsDir: EMPTY },
    // Exclude-ephemeral: counted, never compared.
    { collections: ["rate_limit_hits"], contractsDir: excludedContracts() },
  ];
  for (const patch of cases) {
    await assert.rejects(
      runDeltaVerify(sources, { ...base, ...patch }),
      (error) =>
        error instanceof DeltaInputError &&
        error.code === "collection-unknown" &&
        error.message === "collection-unknown",
      JSON.stringify(patch.collections),
    );
  }
  assert.deepEqual(session.calls, []);
  assert.deepEqual(live.reads, []);

  // Named right, the same stores fail.
  const run = await runDeltaVerify(sources, { ...base, collections: ["users"] });
  assert.deepEqual(run.report.reasons, ["diff"]);
});

test("a database the mirror holds no row of is refused before any verdict-bearing read, scoped or not", async () => {
  // A code contract matches its collection in any database (db: null), so a
  // mistyped database still resolves the wave's collections; it then lists
  // nothing on either side and would pass. Here user 4's insert is missing
  // in Postgres.
  const live = liveDouble(LIVE, CHANGES());
  const session = recording(conn);
  await seedRawDocs(conn, withoutKey(APPLIED, user(4)));
  await seedCheckpoint(conn, clusterTimeOf(UNTIL.t, UNTIL.i));
  const sources = {
    live,
    target: sqlTargetReader(session),
    changed: sqlChangedRowsReader(session),
  };
  const base: DeltaOptions = {
    since: SINCE,
    until: UNTIL,
    database: "app",
    contractsDir: contractsOf("users"),
    collections: ["users"],
  };
  const mistyped = ["ap", "App", "app2", "app-x"];
  for (const database of mistyped) {
    await assert.rejects(
      runDeltaVerify(sources, { ...base, database }),
      (error) =>
        error instanceof DeltaInputError &&
        error.code === "database-unknown" &&
        error.message === "database-unknown",
      database,
    );
  }
  // One probe per run, before the checkpoint, the counts or the live side.
  assert.equal(session.calls.length, mistyped.length);
  assert.ok(
    session.calls.every(
      (call) => /\bFROM raw\.docs\b/.test(call.text) && /\bEXISTS\b/.test(call.text),
    ),
  );
  assert.deepEqual(live.reads, []);
  // Named right, the same stores fail.
  const run = await runDeltaVerify(sources, base);
  assert.deepEqual(run.report.reasons, ["diff"]);

  // Unscoped, a mistyped database fails on the bridge's rows after the
  // barrier (extra-in-target). With none, it would pass while the live side,
  // read for the wrong database, hides the writes the bridge never applied.
  await conn.query("TRUNCATE raw.docs");
  await seedRawDocs(conn, [row("app.users", user(1)), row("app.users", user(2))]);
  const whole = { since: SINCE, until: UNTIL, contractsDir: EMPTY };
  await assert.rejects(
    runDeltaVerify(sources, { ...whole, database: "ap" }),
    (error) => error instanceof DeltaInputError && error.code === "database-unknown",
  );
  // No live read either: these two are the scoped run's.
  assert.deepEqual(live.reads, [SINCE, UNTIL]);
  const stalled = await runDeltaVerify(sources, { ...whole, database: "app" });
  assert.deepEqual(stalled.report.reasons, ["diff"]);
  assert.deepEqual(
    stalled.diffs.map((d) => [d.ns, d.kind]),
    [
      ["app.users", "missing-in-target"],
      ["app.users", "missing-in-target"],
    ],
  );
});

test("a Route A scope still fails a drop or rename anywhere in the database, and ignores another database", async () => {
  const run = await verify(
    liveDouble(SERVING_LIVE, [
      ...CHANGES(),
      { kind: "namespace", clusterTime: { t: 3000, i: 1 }, ns: "app.orders" },
      { kind: "namespace", clusterTime: { t: 3001, i: 1 }, ns: "crm.users" },
    ]),
    APPLIED,
    { collections: ["users"], contractsDir: contractsOf("users") },
  );
  assert.equal(run.report.unresolved_namespaces, 1);
  assert.equal(run.report.other_database_changes, 1);
  assert.deepEqual(run.report.reasons, ["namespace-unresolved"]);
});

test("a namespace change during the verify is caught by the closing read, in or out of the scope", async () => {
  for (const ns of ["app.users", "app.orders"]) {
    await conn.query("TRUNCATE raw.docs");
    await conn.query("TRUNCATE sync.checkpoint_history");
    const changes = CHANGES();
    const live = liveDouble(LIVE, changes, async () => {
      if (changes.length === 3) {
        changes.push({ kind: "namespace", clusterTime: { t: 4800, i: 1 }, ns });
      }
    });
    const run = await verify(live, APPLIED, {
      collections: ["users"],
      contractsDir: contractsOf("users"),
    });
    assert.equal(run.report.changed_after_barrier, 1, ns);
    assert.deepEqual(run.report.reasons, ["changed-after-barrier"], ns);
  }
});

test("keysAfter and countAfter read only the namespaces asked for, page by page", async () => {
  await seedRawDocs(conn, [
    row("app.b", order(2), 1001),
    row("app.a", order(3), 2000),
    row("app.a", order(1), 1000, 2),
    row("app.c", order(1), 3000),
    row("app.c", order(2), 999),
    row("app.d", order(1), 4000),
  ]);
  const session = recording(conn);
  const reader = sqlChangedRowsReader(session, { batchSize: 1 });
  const listed: string[] = [];
  for await (const { ns, key } of reader.keysAfter(
    "raw.docs",
    clusterTimeOf(SINCE.t, SINCE.i),
    ["app.a", "app.c"],
  )) {
    listed.push(`${ns} ${keyHex(key)}`);
  }
  const k = (n: number) => keyHex(keyOf(order(n)));
  assert.deepEqual(listed, [`app.a ${k(1)}`, `app.a ${k(3)}`, `app.c ${k(1)}`]);
  assert.equal(session.calls.length, 4);
  const since = clusterTimeOf(SINCE.t, SINCE.i);
  assert.equal(await reader.countAfter("raw.docs", since, ["app.a", "app.c"]), 3n);
  assert.equal(
    await reader.countAfter("raw.docs", clusterTimeOf(2500, 1), ["app.c", "app.d"]),
    2n,
  );
  assert.equal(await reader.countAfter("raw.docs", since, ["app.z"]), 0n);
  assert.equal(await reader.countAfter("raw.docs", since), 5n);
});

test("keysAfter lists every key after the cluster time, across namespaces, in (ns, id) order, page by page", async () => {
  await seedRawDocs(conn, [
    row("app.b", order(2), 1001),
    row("app.a", order(3), 2000),
    row("app.a", order(1), 1000, 2),
    row("app.a", order(2), 1000, 1),
    row("app.c", order(1), 999),
  ]);
  const session = recording(conn);
  const reader = sqlChangedRowsReader(session, { batchSize: 2 });
  const listed: string[] = [];
  for await (const { ns, key } of reader.keysAfter(
    "raw.docs",
    clusterTimeOf(SINCE.t, SINCE.i),
  )) {
    listed.push(`${ns} ${keyHex(key)}`);
  }
  const k = (n: number) => keyHex(keyOf(order(n)));
  assert.deepEqual(listed, [
    `app.a ${k(1)}`,
    `app.a ${k(3)}`,
    `app.b ${k(2)}`,
  ]);
  assert.equal(session.calls.length, 2);
});

test("keysAfter and countAfter read every delete logged after the cluster time, each entry once, page by page", async () => {
  // One key deleted twice (deleted, re-inserted, deleted again) logs twice.
  await seedDeletes(conn, [
    deleted("app.b", order(1), 2000),
    deleted("app.a", order(2), 3000),
    deleted("app.a", order(2), 1500),
    deleted("app.a", order(1), 999),
    deleted("app.c", order(1), 1200),
  ]);
  const session = recording(conn);
  const reader = sqlChangedRowsReader(session, { batchSize: 1 });
  const since = clusterTimeOf(SINCE.t, SINCE.i);
  const list = async (namespaces?: readonly string[]) => {
    const listed: string[] = [];
    for await (const { ns, key } of reader.keysAfter("sync.delete_log", since, namespaces)) {
      listed.push(`${ns} ${keyHex(key)}`);
    }
    return listed;
  };
  const k = (n: number) => keyHex(keyOf(order(n)));
  assert.deepEqual(await list(), [
    `app.a ${k(2)}`,
    `app.a ${k(2)}`,
    `app.b ${k(1)}`,
    `app.c ${k(1)}`,
  ]);
  assert.equal(session.calls.length, 5);
  assert.deepEqual(await list(["app.a", "app.c"]), [
    `app.a ${k(2)}`,
    `app.a ${k(2)}`,
    `app.c ${k(1)}`,
  ]);
  assert.equal(await reader.countAfter("sync.delete_log", since), 4n);
  assert.equal(await reader.countAfter("sync.delete_log", since, ["app.b"]), 1n);
  // raw.docs is untouched by deletes.
  assert.equal(await reader.countAfter("raw.docs", since), 0n);
});

test("checkpointAt reads the newest group's cluster time, and null with no group", async () => {
  const reader = sqlChangedRowsReader(conn);
  assert.equal(await reader.checkpointAt(), null);
  await seedCheckpoint(conn, clusterTimeOf(50, 1));
  await seedCheckpoint(conn, clusterTimeOf(40, 1));
  assert.equal(await reader.checkpointAt(), clusterTimeOf(40, 1));
});

test("databaseHasRows finds a raw.docs row of the database alone, by its 'db.' prefix in byte order, whenever written", async () => {
  // Names that share a prefix with app, differ only in case, or sort right
  // next to "app." in byte order; and a delete logged in app, which is no
  // raw.docs row.
  await seedRawDocs(conn, [
    row("app-x.users", user(1)),
    row("app2.users", user(2)),
    row("App.users", user(3), 4900),
    row("apq.users", user(4)),
    row("a.pp", user(5)),
  ]);
  await seedDeletes(conn, [deleted("app.users", user(6), 2000)]);
  const session = recording(conn);
  const reader = sqlChangedRowsReader(session);
  for (const database of ["app", "ap", "App2", "pp"]) {
    assert.equal(await reader.databaseHasRows(database), false, database);
  }
  for (const database of ["app-x", "app2", "App", "apq", "a"]) {
    assert.equal(await reader.databaseHasRows(database), true, database);
  }
  // A row of app written before the T-60 barrier is enough.
  await seedRawDocs(conn, [row("app.users", user(7), 10)]);
  assert.equal(await reader.databaseHasRows("app"), true);
  // One statement per call, the database its only parameter.
  assert.equal(session.calls.length, 10);
  assert.ok(session.calls.every((call) => call.params.length === 1));
});

test("sqlChangedRowsReader refuses a batch size that is not a positive integer", () => {
  assert.throws(() => sqlChangedRowsReader(conn, { batchSize: 0 }), RangeError);
  assert.throws(() => sqlChangedRowsReader(conn, { batchSize: 1.5 }), RangeError);
});
