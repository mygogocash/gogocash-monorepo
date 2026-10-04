// The in-window delta verify (#3011, #3017) on PGlite with a synthetic
// stand-in for the fenced, read-only Mongo. Nothing here is real data.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
): Promise<DeltaRun> {
  await seedRawDocs(conn, rows);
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
  dir = mkdtempSync(join(tmpdir(), "compare-delta-"));
  EMPTY = mkdtempSync(join(dir, "empty-"));
});

beforeEach(async () => {
  await conn.query("TRUNCATE raw.docs");
  await conn.query("TRUNCATE sync.checkpoint_history");
});

after(async () => {
  await conn.end();
  rmSync(dir, { recursive: true, force: true });
});

test("identical stores pass: every changed key reads the same on both sides, a delete included", async () => {
  const live = liveDouble(LIVE, CHANGES());
  const run = await verify(live, APPLIED);
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.verdict, "PASS");
  assert.deepEqual(run.report.reasons, []);
  assert.equal(run.report.relation, "v1");
  assert.equal(run.report.typed, "not-checked");
  assert.equal(run.report.disposition, "none");
  assert.deepEqual(run.report.checkpoint_at, UNTIL);
  assert.equal(run.report.live_changes, 3);
  assert.equal(run.report.target_keys_listed, 2);
  assert.equal(run.report.target_rows_after_since, 2);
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
      target_keys: 2,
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

test("a raw.docs row written during the verify fails target-moved at the closing read", async () => {
  let wrote = false;
  const live = liveDouble(LIVE, CHANGES(), async () => {
    if (wrote) return;
    wrote = true;
    await seedRawDocs(conn, [row("app.orders", order(2), 3000)]);
  });
  const run = await verify(live, APPLIED);
  assert.equal(run.report.target_keys_listed, 2);
  assert.equal(run.report.target_rows_after_since, 3);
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

test("an exclude-ephemeral namespace is counted and never read, whenever it changed", async () => {
  const contractsDir = mkdtempSync(join(dir, "excluded-"));
  const hits = JSON.parse(
    readFileSync(join(CODE_CONTRACTS, "rate_limit_hits.json"), "utf8"),
  ) as { collection_disposition: string };
  hits.collection_disposition = "exclude-ephemeral";
  writeFileSync(join(contractsDir, "rate_limit_hits.json"), JSON.stringify(hits));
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

test("a change at or before the T-60 barrier, or with a key that is not an {_id} document, is refused", async () => {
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
  for (const live of [early, badKey]) {
    await conn.query("TRUNCATE sync.checkpoint_history");
    await assert.rejects(
      verify(live, []),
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
  for await (const { ns, key } of reader.keysAfter(clusterTimeOf(SINCE.t, SINCE.i))) {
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

test("checkpointAt reads the newest group's cluster time, and null with no group", async () => {
  const reader = sqlChangedRowsReader(conn);
  assert.equal(await reader.checkpointAt(), null);
  await seedCheckpoint(conn, clusterTimeOf(50, 1));
  await seedCheckpoint(conn, clusterTimeOf(40, 1));
  assert.equal(await reader.checkpointAt(), clusterTimeOf(40, 1));
});

test("sqlChangedRowsReader refuses a batch size that is not a positive integer", () => {
  assert.throws(() => sqlChangedRowsReader(conn, { batchSize: 0 }), RangeError);
  assert.throws(() => sqlChangedRowsReader(conn, { batchSize: 1.5 }), RangeError);
});
