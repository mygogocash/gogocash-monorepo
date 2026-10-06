// The in-window delta verify (#3011, #3017) on a real postgres:18: through a
// read-only session, with a second session that moves the target mid-run (the
// path PGlite cannot run, because it has one session), a delete only the
// bridge's delete log records, a Route A scope (a mistyped database refused),
// and the keyset paging and the database probe in COLLATE "C" byte order,
// scoped or not. The fenced Mongo is a synthetic stand-in.

import assert from "node:assert/strict";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  compareTs,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import { keyHex } from "../../src/compare/key.ts";
import { sqlTargetReader } from "../../src/compare/target.ts";
import {
  DeltaInputError,
  runDeltaVerify,
  type DeltaRun,
  type LiveChange,
  type LiveSource,
} from "../../src/delta/run-delta.ts";
import { sqlChangedRowsReader } from "../../src/delta/target.ts";
import type { SqlQueryable } from "../../src/sql/session.ts";
import {
  clusterTimeOf,
  doc,
  int32,
  keyOf,
  objectId,
  seedRawDocs,
  str,
  type SeedRow,
} from "../support/archives.ts";
import { applySyncSchema } from "../support/pglite.ts";
import { freshDatabase, pgTest } from "./harness.ts";

const CODE_CONTRACTS = fileURLToPath(
  new URL("../../../../packages/db/contracts/code/", import.meta.url),
);
const SINCE: OplogTs = { t: 1000, i: 1 };
const UNTIL: OplogTs = { t: 4600, i: 1 };

