// rs0 tier (#3046): real mongodump archives from a disposable single-node
// replica set, checked against the server's own oracles. Run it with
// `npm run test:rs0`; harness.ts picks the target (a local mongod, a loopback
// URI or the compose project) and skips, or under DATA_MODEL_REQUIRE_RS0=1
// fails, when there is none.
//
// (a) needs a mongod only: the real oplog layout of a transaction too large
//     for one entry, read through the reader's oplogMarkers.
// (b) to (f) need mongodump: the three format assumptions of src/archive
//     (whole-stream gzip, the oplog namespace db "" / collection "oplog", an
//     EOF header for an empty collection), the idle and no-oplog sections, and
//     writes, a multi-entry transaction and a transaction of near-limit
//     documents committed inside the dump's own oplog window.
//
// The window is held open without timing: the case stops pulling the archive
// once 4 MiB of documents have arrived, while most of 80 MiB of
// incompressible padding is still to come, so the pipe holds mongodump inside
// its collection phase. mongodump takes the window's end only after that phase,
// so every write made during the hold must fall inside the window. A write
// outside it fails the case with timestamps only. Every collection a dump
// will see is created before the dump starts, because a DDL entry inside the
// window fails mongodump --oplog, and a fence write follows the DDL so the
// window never opens on one. Data is synthetic; nothing prints a value.

import { randomBytes } from "node:crypto";
import { gunzipSync } from "node:zlib";

import { BSON } from "bson";
import {
  Binary,
  BSONRegExp,
  BSONSymbol,
  Code,
  Decimal128,
  Double,
  Int32,
  Long,
  MaxKey,
  MinKey,
  ObjectId,
  Timestamp,
  UUID,
  type ClientSession,
  type Db,
  type Document,
  type MongoClient,
} from "mongodb";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  type TestContext,
} from "vitest";

import {
  ARCHIVE_MAGIC,
  ArchiveError,
  MAX_FRAME,
  archiveSource,
  compareTs,
  oplogMarkers,
  readArchive,
  summarizeArchive,
  type ArchiveEvent,
  type ArchiveSummary,
  type OplogMarkers,
  type OplogSummary,
  type OplogTs,
} from "../../src/archive/index.ts";
import { formatObservations } from "../fixtures/archive-headers.ts";
import {
  NO_MONGODUMP,
  NO_TARGET,
  REQUIRED,
  openRs0,
  recordObservation,
  type Dump,
  type Rs0Target,
} from "./harness.ts";

const KiB = 1024;
const MiB = 1024 * KiB;
/** Document bytes read before the hold. */
const HOLD_AFTER = 4 * MiB;
/** 1 MiB incompressible padding documents: far more than any pipe buffers. */
const PAD_DOCS = 80;
const WRITES = 64;

let target: Rs0Target | null = null;

beforeAll(async () => {
  target = await openRs0();
  if (target !== null) await fence(target.client);
}, 180_000);

afterAll(async () => {
  await target?.close();
}, 60_000);

/** The run's target, or a skip (a failure under DATA_MODEL_REQUIRE_RS0=1). */
function need(ctx: TestContext, what: "mongod" | "mongodump"): Rs0Target {
  if (target === null) {
    if (REQUIRED) throw new Error(`DATA_MODEL_REQUIRE_RS0=1 but ${NO_TARGET}`);
    return ctx.skip(NO_TARGET);
  }
  if (what === "mongodump" && !target.canDump) {
    if (REQUIRED)
      throw new Error(`DATA_MODEL_REQUIRE_RS0=1 but ${NO_MONGODUMP}`);
    return ctx.skip(NO_MONGODUMP);
  }
  return target;
}

// ---------------------------------------------------------------------------
// Timestamps and windows

const tsOf = (value: unknown): OplogTs => {
  const ts = value as Timestamp;
  return { t: ts.t, i: ts.i };
};
const timestamp = (ts: OplogTs) => new Timestamp({ t: ts.t, i: ts.i });
const show = (ts: OplogTs | null) => (ts === null ? "none" : `${ts.t}.${ts.i}`);

