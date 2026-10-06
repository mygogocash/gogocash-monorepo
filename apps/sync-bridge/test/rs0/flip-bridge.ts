// The forward bridge and the reverse consumer on one split namespace, for the
// flip and rollback planners' rs0 suites (#3016 V6b, V6c). Writes on the
// suite's single-node replica set reach the forward applier through the real
// stream and Grouper (as ./ownership.rs0.test.ts drives it), applied on
// in-process PGlite to the D1 commerce_carts tables under the synthetic split
// spec with V1's capture installed; the consumer reads them back through the
// R1 row reader and the D2 toMongo and writes Mongo through the production
// writer. The consumer records write-ahead intents; the forward applier's
// OwnedEventSink is the stray detector, so an echo race on the real stream
// is not a stray (#3018 reverse.echo-race). The install's grants are applied
// with every group Mongo-owned, and the barrier is written as ops-run's
// sync-barrier step writes it. Every document is synthetic; nothing here
// prints a value.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { BSON, type Collection, type Db, type Document } from "mongodb";

import { compareTs, type OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { equivalentV1 } from "../../../../packages/data-model/src/index.ts";
import { createApplier, type ApplierHooks, type ApplyGroup } from "../../src/apply/applier.ts";
import type { TypedTarget } from "../../src/apply/bind.ts";
import type { OwnedEventSink } from "../../src/apply/ownership.ts";
import { decodeEvent } from "../../src/capture/decode.ts";
import { changeEventOf, type BridgeChange } from "../../src/capture/fold.ts";
import { Grouper } from "../../src/capture/grouper.ts";
import { createSnapshotImageReader } from "../../src/capture/image-read.ts";
import type { Barrier } from "../../src/flip/barrier.ts";
import { applyFlipGrants, MANIFEST_ROLES } from "../../src/flip/grants.ts";
import { objectIdKey, toMongoCodec } from "../../src/reverse/codec.ts";
import { createReverseConsumer, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import { applyMirrorWritesSchema } from "../../src/reverse/echo/ledger.ts";
import type { MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { createPathsHasher } from "../../src/reverse/echo/paths-hash.ts";
import { createMongoReverseTarget } from "../../src/reverse/mongo-writer.ts";
import { createReadRows } from "../../src/reverse/read-rows.ts";
import { createStrayForward } from "../../src/reverse/stray/forward-sink.ts";
import { applyStrayWritesSchema } from "../../src/reverse/stray/schema.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
import { createCheckpointStore } from "../../src/state/store.ts";
import { checkpointOf, prepareContractTables } from "../support/applier-suite.ts";
import { cartDoc, memorySink, ownershipRegistry, prepareCartTables, type Cart } from "../support/ownership-suite.ts";
import { pgliteSqlClient } from "../support/pglite.ts";
import { STRAY_KEY } from "../support/stray-forward-suite.ts";
import { capture, endMarker, hasMarker, marker, operationTimeOf, type Rs0 } from "./harness.ts";

export const COLL = "commerce_carts";
/** The app role the planners are given; it writes the cart tables until a rollback fences it. */
export const APP_ROLE = "app_rw";

/** Every value as its BSON wrapper, so a document written back keeps its types and order. */
const RAW = { promoteValues: false, promoteBuffers: false, promoteLongs: false, bsonRegExp: true } as const;
export const docOf = (idHex: string, cart: Cart = {}): Document => BSON.deserialize(cartDoc(idHex, cart), RAW);

/** The split spec's groups as top-level Mongo fields (../support/ownership-suite.ts cartSpec). */
const SPLIT: Readonly<Record<string, readonly string[]>> = {
  status: ["status"],
  totals: ["subtotal_amount"],
  items: ["items"],
};

/**
 * PGlite has one session. The consumer records write-ahead intents with
 * `sql.query` while its batch holds `sql.transaction`, so those statements
 * must ride the open transaction instead of waiting on the engine lock.
 * On a pool this is unnecessary: intents use a second connection.
 */
function sharingSql(inner: SqlClient): SqlClient {
  let active: SqlQueryable | null = null;
  return {
    query: (text, params) => (active ?? inner).query(text, params),
    transaction: (fn) =>
      inner.transaction(async (tx) => {
        const previous = active;
        active = tx;
        try {
          return await fn(tx);
        } finally {
          active = previous;
        }
      }),
  };
}

export interface FlipBridge {
  readonly db: Db;
  readonly ns: string;
  readonly coll: Collection<Document>;
  readonly sql: SqlClient;
  readonly spec: MirrorSpec;
  readonly consumer: ReverseConsumer;
  /** What the owned-event sink heard, in stream order. */
  readonly heard: () => (readonly [string | null, readonly string[]])[];
  /**
   * Reads the stream from the stored checkpoint to a fresh end marker and
   * applies every group, with a new applier (a restart: nothing is kept from
   * an earlier call). A hook's throw rolls its group back and ends the call.
   */
  sync(hooks?: ApplierHooks): Promise<void>;
  /** The insert ops-run's sync-barrier step sends; the barrier as B1 takes it. */
  writeBarrier(): Promise<Barrier>;
  /** Whether Mongo's document equals the one Postgres holds, under relation v1. */
  equivalent(idHex: string): Promise<boolean>;
  close(): Promise<void>;
}

/** The groups with the decoded changes each carried; events at or before T0 belong to no group. */
function withChanges(groups: readonly ApplyGroup[], events: readonly ReturnType<typeof decodeEvent>[], t0: OplogTs): ApplyGroup[] {
  let k = 0;
  return groups.map((group) => {
    const changes: BridgeChange[] = [];
    while (k < events.length) {
      const event = events[k]!;
      k += 1;
      if (event.clusterTime !== null && compareTs(event.clusterTime, t0) <= 0) continue;
      const change = changeEventOf(event, event.operationType ?? "");
      if (change !== null) changes.push(change);
      if (Buffer.from(event.token).equals(group.resumeToken)) break;
    }
    return { ...group, changes };
  });
}

/** A barrier _id of the shape ops-run writes: the UTC second and 32 random bits. */
function barrierId(): string {
  const iso = new Date().toISOString();
  const second = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}T${iso.slice(11, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`;
  return `barrier-${second}-${randomBytes(4).toString("hex")}`;
}

export async function openFlipBridge(rs: Rs0, prefix: string): Promise<FlipBridge> {
  const db = rs.database(prefix);
  await rs.createCollection(db, COLL);
  await rs.createCollection(db, "_markers");
  await rs.createCollection(db, "sync_barrier");
  const ns = `${db.databaseName}.${COLL}`;
  const start = await marker(db);
  const pg = new PGlite();
  const sql = sharingSql(pgliteSqlClient(pg));
  await prepareContractTables(sql);
  await createCheckpointStore(sql).init({ startAt: start.at, t0: start.at });
  const spec = await prepareCartTables(sql, ns);
  await applyMirrorWritesSchema(sql);
  await applyStrayWritesSchema(sql);
  const { forward, reverse, functionOwner } = MANIFEST_ROLES;
  for (const role of [forward, reverse, functionOwner, APP_ROLE]) await sql.query(`CREATE ROLE ${role} NOLOGIN`);
  const tables = [spec.table, ...(spec.children ?? []).map((child) => child.table)]
    .map((table) => `"${spec.schema}"."${table}"`)
    .join(", ");
  await sql.query(`GRANT USAGE ON SCHEMA "${spec.schema}" TO ${APP_ROLE}`);
  await sql.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${tables} TO ${APP_ROLE}`);
  await sql.transaction((tx) => applyFlipGrants(tx, [spec], MANIFEST_ROLES));

  const registry = ownershipRegistry();
  const target = registry.resolve(ns) as TypedTarget;
  const fields = target.model.slots.map((slot) => slot.name).filter((name) => name !== "_id");
  const split = new Set(Object.values(SPLIT).flat());
  const paths = { ...SPLIT, core: [...new Set(fields.filter((name) => !split.has(name)))] };
  const hasher = createPathsHasher(STRAY_KEY);
  const consumer = createReverseConsumer({
    sql,
    target: createMongoReverseTarget(rs.client, { timeoutMS: 30_000 }),
    namespaces: [{ mirror: spec, paths, codec: toMongoCodec(target.model, createReadRows(target), objectIdKey) }],
    intents: { sql, hasher },
  });
  const { sink: memory, events } = memorySink();
  const stray = createStrayForward({
    mirrors: [spec],
    paths: { [ns]: paths },
    key: STRAY_KEY,
    registry,
  });
  const sink: OwnedEventSink = {
    async record(tx, event) {
      await memory.record(tx, event);
      await stray.sink.record(tx, event);
    },
  };
  const images = createSnapshotImageReader(db);

  return {
    db,
    ns,
    coll: db.collection<Document>(COLL),
    sql,
    spec,
    consumer,
    heard: () => events.filter((event) => event.ns === ns).map((event) => [event.op, [...event.paths]] as const),
    async sync(hooks) {
      const applier = createApplier({ sql, registry, images, ownership: { mirrors: [spec], sink }, ...(hooks ? { hooks } : {}) });
      const end = await endMarker(db);
      const stored = (await checkpointOf(sql)).resume_token;
      const { groups, batches } = await capture(
        db,
        stored === null ? { kind: "archive", startAt: start.at } : { kind: "resume", token: stored },
        (seen) => hasMarker(seen, db, end.id),
        { grouper: new Grouper({ t0: start.at }) },
      );
      const decoded = batches.flatMap((batch) => batch.events.map((bytes) => decodeEvent(bytes)));
      for (const group of withChanges(groups, decoded, start.at)) await applier.apply(group);
    },
    async writeBarrier() {
      const id = barrierId();
      const reply = await db.command({
        insert: "sync_barrier",
        documents: [{ _id: id, at: new Date() }],
        ordered: true,
        writeConcern: { w: "majority" },
      });
      return { database: db.databaseName, id, clusterTime: operationTimeOf(reply) };
    },
    async equivalent(idHex) {
      const stored = await db.collection(COLL).findOne({ _id: docOf(idHex)._id }, { raw: true });
      assert.ok(stored !== null, "Mongo holds the document");
      const codec = toMongoCodec(target.model, createReadRows(target), objectIdKey);
      const image = await sql.transaction(async (tx) => {
        await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
        return codec.read(tx, idHex);
      });
      assert.ok(image !== null, "Postgres holds the document");
      return equivalentV1(new Uint8Array(stored as unknown as Uint8Array), image).equal;
    },
    close: () => pg.close(),
  };
}
