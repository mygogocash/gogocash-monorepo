/**
 * The §7.4 withheld-event hook on a real rs0 stream (#3017 / #3018
 * ops.canary-manifest). Three synthetic `sync_canary` documents are planted
 * in the plan's three modes; the grouper holds back one event per canary;
 * applying the groups on in-process PGlite leaves raw.docs in the planted
 * states the nightly compare reports. A control write outside the plan still
 * applies. Nothing here prints a value.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON, Int32, ObjectId, type Db } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { createApplier } from "../../src/apply/applier.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import {
  CANARY_COLLECTION,
  CANARY_PLAN_FORMAT,
  loadCanaryWithhold,
  type CanaryMode,
} from "../../src/canary/withhold.ts";
import { Grouper } from "../../src/capture/grouper.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, marker, rs0Test, type Rs0 } from "./harness.ts";

const NIGHT = "2026-10-06";
const INSERT_HEX = "a1".repeat(12);
const UPDATE_HEX = "a2".repeat(12);
const DELETE_HEX = "a3".repeat(12);
const CONTROL_HEX = "a4".repeat(12);

const MODES: readonly { hex: string; mode: CanaryMode }[] = [
  { hex: INSERT_HEX, mode: "withheld-insert" },
  { hex: UPDATE_HEX, mode: "withheld-update" },
  { hex: DELETE_HEX, mode: "withheld-delete" },
];

let dir: string;
before(() => {
  dir = mkdtempSync(join(tmpdir(), "canary-rs0-"));
});
after(() => rmSync(dir, { recursive: true, force: true }));

function expectOf(mode: CanaryMode): { target: "raw"; path: string; kind: string } {
  switch (mode) {
    case "withheld-insert":
      return { target: "raw", path: "", kind: "missing-in-target" };
    case "withheld-update":
      return { target: "raw", path: "v", kind: "value" };
    case "withheld-delete":
      return { target: "raw", path: "", kind: "extra-in-target" };
    default: {
      const exhaustive: never = mode;
      return exhaustive;
    }
  }
}

function plantedDoc(hex: string, n: number, v: number) {
  return {
    _id: new ObjectId(hex),
    night: NIGHT,
    n: new Int32(n),
    v: new Int32(v),
  };
}

function planText(ns: string): string {
  return `${JSON.stringify({
    format: CANARY_PLAN_FORMAT,
    night: NIGHT,
    ns,
    canaries: MODES.map((canary, k) => ({
      id: `objectId:${canary.hex}`,
      mode: canary.mode,
      document: {
        _id: { $oid: canary.hex },
        night: NIGHT,
        n: { $numberInt: String(k) },
        v: { $numberInt: "0" },
      },
      update: canary.mode === "withheld-update" ? { $set: { v: { $numberInt: "1" } } } : null,
      expect: expectOf(canary.mode),
    })),
  })}\n`;
}

async function store(startAt: OplogTs): Promise<{ sql: SqlClient; close: () => Promise<void> }> {
  const db = new PGlite();
  const sql = pgliteSqlClient(db);
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt, t0: startAt });
  return { sql, close: () => db.close() };
}

async function rawOf(sql: SqlClient, ns: string, documentKey: Uint8Array): Promise<Uint8Array | undefined> {
  const { rows } = await sql.query<{ doc: Uint8Array }>(
    "SELECT doc FROM raw.docs WHERE ns = $1::text AND id = $2::bytea",
    [ns, documentKey],
  );
  return rows[0] === undefined ? undefined : new Uint8Array(rows[0].doc);
}

function sameBytes(actual: Uint8Array | undefined, expected: Uint8Array, label: string): void {
  assert.ok(actual !== undefined, `${label}: no raw.docs row`);
  assert.ok(
    Buffer.from(actual).equals(Buffer.from(expected)),
    `${label}: bytes differ (${actual.length} vs ${expected.length})`,
  );
}

async function sourceBytes(db: Db, coll: string, filter: object): Promise<Uint8Array | null> {
  const raw = await db.collection(coll).findOne(filter, { raw: true });
  return raw === null ? null : new Uint8Array(raw as unknown as Uint8Array);
}

rs0Test("the withheld-event hook holds back one sync_canary event per mode; a control write still applies", async (rs: Rs0) => {
  const db = rs.database("canary");
  await rs.createCollection(db, CANARY_COLLECTION);
  await rs.createCollection(db, "control");
  await rs.createCollection(db, "_markers");
  const ns = `${db.databaseName}.${CANARY_COLLECTION}`;
  const controlNs = `${db.databaseName}.control`;
  const planPath = join(dir, `${db.databaseName}.json`);
  writeFileSync(planPath, planText(ns));
  const hook = loadCanaryWithhold(planPath, { database: db.databaseName });
  assert.equal(hook.count, 3);

  const canary = db.collection(CANARY_COLLECTION);
  const control = db.collection("control");
  const begin = await marker(db);

  await canary.insertOne(plantedDoc(INSERT_HEX, 0, 0));
  await canary.insertOne(plantedDoc(UPDATE_HEX, 1, 0));
  await canary.updateOne({ _id: new ObjectId(UPDATE_HEX) }, { $set: { v: new Int32(1) } });
  await canary.insertOne(plantedDoc(DELETE_HEX, 2, 0));
  await canary.deleteOne({ _id: new ObjectId(DELETE_HEX) });
  await control.insertOne({ _id: new ObjectId(CONTROL_HEX), v: 0 });

  const end = await endMarker(db);
  const { groups } = await capture(db, { kind: "archive", startAt: begin.at }, (seen) => hasMarker(seen, db, end.id), {
    grouper: new Grouper({ withhold: hook.matches.bind(hook) }),
  });

  const canaryResults = groups.flatMap((group) => group.results.filter((result) => result.ns === ns));
  const canaryOps = groups.flatMap((group) => group.opCounts.filter((row) => row.ns === ns));
  assert.equal(
    canaryResults.filter((result) => Buffer.from(result.documentKey).equals(BSON.serialize({ _id: new ObjectId(INSERT_HEX) }))).length,
    0,
    "the withheld insert is not folded",
  );
  assert.equal(
    canaryOps.some((row) => row.op === "insert" && row.events > 0) ||
      canaryResults.some((result) => result.kind === "upsert"),
    true,
    "the update and delete canaries' inserts still fold",
  );

  const { sql, close } = await store(begin.at);
  try {
    const applier = createApplier({
      sql,
      registry: createTransformRegistry(),
      images: createSnapshotImageReader(db),
    });
    for (const group of groups) await applier.apply(group);

    const insertKey = BSON.serialize({ _id: new ObjectId(INSERT_HEX) });
    const updateKey = BSON.serialize({ _id: new ObjectId(UPDATE_HEX) });
    const deleteKey = BSON.serialize({ _id: new ObjectId(DELETE_HEX) });
    const controlKey = BSON.serialize({ _id: new ObjectId(CONTROL_HEX) });

    assert.equal(await rawOf(sql, ns, insertKey), undefined, "withheld-insert: missing-in-target");
    sameBytes(await rawOf(sql, ns, updateKey), BSON.serialize(plantedDoc(UPDATE_HEX, 1, 0)), "withheld-update: v stays 0");
    sameBytes(await rawOf(sql, ns, deleteKey), BSON.serialize(plantedDoc(DELETE_HEX, 2, 0)), "withheld-delete: extra-in-target");
    const controlSource = await sourceBytes(db, "control", { _id: new ObjectId(CONTROL_HEX) });
    assert.ok(controlSource !== null, "Mongo holds the control write");
    sameBytes(await rawOf(sql, controlNs, controlKey), controlSource, "a control write applies");

    const mongoInsert = await sourceBytes(db, CANARY_COLLECTION, { _id: new ObjectId(INSERT_HEX) });
    const mongoUpdate = await sourceBytes(db, CANARY_COLLECTION, { _id: new ObjectId(UPDATE_HEX) });
    const mongoDelete = await sourceBytes(db, CANARY_COLLECTION, { _id: new ObjectId(DELETE_HEX) });
    assert.ok(mongoInsert !== null, "Mongo holds the withheld insert");
    assert.ok(mongoUpdate !== null, "Mongo holds the updated canary");
    assert.equal(mongoDelete, null, "Mongo no longer holds the deleted canary");
    assert.equal(Number(BSON.deserialize(mongoUpdate).v), 1, "Mongo v is 1");
    assert.equal(Number(BSON.deserialize((await rawOf(sql, ns, updateKey))!).v), 0, "raw.docs v stayed 0");

    const withheldOnly = groups.filter((group) => group.eventCount > 0 && group.changes.length === 0);
    assert.ok(withheldOnly.length >= 1, "a withheld-only group closed");
    const history = await sql.query<{ resume_token: Uint8Array }>(
      "SELECT resume_token FROM sync.checkpoint_history",
    );
    for (const group of withheldOnly) {
      assert.ok(
        history.rows.some((row) => Buffer.from(row.resume_token).equals(Buffer.from(group.resumeToken))),
        "a withheld-only group still advances the checkpoint",
      );
    }
  } finally {
    await close();
  }
});