function inWindow(ts: OplogTs, oplog: OplogSummary): boolean {
  return (
    oplog.firstTs !== null &&
    oplog.lastTs !== null &&
    compareTs(ts, oplog.firstTs) >= 0 &&
    compareTs(ts, oplog.lastTs) <= 0
  );
}

/** Fails loudly, with timestamps only, when `ts` misses the dump's window. */
function expectInWindow(label: string, ts: OplogTs, oplog: OplogSummary) {
  if (!inWindow(ts, oplog))
    throw new Error(
      `${label} at ${show(ts)} is outside the dump's oplog window ${show(oplog.firstTs)}..${show(oplog.lastTs)}`,
    );
}

/** Live local.oplog.rs entries in [first, last]: the oracle for a window. */
async function liveEntries(
  client: MongoClient,
  first: OplogTs,
  last: OplogTs,
): Promise<number> {
  return client
    .db("local")
    .collection("oplog.rs")
    .countDocuments({ ts: { $gte: timestamp(first), $lte: timestamp(last) } });
}

/**
 * A plain insert into a pre-created collection: the newest oplog entry before
 * a dump is then never a DDL entry. Returns the insert's operationTime.
 */
async function fence(client: MongoClient): Promise<OplogTs> {
  const reply = await client
    .db("rs0_fence")
    .command({ insert: "f", documents: [{}] });
  return tsOf(reply.operationTime);
}

// ---------------------------------------------------------------------------
// Synthetic documents

/** Every synthetic document here has a numeric _id. */
interface Numbered {
  _id: number;
  [field: string]: unknown;
}

const numbered = (db: Db, name: string) => db.collection<Numbered>(name);

/** A document of exactly `size` BSON bytes: an _id and one binary field. */
function sized(id: number, size: number, random: boolean): Numbered {
  const overhead = BSON.calculateObjectSize({
    _id: id,
    p: new Binary(new Uint8Array(0)),
  });
  const length = size - overhead;
  const doc = {
    _id: id,
    p: new Binary(random ? randomBytes(length) : new Uint8Array(length)),
  };
  expect(BSON.calculateObjectSize(doc)).toBe(size);
  return doc;
}

/** Every BSON type the driver can write; undefined and DBPointer it cannot. */
function everyType(): Numbered {
  return {
    _id: 1,
    double: new Double(1.5),
    string: "s",
    object: { a: 1 },
    array: [1, "x"],
    binary: new Binary(new Uint8Array([1, 2, 3])),
    uuid: new UUID(),
    userBinary: new Binary(new Uint8Array([1]), 0x80),
    objectId: new ObjectId(),
    bool: true,
    date: new Date(0),
    nul: null,
    regex: new BSONRegExp("a", "is"),
    code: new Code("1"),
    symbol: new BSONSymbol("s"),
    codeWithScope: new Code("1", { x: 1 }),
    int32: new Int32(1),
    timestamp: new Timestamp({ t: 1, i: 1 }),
    int64: Long.fromNumber(1),
    decimal: Decimal128.fromString("1.1"),
    minKey: new MinKey(),
    maxKey: new MaxKey(),
    negativeZero: new Double(-0),
    nan: new Double(Number.NaN),
    infinity: new Double(Number.POSITIVE_INFINITY),
  };
}

// ---------------------------------------------------------------------------
// Reading dumps

interface OplogEntry {
  readonly bytes: Uint8Array;
  readonly markers: OplogMarkers;
}

/** What a read saw, kept even when the reader throws part-way. */
interface Seen {
  readonly eofs: Set<string>;
  readonly documentDbs: Set<string>;
  readonly oplog: OplogEntry[];
  held: boolean;
}

const seen = (): Seen => ({
  eofs: new Set(),
  documentDbs: new Set(),
  oplog: [],
  held: false,
});
const nsKey = (db: string, collection: string) => `${db}.${collection}`;

