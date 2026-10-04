// The in-window delta verify (#3011, #3017) on a real postgres:17: through a
// read-only session, with a second session that moves the target mid-run (the
// path PGlite cannot run, because it has one session), and the keyset paging
// in COLLATE "C" byte order. The fenced Mongo is a synthetic stand-in.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  compareTs,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import { keyHex } from "../../src/compare/key.ts";
import { sqlTargetReader } from "../../src/compare/target.ts";
import {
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

async function seed(writer: SqlQueryable, rows: readonly SeedRow[]): Promise<void> {
  await writer.query("TRUNCATE raw.docs");
  await writer.query("TRUNCATE sync.checkpoint_history");
  await seedRawDocs(writer, rows);
  await writer.query(
    `INSERT INTO sync.checkpoint_history (group_max_cluster_time, resume_token, lsn_before)
     VALUES ($1, $2, pg_current_wal_insert_lsn())`,
    [clusterTimeOf(UNTIL.t, UNTIL.i), new Uint8Array([1])],
  );
}

function verify(reader: SqlQueryable, live: LiveSource, contractsDir: string): Promise<DeltaRun> {
  return runDeltaVerify(
    { live, target: sqlTargetReader(reader), changed: sqlChangedRowsReader(reader) },
    { since: SINCE, until: UNTIL, database: "app", contractsDir },
  );
}

pgTest("through a read-only session: identical stores pass, a changed key missing or different fails, and no unchanged key is read", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  const contractsDir = mkdtempSync(join(tmpdir(), "compare-delta-pg-"));
  try {
    await applySyncSchema(writer);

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
    await applySyncSchema(writer);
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

pgTest("keysAfter pages one key at a time in COLLATE \"C\" byte order, every key once", async () => {
  const db = await freshDatabase();
  const writer = await db.connect();
  const reader = await db.connect({ readOnly: true });
  try {
    await applySyncSchema(writer);
    // Byte order puts upper case before lower case; a linguistic order would not.
    await seedRawDocs(writer, [
      row("app.a", user(2), 2000),
      row("app.B", user(1), 2000),
      row("app.Z_", user(3), 2000),
      row("app.a", user(1), 2000),
      row("app.a", user(7), 900),
    ]);
    const listed: string[] = [];
    for await (const { ns, key } of sqlChangedRowsReader(reader, { batchSize: 1 }).keysAfter(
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
  } finally {
    await reader.end();
    await writer.end();
    await db.drop();
  }
});