const oid = (n: number) =>
  Uint8Array.from([0x65, 0x61, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const user = (n: number, version = 0) =>
  doc(objectId("_id", oid(n)), str("name", `user-${n}`), int32("v", version));
const row = (ns: string, d: Uint8Array, t = 900): SeedRow => ({
  ns,
  doc: d,
  clusterTime: clusterTimeOf(t, 1),
});
const write = (t: number, ns: string, d: Uint8Array): LiveChange => ({
  kind: "document",
  clusterTime: { t, i: 1 },
  ns,
  key: keyOf(d),
});

/** The fenced Mongo; `asked` records every key read, as `<ns> <keyHex>`. */
function liveDouble(
  docs: readonly Uint8Array[],
  changes: readonly LiveChange[],
  onDocuments: () => Promise<void> = async () => {},
): LiveSource & { readonly asked: string[] } {
  const byKey = new Map(docs.map((d) => [keyHex(keyOf(d)), d]));
  const asked: string[] = [];
  return {
    asked,
    async *changesAfter(_database, since) {
      for (const change of changes) {
        if (compareTs(change.clusterTime, since) > 0) yield change;
      }
    },
    async documents(ns, keys) {
      await onDocuments();
      const found = new Map<string, Uint8Array>();
      for (const key of keys) {
        asked.push(`${ns} ${keyHex(key)}`);
        const d = ns === "app.users" ? byKey.get(keyHex(key)) : undefined;
        if (d !== undefined) found.set(keyHex(key), d);
      }
      return found;
    },
  };
}

const LIVE = [user(1), user(2), user(3, 1), user(4)];
const CHANGES = [
  write(2000, "app.users", user(3)),
  write(2100, "app.users", user(4)),
  write(2200, "app.users", user(5)),
];
const APPLIED: readonly SeedRow[] = [
  row("app.users", user(1)),
  row("app.users", user(2)),
  row("app.users", user(3, 1), 2000),
  row("app.users", user(4), 2100),
];

/** The sync schema the compare reads, with the bridge's own sync.delete_log DDL. */
async function applySchema(writer: SqlQueryable): Promise<void> {
  await applySyncSchema(writer);
  const statement = readFileSync(
    new URL("../../../sync-bridge/src/state/sync-schema.sql", import.meta.url),
    "utf8",
  )
    .split(/;[ \t]*$/m)
    .find((chunk) => /CREATE TABLE IF NOT EXISTS sync\.delete_log \(/.test(chunk));
  assert.ok(statement !== undefined, "the bridge schema must create sync.delete_log");
  await writer.query(statement);
}

async function seed(
  writer: SqlQueryable,
  rows: readonly SeedRow[],
  deletes: readonly { ns: string; doc: Uint8Array; t: number }[] = [],
): Promise<void> {
  await writer.query("TRUNCATE raw.docs");
  await writer.query("TRUNCATE sync.checkpoint_history");
  await writer.query("TRUNCATE sync.delete_log");
  await seedRawDocs(writer, rows);
  for (const { ns, doc: d, t } of deletes) {
    await writer.query(
      "INSERT INTO sync.delete_log (ns, id, cluster_time) VALUES ($1, $2, $3)",
      [ns, keyOf(d), clusterTimeOf(t, 1)],
    );
  }
  await writer.query(
    `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before)
     VALUES ($1, $2, pg_current_wal_insert_lsn())`,
    [clusterTimeOf(UNTIL.t, UNTIL.i), new Uint8Array([1])],
  );
}

function verify(
  reader: SqlQueryable,
  live: LiveSource,
  contractsDir: string,
  collections?: readonly string[],
): Promise<DeltaRun> {
  return runDeltaVerify(
    { live, target: sqlTargetReader(reader), changed: sqlChangedRowsReader(reader, { batchSize: 1 }) },
    {
      since: SINCE,
      until: UNTIL,
      database: "app",
      contractsDir,
      ...(collections === undefined ? {} : { collections }),
    },
  );
}

pgTest("through a read-only session: identical stores pass, a changed key missing or different fails, and no unchanged key is read", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  const contractsDir = mkdtempSync(join(tmpdir(), "compare-delta-pg-"));
  try {
    await applySchema(writer);

    await seed(writer, APPLIED);
    const live = liveDouble(LIVE, CHANGES);
    const pass = await verify(reader, live, contractsDir);
    assert.equal(pass.report.verdict, "PASS");
    assert.deepEqual(pass.diffs, []);
    assert.equal(pass.report.keys, 3);
    assert.equal(pass.report.absent, 1);
    for (const n of [1, 2]) {
      assert.equal(live.asked.includes(`app.users ${keyHex(keyOf(user(n)))}`), false);
    }

    await seed(writer, APPLIED.filter((r) => r.clusterTime !== clusterTimeOf(2100, 1)));
    const missing = await verify(reader, liveDouble(LIVE, CHANGES), contractsDir);
    assert.equal(missing.report.verdict, "FAIL");
    assert.deepEqual(
      missing.diffs.map((d) => [d.ns, d.path, d.kind]),
      [["app.users", "", "missing-in-target"]],
    );

    // The bridge missed user 3's update, so only the live side lists it.
    await seed(writer, [...APPLIED.slice(0, 2), row("app.users", user(3)), APPLIED[3]!]);
    const differs = await verify(reader, liveDouble(LIVE, CHANGES), contractsDir);
    assert.equal(differs.report.verdict, "FAIL");
    assert.deepEqual(
      differs.diffs.map((d) => [d.ns, d.path, d.kind]),
      [["app.users", "v", "value"]],
    );

    // The bridge deleted user 1, which Mongo never deleted: only its delete
    // log lists the key.
    await seed(writer, [APPLIED[1]!, APPLIED[2]!, APPLIED[3]!], [
      { ns: "app.users", doc: user(5), t: 2200 },
      { ns: "app.users", doc: user(1), t: 2500 },
    ]);
    const lost = await verify(reader, liveDouble(LIVE, CHANGES), contractsDir);
    assert.equal(lost.report.verdict, "FAIL");
    assert.deepEqual(
      lost.diffs.map((d) => [d.ns, d.path, d.kind]),
      [["app.users", "", "missing-in-target"]],
    );
    assert.equal(lost.report.target_keys_listed, 4);
  } finally {
    await reader.end();
    await writer.end();
    await db.drop();
    rmSync(contractsDir, { recursive: true, force: true });
  }
});

pgTest("a row a second session commits during the verify fails target-moved at the closing read", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  const contractsDir = mkdtempSync(join(tmpdir(), "compare-delta-pg-"));
  try {
    await applySchema(writer);
    await seed(writer, APPLIED);
    let wrote = false;
    const live = liveDouble(LIVE, CHANGES, async () => {
      if (wrote) return;
      wrote = true;
      await seedRawDocs(writer, [row("app.users", user(9), 4700)]);
    });
    const run = await verify(reader, live, contractsDir);
    assert.equal(run.report.target_keys_listed, 2);
    assert.equal(run.report.target_rows_after_until, 1);
    assert.equal(run.report.target_rows_after_since, 3);
    assert.equal(run.report.verdict, "FAIL");
    assert.deepEqual(run.report.reasons, ["target-moved"]);
  } finally {
    await reader.end();
    await writer.end();
    await db.drop();
    rmSync(contractsDir, { recursive: true, force: true });
  }
});

pgTest("through a read-only session, a Route A scope lists and counts only the wave's rows while the rest of the database keeps changing", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  const contractsDir = mkdtempSync(join(tmpdir(), "compare-delta-pg-"));
  try {
    await applySchema(writer);
    // A wave names contracted collections only: the wave's contract.
    copyFileSync(join(CODE_CONTRACTS, "users.json"), join(contractsDir, "users.json"));
    // The api still serves app.orders: one write before the in-window
    // barrier and one after it, both applied by the bridge.
    const serving = [write(3000, "app.orders", user(8)), write(4700, "app.orders", user(9))];
    await seed(writer, [
      ...APPLIED,
      row("app.orders", user(8), 3000),
      row("app.orders", user(9), 4700),
    ]);
    const live = liveDouble(LIVE, [...CHANGES, ...serving]);
    const scoped = await verify(reader, live, contractsDir, ["users"]);
    assert.equal(scoped.report.verdict, "PASS");
    assert.deepEqual(scoped.report.reasons, []);
    assert.equal(scoped.report.out_of_scope_changes, 2);
    assert.equal(scoped.report.target_keys_listed, 2);
    assert.equal(scoped.report.target_rows_after_since, 2);
    assert.equal(scoped.report.target_rows_after_until, 0);
    assert.equal(live.asked.some((key) => key.startsWith("app.orders")), false);
    assert.deepEqual(
      scoped.report.namespaces.map((n) => [n.ns, n.model]),
      [["app.users", "contract"]],
    );

    const whole = await verify(reader, liveDouble(LIVE, [...CHANGES, ...serving]), contractsDir);
    assert.equal(whole.report.verdict, "FAIL");
    assert.deepEqual(whole.report.reasons, ["changed-after-barrier", "diff", "target-moved"]);

    // A mistyped database still resolves the wave's contract (db: null), so
    // it would list nothing and pass: it is refused before the verdict reads.
    await assert.rejects(
      runDeltaVerify(
        { live, target: sqlTargetReader(reader), changed: sqlChangedRowsReader(reader) },
        { since: SINCE, until: UNTIL, database: "ap", contractsDir, collections: ["users"] },
      ),
      (error) => error instanceof DeltaInputError && error.code === "database-unknown",
    );
  } finally {
    await reader.end();
    await writer.end();
    await db.drop();
    rmSync(contractsDir, { recursive: true, force: true });
  }
});