async function* observe(
  events: AsyncIterable<ArchiveEvent>,
  into: Seen,
  hold?: () => Promise<void>,
): AsyncGenerator<ArchiveEvent> {
  let pulled = 0;
  for await (const event of events) {
    if (event.kind === "namespace-eof")
      into.eofs.add(nsKey(event.db, event.collection));
    else if (event.kind === "document") into.documentDbs.add(event.db);
    else if (event.kind === "oplog")
      into.oplog.push({ bytes: event.bytes, markers: event.markers });
    yield event;
    if (hold !== undefined && !into.held && event.kind === "document") {
      pulled += event.bytes.length;
      if (pulled >= HOLD_AFTER) {
        into.held = true;
        // Nothing is pulled while this runs, so mongodump blocks on the pipe.
        await hold();
      }
    }
  }
}

async function* tap(
  source: AsyncIterable<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
): AsyncGenerator<Uint8Array> {
  for await (const chunk of source) {
    onChunk(chunk);
    yield chunk;
  }
}

async function* chunked(bytes: Uint8Array): AsyncGenerator<Uint8Array> {
  for (let at = 0; at < bytes.length; at += 64 * KiB)
    yield bytes.subarray(at, at + 64 * KiB);
}

const summarize = (
  source: AsyncIterable<Uint8Array>,
  into: Seen,
  hold?: () => Promise<void>,
): Promise<ArchiveSummary> =>
  summarizeArchive(observe(readArchive(archiveSource(source)), into, hold));

/** Streams a dump through the reader, then checks mongodump's exit code. */
async function readDump(
  dump: Dump,
  into: Seen,
  options: {
    readonly hold?: () => Promise<void>;
    readonly onChunk?: (chunk: Uint8Array) => void;
  } = {},
): Promise<ArchiveSummary> {
  const source =
    options.onChunk === undefined
      ? dump.stdout
      : tap(dump.stdout, options.onChunk);
  const summary = await summarize(source, into, options.hold);
  await dump.done;
  if (options.hold !== undefined && !into.held)
    throw new Error("the dump ended before the hold point");
  return summary;
}

async function drain(dump: Dump): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of dump.stdout) chunks.push(chunk);
  await dump.done;
  return Buffer.concat(chunks);
}

function expectStrictlyIncreasing(oplog: readonly OplogEntry[]) {
  for (let k = 1; k < oplog.length; k += 1) {
    const [before, after] = [oplog[k - 1]!.markers.ts, oplog[k]!.markers.ts];
    if (compareTs(after, before) <= 0)
      throw new Error(
        `oplog entry ${k} at ${show(after)} does not follow ${show(before)}`,
      );
  }
}

// ---------------------------------------------------------------------------
// Oplog entries, decoded in test code only

const decode = (bytes: Uint8Array): Document => BSON.deserialize(bytes);
const hex = (binary: unknown) => (binary as Binary).toString("hex");

/** The single operations of an entry: an applyOps entry's batch, or itself. */
function operations(entry: Document): Document[] {
  const batch = (entry.o as Document | undefined)?.applyOps;
  return entry.op === "c" && Array.isArray(batch)
    ? (batch as Document[])
    : [entry];
}

interface Committed {
  readonly at: OplogTs;
  readonly lsid: string;
}

/** Runs `body` as one transaction; returns the commit's operationTime. */
async function transaction(
  client: MongoClient,
  body: (session: ClientSession) => Promise<void>,
): Promise<Committed> {
  const session = client.startSession();
  try {
    session.startTransaction();
    await body(session);
    await session.commitTransaction();
    expect(session.operationTime).toBeDefined();
    return { at: tsOf(session.operationTime), lsid: hex(session.id?.id) };
  } finally {
    await session.endSession();
  }
}

interface Chain {
  readonly entries: readonly OplogEntry[];
  readonly docs: readonly Document[];
}

