// The empty-oplog fallback on PGlite (#3020 S4; plan §6.1, runbook section 5
// step 3): snapshot rows carry _src_ts = the start (snapshotSrcTs), and the
// first group the stream delivers, at a clusterTime at or after the start,
// applies without tripping the regression guard. The grouper's T0 rule, with
// T0 equal to the start, skips no real event. Every value is synthetic.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { PGlite } from "@electric-sql/pglite";

import type { OplogTs } from "../../../packages/data-model/src/archive/oplog.ts";
import { createApplier, HaltError } from "../src/apply/applier.ts";
import { Grouper } from "../src/capture/grouper.ts";
import { parseArchiveMeta, type ArchiveBounds } from "../src/config.ts";
import { createCheckpointStore, snapshotSrcTs, tsToInt64 } from "../src/state/store.ts";
import {
  groupOf,
  historyOf,
  keyOf,
  NS,
  prepareDatabase,
  RAW_NS,
  rawDocsOf,
  siweDoc,
  testRegistry,
  upsertOf,
} from "./support/applier-suite.ts";
import { batch, event } from "./support/events.ts";
import { pgliteSqlClient } from "./support/pglite.ts";

const KEY = "mongo/gogocash-preview-2026-10-03T030000Z.archive.gz";
const EMPTY_META = JSON.stringify({ schema: "archive-meta/v1", namespaces: [], oplog: { entries: 0, first_ts: null, last_ts: null } });
const ID_RAW = "65a0000000000000000000c1";
const ID_SIWE = "65a0000000000000000000c2";

/** The fallback bounds exactly as init derives them. */
const BOUNDS: ArchiveBounds = parseArchiveMeta(EMPTY_META, KEY);

/** A store initialised from the fallback bounds, with snapshot rows seeded the way the loader seeds them. */
async function seeded() {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await prepareDatabase(sql);
  // prepareDatabase initialises an archive-oplog checkpoint; replace it with the fallback one.
  await sql.query("DELETE FROM sync.checkpoint");
  await createCheckpointStore(sql).init({ startAt: BOUNDS.startAt, t0: BOUNDS.t0, mode: BOUNDS.mode });
  const srcTs = snapshotSrcTs(BOUNDS);
  for (const [ns, id] of [
    [RAW_NS, ID_RAW],
    [NS, ID_SIWE],
  ] as const) {
    const doc = siweDoc(id, "snapshot-nonce");
    await sql.query(
      `INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256)
       VALUES ($1::text, $2::bytea, $3::bytea, $4::bigint, $5::bytea, $6::bytea)`,
      [ns, keyOf(id), doc, srcTs, new Uint8Array([5, 0, 0, 0, 0]), new Uint8Array(createHash("sha256").update(doc).digest())],
    );
  }
  return { db, sql };
}

test("the fallback start is the key's time minus 10 minutes with increment 0, and T0 is the start", () => {
  const start: OplogTs = { t: Date.UTC(2026, 9, 3, 3, 0, 0) / 1000 - 600, i: 0 };
  assert.deepEqual(BOUNDS, { startAt: start, t0: start, mode: "empty-oplog-fallback" });
  assert.equal(snapshotSrcTs(BOUNDS), tsToInt64(start));
});

test("a first group at the earliest real clusterTime after the start applies over the snapshot rows", async () => {
  const { db, sql } = await seeded();
  const applier = createApplier({ sql, registry: testRegistry() });
  // A real oplog entry has an increment of at least 1, so this is the first
  // clusterTime the stream can deliver at the start's second.
  const first: OplogTs = { t: BOUNDS.startAt.t, i: 1 };
  await applier.apply(
    groupOf(first, 1, [upsertOf(RAW_NS, ID_RAW, siweDoc(ID_RAW, "streamed")), upsertOf(NS, ID_SIWE, siweDoc(ID_SIWE, "streamed"))]),
  );
  const rows = await rawDocsOf(sql);
  assert.deepEqual(
    rows.map((row) => row.ct),
    [tsToInt64(first), tsToInt64(first)],
  );
  assert.equal((await historyOf(sql)).length, 1);
  // A later group keeps applying.
  await applier.apply(groupOf({ t: BOUNDS.startAt.t + 30, i: 2 }, 2, [upsertOf(RAW_NS, ID_RAW, siweDoc(ID_RAW, "later"))]));
  assert.equal((await historyOf(sql)).length, 2);
  await db.close();
});

test("negative control: a clusterTime before the start would regress the snapshot rows", async () => {
  const { db, sql } = await seeded();
  const applier = createApplier({ sql, registry: testRegistry() });
  await assert.rejects(
    applier.apply(groupOf({ t: BOUNDS.startAt.t - 1, i: 9 }, 1, [upsertOf(RAW_NS, ID_RAW, siweDoc(ID_RAW, "early"))])),
    (error: unknown) => error instanceof HaltError && error.code === "src-ts-regressed",
  );
  assert.equal((await historyOf(sql)).length, 0);
  await db.close();
});

test("with T0 equal to the start, the grouper skips no event the stream can deliver", () => {
  const grouper = new Grouper({ t0: BOUNDS.t0 });
  const groups = grouper.push(batch([event({ ct: [BOUNDS.startAt.t, 1], id: "a" })], "past"));
  assert.equal(groups.length, 1);
  assert.equal(grouper.skippedGroups, 0);
});