pgTest("keysAfter pages one key at a time in COLLATE \"C\" byte order, every key once", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  try {
    await applySchema(writer);
    // Byte order puts upper case before lower case; a linguistic order would not.
    await seedRawDocs(writer, [
      row("app.a", user(2), 2000),
      row("app.B", user(1), 2000),
      row("app.Z_", user(3), 2000),
      row("app.a", user(1), 2000),
      row("app.a", user(7), 900),
      row("a.pp", user(5), 900),
    ]);
    const listed: string[] = [];
    for await (const { ns, key } of sqlChangedRowsReader(reader, { batchSize: 1 }).keysAfter(
      "raw.docs",
      clusterTimeOf(SINCE.t, SINCE.i),
    )) {
      listed.push(`${ns} ${keyHex(key)}`);
    }
    const k = (n: number) => keyHex(keyOf(user(n)));
    assert.deepEqual(listed, [
      `app.B ${k(1)}`,
      `app.Z_ ${k(3)}`,
      `app.a ${k(1)}`,
      `app.a ${k(2)}`,
    ]);

    // Scoped to two namespaces: the same order, the third one never listed.
    const scoped = sqlChangedRowsReader(reader, { batchSize: 1 });
    const since = clusterTimeOf(SINCE.t, SINCE.i);
    const inScope: string[] = [];
    for await (const { ns, key } of scoped.keysAfter("raw.docs", since, ["app.a", "app.B"])) {
      inScope.push(`${ns} ${keyHex(key)}`);
    }
    assert.deepEqual(inScope, [`app.B ${k(1)}`, `app.a ${k(1)}`, `app.a ${k(2)}`]);
    assert.equal(await scoped.countAfter("raw.docs", since, ["app.a", "app.B"]), 3n);
    assert.equal(await scoped.countAfter("raw.docs", since, ["app.b"]), 0n);

    // The database probe bounds app's rows by "app." and "app/" in the same
    // byte order, whenever they were written.
    for (const database of ["app", "a"]) {
      assert.equal(await scoped.databaseHasRows(database), true, database);
    }
    for (const database of ["ap", "App", "pp"]) {
      assert.equal(await scoped.databaseHasRows(database), false, database);
    }

    // The delete log pages over (ns, id, cluster_time): a key deleted twice
    // is listed twice, in the same byte order.
    await writer.query(
      "INSERT INTO sync.delete_log (ns, id, cluster_time) VALUES ($1, $2, $3), ($1, $2, $4), ($5, $2, $3)",
      ["app.a", keyOf(user(4)), clusterTimeOf(3000, 1), clusterTimeOf(2000, 1), "app.B"],
    );
    const deletes: string[] = [];
    for await (const { ns, key } of scoped.keysAfter("sync.delete_log", since)) {
      deletes.push(`${ns} ${keyHex(key)}`);
    }
    assert.deepEqual(deletes, [`app.B ${k(4)}`, `app.a ${k(4)}`, `app.a ${k(4)}`]);
    assert.equal(await scoped.countAfter("sync.delete_log", since, ["app.a"]), 2n);
  } finally {
    await reader.end();
    await writer.end();
    await db.drop();
  }
});
