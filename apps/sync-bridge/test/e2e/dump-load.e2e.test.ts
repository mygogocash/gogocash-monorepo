// A mongodump --oplog under write load, then the bridge streams from that
// dump's first oplog ts (#3018 capture-apply.dump-under-load; plan §14.2-B).
//
// The window is held open without timing: the case stops pulling the archive
// once HOLD_AFTER document bytes have arrived, while the rest of the
// incompressible pad is still to come, so the pipe holds mongodump inside
// its collection phase. mongodump takes the window's end only after that
// phase, so every write made during the hold must fall inside the window.
// Every collection the dump will see is created before it starts, and a
// fence write follows the DDL so the window never opens on one. Seeding
// typed tables from the dump (the D3 loader) stays pending. Synthetic data
// only; stderr from mongodump is never printed.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";

import { PGlite } from "@electric-sql/pglite";
import { BSON, type Db } from "mongodb";

import {
  archiveSource,
  compareTs,
  readArchive,
  type OplogTs,
} from "../../../../packages/data-model/src/archive/index.ts";
import { createApplier } from "../../src/apply/applier.ts";
import { createTransformRegistry } from "../../src/apply/transform-registry.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import { applySyncSchema, createCheckpointStore, tsToInt64 } from "../../src/state/store.ts";
import { dumpRs0, killDumps, missingDump, DUMP_CONTAINER, type Dump } from "../support/mongodump.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { capture, endMarker, hasMarker, operationTimeOf, type Rs0 } from "../rs0/harness.ts";
import { e2eTest } from "./e2e-test.ts";

const DUMP_REQUIRED = DUMP_CONTAINER !== undefined || process.env.SYNC_BRIDGE_REQUIRE_DUMP === "1";
const LIVE = 8;
const AFTER = 2;
const KiB = 1024;
const MiB = 1024 * KiB;
/** Document bytes read before the hold. */
const HOLD_AFTER = 256 * KiB;
/** 1 MiB incompressible padding documents: more than pipe and docker-exec buffers. */
const PAD_DOCS = 16;

after(() => killDumps());

function dumpTest(name: string, body: (rs: Rs0) => Promise<void>, timeout = 300_000): void {
  const why = missingDump();
  if (why !== null && !DUMP_REQUIRED) {
    test(name, { skip: why }, () => {});
    return;
  }
  e2eTest(
    name,
    async (rs) => {
      if (why !== null) assert.fail(`a dump is required but ${why}`);
      await body(rs);
    },
    timeout,
  );
}

async function write(db: Db, coll: string, id: string, n: number): Promise<OplogTs> {
  const reply = await db.command({ insert: coll, documents: [{ _id: id, n }] });
  return operationTimeOf(reply);
}

function inWindow(at: OplogTs, first: OplogTs, last: OplogTs): boolean {
  return compareTs(at, first) >= 0 && compareTs(at, last) <= 0;
}

/** Create the dump's collections, fence the DDL, then seed incompressible pad. */
async function seedPad(rs: Rs0, db: Db, collections: readonly string[]): Promise<void> {
  for (const name of collections) await rs.createCollection(db, name);
  await write(db, "pad", "fence", 0);
  for (let n = 0; n < PAD_DOCS; n += 1) {
    await db.collection("pad").insertOne({ _id: `pad-${n}` as never, blob: randomBytes(MiB) });
  }
}

/**
 * Pull the archive until HOLD_AFTER document bytes, run `hold` with mongodump
 * still in its collection phase, then drain the rest. Fails if the dump ends
 * before the hold or holds no oplog entries.
 */
async function heldDump(dump: Dump, hold: () => Promise<void>): Promise<{ first: OplogTs; last: OplogTs; oplogEntries: number }> {
  let pulled = 0;
  let held = false;
  let first: OplogTs | null = null;
  let last: OplogTs | null = null;
  let oplogEntries = 0;
  try {
    for await (const event of readArchive(archiveSource(dump.stdout))) {
      if (event.kind === "document") {
        pulled += event.bytes.length;
        if (!held && pulled >= HOLD_AFTER) {
          held = true;
          await hold();
        }
      } else if (event.kind === "oplog") {
        oplogEntries += 1;
        first ??= event.markers.ts;
        last = event.markers.ts;
      }
    }
    await dump.done;
  } catch (error) {
    killDumps();
    throw error;
  }
  assert.ok(held, "the dump ended before the hold point");
  assert.ok(first !== null && last !== null, "the dump holds oplog entries");
  return { first, last, oplogEntries };
}