/** The archive's oplog entries of the transaction with session `lsid`. */
function chainOf(oplog: readonly OplogEntry[], lsid: string): Chain {
  const entries: OplogEntry[] = [];
  const docs: Document[] = [];
  for (const entry of oplog) {
    const doc = decode(entry.bytes);
    const id = (doc.lsid as Document | undefined)?.id;
    if (id !== undefined && hex(id) === lsid) {
      entries.push(entry);
      docs.push(doc);
    }
  }
  return { entries, docs };
}

/**
 * One transaction's entries, as mongod writes them: applyOps commands of one
 * lsid and txnNumber, linked by prevOpTime from Timestamp(0, 0), every entry
 * but the commit marked partialTxn inside `o`. Returns the operations.
 */
function expectWholeChain(chain: Chain): Document[] {
  const { docs } = chain;
  expect(docs.length).toBeGreaterThanOrEqual(2);
  expect(new Set(docs.map((doc) => String(doc.txnNumber))).size).toBe(1);
  docs.forEach((doc, k) => {
    expect(doc.op).toBe("c");
    expect(Array.isArray((doc.o as Document).applyOps)).toBe(true);
    const previous = tsOf((doc.prevOpTime as Document).ts);
    expect(previous).toEqual(k === 0 ? { t: 0, i: 0 } : tsOf(docs[k - 1]!.ts));
    expect((doc.o as Document).partialTxn).toBe(
      k < docs.length - 1 ? true : undefined,
    );
    expect("partialTxn" in doc).toBe(false);
  });
  return docs.flatMap(operations);
}

// ---------------------------------------------------------------------------
// Cases