dumpTest(
  "a dump under load: writes during mongodump --oplog sit in the oplog window and in the archive",
  async (rs) => {
    const db = rs.database("dump_live");
    await seedPad(rs, db, ["w", "pad"]);
    const live: { id: string; at: OplogTs }[] = [];
    const { first, last, oplogEntries } = await heldDump(await dumpRs0(rs), async () => {
      for (let n = 0; n < LIVE; n += 1) {
        const id = `live-${n}`;
        live.push({ id, at: await write(db, "w", id, n) });
      }
      const session = rs.client.startSession();
      try {
        session.startTransaction({ writeConcern: { w: "majority" } });
        await db.collection("w").insertOne({ _id: "txn-0" as never, n: 100 }, { session });
        await db.collection("w").insertOne({ _id: "txn-1" as never, n: 101 }, { session });
        await session.commitTransaction();
      } finally {
        await session.endSession();
      }
      live.push({ id: "txn-0", at: await write(db, "w", "txn-fence", 102) });
    });
    assert.ok(oplogEntries >= LIVE, `${oplogEntries} oplog entries`);
    for (const row of live) {
      assert.ok(inWindow(row.at, first, last), "a write during the dump is outside the oplog window");
    }
  },
);

dumpTest(
  "the bridge streams from the dump's first oplog ts and the mirror equals the source with 0 diffs",
  async (rs) => {
    const db = rs.database("dump_stream");
    await seedPad(rs, db, ["docs", "_markers", "pad"]);
    const ns = `${db.databaseName}.docs`;
    const { first } = await heldDump(await dumpRs0(rs), async () => {
      for (let n = 0; n < LIVE; n += 1) await write(db, "docs", `live-${n}`, n);
    });

    for (let n = 0; n < AFTER; n += 1) await write(db, "docs", `after-${n}`, n);
    const end = await endMarker(db);

    const pg = new PGlite();
    try {
      const sql = pgliteSqlClient(pg);
      await applySyncSchema(sql);
      await createCheckpointStore(sql).init({ startAt: first, t0: first });
      const applier = createApplier({
        sql,
        registry: createTransformRegistry(),
        images: createSnapshotImageReader(db),
      });
      const { groups } = await capture(db, { kind: "archive", startAt: first }, (seen) => hasMarker(seen, db, end.id));
      for (const group of groups) await applier.apply(group);

      const source = (await db.collection("docs").find({}, { raw: true, sort: { _id: 1 } }).toArray()) as unknown as Uint8Array[];
      assert.equal(source.length, LIVE + AFTER);
      const mirrored = await sql.query<{ id: Uint8Array; doc: Uint8Array }>(
        "SELECT id, doc FROM raw.docs WHERE ns = $1::text ORDER BY id",
        [ns],
      );
      assert.equal(mirrored.rows.length, source.length, "raw.docs count differs from the source");
      let diffs = 0;
      for (const raw of source) {
        const bytes = new Uint8Array(raw);
        const key = BSON.serialize({ _id: BSON.deserialize(bytes)._id });
        const row = mirrored.rows.find((candidate) => Buffer.from(candidate.id).equals(Buffer.from(key)));
        if (row === undefined || !Buffer.from(row.doc).equals(Buffer.from(bytes))) diffs += 1;
      }
      assert.equal(diffs, 0, `${diffs} documents differ`);
      const stored = await sql.query<{ t0: bigint }>("SELECT t0 FROM sync.checkpoint WHERE id = 1");
      assert.equal(stored.rows[0]?.t0, tsToInt64(first));
    } finally {
      await pg.close();
    }
  },
);