describe("archive reader against a real replica set and mongodump (rs0)", () => {
  it("(a) a >16 MB transaction is applyOps entries with partialTxn inside o, and oplogMarkers reads them so", async (ctx) => {
    const rs = need(ctx, "mongod");
    const db = rs.client.db("rs0_layout");
    try {
      await db.createCollection("txn");
      const before = await fence(rs.client);
      const committed = await transaction(rs.client, async (session) => {
        await db.collection<Numbered>("txn").insertMany(
          Array.from({ length: 24 }, (_, n) => sized(n, MiB, true)),
          { session },
        );
      });
      const raw = (await rs.client
        .db("local")
        .collection("oplog.rs")
        .find(
          {
            ts: { $gt: timestamp(before) },
            "lsid.id": new Binary(Buffer.from(committed.lsid, "hex"), 4),
          },
          { raw: true, sort: { $natural: 1 } },
        )
        .toArray()) as unknown as Uint8Array[];
      const docs = raw.map(decode);

      recordObservation("real_layout", {
        partial_txn_in_o:
          docs.length >= 2 &&
          docs
            .slice(0, -1)
            .every((doc) => (doc.o as Document).partialTxn === true),
        top_level_partial_txn: docs.some((doc) => "partialTxn" in doc),
      });

      // The server's layout, read with a decoder in test code only.
      const ops = expectWholeChain({ entries: [], docs });
      expect(ops.filter((op) => op.op === "i")).toHaveLength(24);

      // The reader's markers over the same raw entries.
      const markers = raw.map((bytes) => oplogMarkers(bytes));
      expect(markers.map((m) => m.applyOps)).toEqual(docs.map(() => true));
      expect(markers.map((m) => m.partialTxn)).toEqual(
        docs.map((_, k) => k < docs.length - 1),
      );
    } finally {
      await db.dropDatabase();
    }
  }, 120_000);

  it("(b) quiesced dump: counts, server version, EOFs, whole-stream gzip and the oplog namespace", async (ctx) => {
    const rs = need(ctx, "mongodump");
    const db = rs.client.db("app");
    const BIG = 16 * MiB - KiB;
    try {
      await db.createCollection("empty");
      await numbered(db, "types").insertOne(everyType());
      await numbered(db, "big").insertOne(sized(1, BIG, false));
      await db
        .collection<Numbered>("users")
        .insertMany(Array.from({ length: 500 }, (_, n) => ({ _id: n, n })));
      const expected = new Map<string, number>();
      for (const name of ["types", "big", "users", "empty"])
        expected.set(name, await db.collection(name).countDocuments());
      await fence(rs.client);
      const version = await rs.serverVersion();

      // Assumption 1: --gzip compresses the whole stream, magic included.
      const compressed = await drain(rs.dump({ gzip: true, oplog: true }));
      const gzipMagic = compressed[0] === 0x1f && compressed[1] === 0x8b;
      const inflated = gzipMagic ? gunzipSync(compressed) : null;
      recordObservation(
        "gzip_whole_stream",
        inflated !== null &&
          inflated.length >= 4 &&
          inflated.readUInt32LE(0) === ARCHIVE_MAGIC,
      );
      // Assumptions 2 and 3, from a scan of the header documents apart from
      // the reader (test/fixtures/archive-headers.ts). They are recorded before
      // any assertion, and a dump the reader refuses, or a read cut short,
      // can never show up as "no oplog namespace" or "no EOF": the scan says
      // "unscanned" instead of "absent" when the bytes are not one archive.
      const format = formatObservations(inflated, "app.empty");
      recordObservation("oplog_namespace", format.oplog_namespace);
      recordObservation("empty_collection_eof", format.empty_collection_eof);
      expect([compressed[0], compressed[1]]).toEqual([0x1f, 0x8b]);
      expect(inflated?.readUInt32LE(0)).toBe(ARCHIVE_MAGIC);

      const gz = seen();
      let summary: ArchiveSummary;
      try {
        summary = await summarize(chunked(compressed), gz);
        recordObservation("reader_error", null);
      } catch (error) {
        // The code only. An ArchiveError message also holds an offset and
        // possibly a namespace name; any other error is not the reader's.
        recordObservation(
          "reader_error",
          error instanceof ArchiveError ? error.code : "not-an-archive-error",
        );
        throw error;
      }

      expect(summary.prelude.serverVersion).toBe(version);
      const app = summary.namespaces.filter((ns) => ns.db === "app");
      expect(
        Object.fromEntries(app.map((ns) => [ns.collection, ns.docs])),
      ).toEqual(Object.fromEntries(expected));
      expect(app.find((ns) => ns.collection === "big")?.maxDocBytes).toBe(BIG);

      // Assumption 3: every namespace closes with an EOF, the empty one too.
      expect(gz.eofs.has("app.empty")).toBe(true);
      for (const ns of summary.namespaces)
        if (ns.type !== "view")
          expect(ns.eof, nsKey(ns.db, ns.collection)).toBe(true);

      // Assumption 2: the oplog section is db "" / collection "oplog", and no
      // document is read as one of those or of the local database.
      expect(gz.eofs.has(nsKey("", "oplog"))).toBe(true);
      expect(gz.documentDbs.has("")).toBe(false);
      expect(gz.documentDbs.has("local")).toBe(false);

      const { oplog } = summary;
      expect(oplog.entries === 0).toBe(oplog.firstTs === null);
      expectStrictlyIncreasing(gz.oplog);
      if (oplog.firstTs !== null && oplog.lastTs !== null)
        expect(oplog.entries).toBe(
          await liveEntries(rs.client, oplog.firstTs, oplog.lastTs),
        );

      // The same dump without --gzip: plain magic, the same namespace counts.
      const head: number[] = [];
      const plain = seen();
      const uncompressed = await readDump(
        rs.dump({ gzip: false, oplog: true }),
        plain,
        {
          onChunk: (chunk) => {
            for (const byte of chunk) {
              if (head.length >= 4) break;
              head.push(byte);
            }
          },
        },
      );
      expect(Buffer.from(head).readUInt32LE(0)).toBe(ARCHIVE_MAGIC);
      // The app namespaces only: the server's own session and transaction
      // tables in config may change between the two dumps.
      const counts = (s: ArchiveSummary) =>
        Object.fromEntries(
          s.namespaces
            .filter((ns) => ns.db === "app")
            .map((ns) => [ns.collection, ns.docs]),
        );
      expect(counts(uncompressed)).toEqual(counts(summary));
    } finally {
      await db.dropDatabase();
    }
  }, 180_000);

  it("(c) idle and no-oplog dumps: the oplog section's entries match the server", async (ctx) => {
    const rs = need(ctx, "mongodump");
    await fence(rs.client);

    const idle = seen();
    const { oplog } = await readDump(
      rs.dump({ gzip: true, oplog: true }),
      idle,
    );
    recordObservation("idle_oplog_entries", oplog.entries);
    expect(oplog.entries === 0).toBe(oplog.firstTs === null);
    expect(oplog.entries === 0).toBe(oplog.lastTs === null);
    expectStrictlyIncreasing(idle.oplog);
    if (oplog.firstTs !== null && oplog.lastTs !== null)
      expect(oplog.entries).toBe(
        await liveEntries(rs.client, oplog.firstTs, oplog.lastTs),
      );

    const without = seen();
    const none = await readDump(rs.dump({ gzip: true, oplog: false }), without);
    recordObservation("no_oplog_flag_entries", none.oplog.entries);
    expect({
      entries: none.oplog.entries,
      firstTs: none.oplog.firstTs,
      lastTs: none.oplog.lastTs,
    }).toEqual({ entries: 0, firstTs: null, lastTs: null });
    expect(none.namespaces.some((ns) => ns.db === "")).toBe(false);
    expect([...without.eofs].some((ns) => ns.startsWith("."))).toBe(false);
  }, 120_000);

  describe("writes inside the dump's oplog window", () => {
    let padded = false;

    beforeAll(async () => {
      if (target === null || !target.canDump) return;
      const pad = numbered(target.client.db("rs0_pad"), "big");
      for (let batch = 0; batch < PAD_DOCS; batch += 8)
        await pad.insertMany(
          Array.from({ length: 8 }, (_, k) => sized(batch + k, MiB, true)),
        );
      padded = true;
    }, 120_000);

    afterAll(async () => {
      if (padded) await target?.client.db("rs0_pad").dropDatabase();
    }, 60_000);

    it("(d) writes made while mongodump is held are inside the window and in the archive", async (ctx) => {
      const rs = need(ctx, "mongodump");
      const db = rs.client.db("rs0_live");
      try {
        await db.createCollection("w");
        await fence(rs.client);
        const writes: { id: number; at: OplogTs }[] = [];
        const read = seen();
        const { oplog } = await readDump(rs.dump(), read, {
          hold: async () => {
            for (let id = 0; id < WRITES; id += 1) {
              const reply = await db.command({
                insert: "w",
                documents: [{ _id: id }],
              });
              writes.push({ id, at: tsOf(reply.operationTime) });
            }
          },
        });

        const found = new Set<number>();
        for (const entry of read.oplog)
          for (const op of operations(decode(entry.bytes)))
            if (op.op === "i" && op.ns === "rs0_live.w")
              found.add((op.o as Document)._id as number);
        recordObservation("writes_during_dump", {
          writes: writes.length,
          in_window: writes.filter((w) => inWindow(w.at, oplog)).length,
        });

        expect(oplog.entries).toBeGreaterThan(0);
        expectStrictlyIncreasing(read.oplog);
        expect(writes).toHaveLength(WRITES);
        for (const write of writes)
          expectInWindow(`write ${write.id}`, write.at, oplog);
        expect([...found].sort((x, y) => x - y)).toEqual(
          writes.map((w) => w.id),
        );
      } finally {
        await db.dropDatabase();
      }
    }, 180_000);

    it("(e) a multi-entry transaction committed while mongodump is held is in the archive whole", async (ctx) => {
      const rs = need(ctx, "mongodump");
      const db = rs.client.db("rs0_txn");
      const PER_COLLECTION = 10_000;
      try {
        await db.createCollection("a");
        await db.createCollection("b");
        await fence(rs.client);
        let committed: Committed | null = null;
        const read = seen();
        const { oplog } = await readDump(rs.dump(), read, {
          hold: async () => {
            committed = await transaction(rs.client, async (session) => {
              for (const name of ["a", "b"])
                await db.collection<Numbered>(name).insertMany(
                  Array.from({ length: PER_COLLECTION }, (_, n) =>
                    sized(n, KiB, true),
                  ),
                  { session },
                );
              await db
                .collection<Numbered>("a")
                .updateOne({ _id: 0 }, { $set: { u: 1 } }, { session });
              await numbered(db, "b").deleteOne({ _id: 0 }, { session });
            });
          },
        });
        const commit = committed as Committed | null;
        if (commit === null) throw new Error("the transaction did not commit");
        const chain = chainOf(read.oplog, commit.lsid);
        recordObservation("multi_entry_txn", {
          entries: chain.entries.length,
          partial_txn_entries: oplog.partialTxnEntries,
          commit_in_window: inWindow(commit.at, oplog),
        });

        expectInWindow("the commit", commit.at, oplog);
        const ops = expectWholeChain(chain);
        expect(ops.filter((op) => op.op === "i")).toHaveLength(
          2 * PER_COLLECTION,
        );
        expect(ops.filter((op) => op.op === "u")).toHaveLength(1);
        expect(ops.filter((op) => op.op === "d")).toHaveLength(1);
        expect(new Set(ops.map((op) => op.ns as string))).toEqual(
          new Set(["rs0_txn.a", "rs0_txn.b"]),
        );
        // The reader's markers: partialTxn on every entry but the commit.
        expect(chain.entries.map((e) => e.markers.partialTxn)).toEqual(
          chain.entries.map((_, k) => k < chain.entries.length - 1),
        );
        expect(oplog.partialTxnEntries).toBeGreaterThanOrEqual(
          chain.entries.length - 1,
        );
      } finally {
        await db.dropDatabase();
      }
    }, 180_000);

    it("(f) a transaction of near-limit documents splits into entries no larger than MAX_FRAME", async (ctx) => {
      const rs = need(ctx, "mongodump");
      const db = rs.client.db("rs0_big");
      const NEAR_LIMIT = 16 * MiB - 64 * KiB;
      try {
        await db.createCollection("t");
        await fence(rs.client);
        let committed: Committed | null = null;
        const read = seen();
        const { oplog } = await readDump(rs.dump(), read, {
          hold: async () => {
            committed = await transaction(rs.client, async (session) => {
              const t = numbered(db, "t");
              await t.insertOne(sized(1, NEAR_LIMIT, true), { session });
              await t.insertOne(sized(2, NEAR_LIMIT, true), { session });
              await t.insertOne(sized(3, MiB, true), { session });
            });
          },
        });
        const commit = committed as Committed | null;
        if (commit === null) throw new Error("the transaction did not commit");
        const chain = chainOf(read.oplog, commit.lsid);
        const maxEntryBytes = Math.max(
          0,
          ...read.oplog.map((entry) => entry.bytes.length),
        );
        recordObservation("large_txn", {
          entries: chain.entries.length,
          partial_txn_entries: oplog.partialTxnEntries,
          max_entry_bytes: maxEntryBytes,
          commit_in_window: inWindow(commit.at, oplog),
        });

        expectInWindow("the commit", commit.at, oplog);
        const ops = expectWholeChain(chain);
        expect(
          ops.filter((op) => op.op === "i").map((op) => (op.o as Document)._id),
        ).toEqual([1, 2, 3]);
        expect(maxEntryBytes).toBeLessThanOrEqual(MAX_FRAME);
        expect(oplog.partialTxnEntries).toBeGreaterThanOrEqual(1);
        expect(chain.entries.map((e) => e.markers.partialTxn)).toEqual(
          chain.entries.map((_, k) => k < chain.entries.length - 1),
        );
      } finally {
        await db.dropDatabase();
      }
    }, 180_000);
  });
});
