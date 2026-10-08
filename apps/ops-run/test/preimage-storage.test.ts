import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";

import { BSON } from "mongodb";

import { createCommandGuard, listCollectionsRead, oplogStorageRead } from "../src/commands.ts";
import { renderLedgerDraft } from "../src/ledger-draft.ts";
import { EXIT, createRegistry, main, type Deps } from "../src/main.ts";
import { preimageStorage, type PreimageStorageReport } from "../src/steps/preimage-storage.ts";
import type { CheckContext, CommandDocument, CommandReply, DatabaseName, OpsDb } from "../src/types.ts";

// The #3043 validator, as ledger-draft.test.ts imports it: the record's counts
// must fit a ledger entry's pre_counts and post_counts.
const ledgerCheck = (await import(
  new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href
)) as { validateEntry(text: string): string[] };

// Spelled out here rather than imported from commands.ts, so a widened
// allowlist there cannot quietly widen what these tests accept as a read.
const WRITES = new Set(["collMod", "update", "replSetResizeOplog", "setClusterParameter"]);
/** A document value the fake server holds; it must never reach the report or the output. */
const CANARY = "canary.person@example.invalid";

interface FakeCollection {
  name: string;
  type?: string;
  enabled?: boolean;
  /** The `$collStats` row; defaults to a small non-empty collection. */
  stats?: Record<string, unknown>;
}

interface FakeServer {
  members?: unknown;
  preImages?: unknown;
  dbStats?: Record<string, unknown>;
  /** The oplog `$collStats` reply's cursor; defaults to one closed row. */
  oplogCursor?: Record<string, unknown>;
  oplogRow?: Record<string, unknown>;
  collections?: FakeCollection[];
  /** The listCollections cursor id; anything but 0 means a second batch. */
  listCursorId?: unknown;
}

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

const DEFAULT_PRE_IMAGES = { numDocs: 12, totalBytes: 4_321.9, storageSize: 8_192, docsInserted: 12, purgingJob: { totalPass: 3 } };
const DEFAULT_DB_STATS = { db: "gogocash", dataSize: 50_000.7, fsTotalSize: 1_000_000_000, fsUsedSize: 400_000_000.5, ok: 1 };
const DEFAULT_OPLOG_ROW = { size: 29_520, maxSize: 67_108_864, storageSize: 20_480 };

const MIXED: FakeCollection[] = [
  { name: "users", stats: { count: 3, size: 600, avgObjSize: 200, storageSize: 4_096 } },
  { name: "offers", enabled: true, stats: { count: 2, size: 301, avgObjSize: 150.5, storageSize: 8_192 } },
  // The server leaves avgObjSize out for an empty collection.
  { name: "Brands", stats: { count: 0, size: 0, storageSize: 4_096 } },
  { name: "system.views" },
  { name: "system.profile" },
  { name: "active_users", type: "view" },
  { name: "metrics", type: "timeseries" },
];

/**
 * A fake server that answers only the reads the check may send, behind the
 * real guard, so a command the guard refuses never reaches it. Each reply
 * carries extra fields (the host, a document value) that the report must not
 * copy.
 */
function fakeMongo(server: FakeServer = {}) {
  const sent: Sent[] = [];
  const collections = server.collections ?? MIXED;
  const inner: OpsDb = {
    async command(database, doc): Promise<CommandReply> {
      const name = Object.keys(doc)[0] ?? "";
      sent.push({ database, name, doc });
      if (database === "admin" && name === "replSetGetStatus") {
        return { ok: 1, set: "rs0", members: "members" in server ? server.members : [{ name: "mongo.internal:27017" }] };
      }
      if (database === "admin" && name === "serverStatus") {
        return {
          ok: 1,
          host: "mongo.internal",
          changeStreamPreImages: "preImages" in server ? server.preImages : DEFAULT_PRE_IMAGES,
        };
      }
      if (database === "target" && name === "dbStats") return server.dbStats ?? DEFAULT_DB_STATS;
      if (database === "local" && name === "aggregate") {
        return { ok: 1, cursor: server.oplogCursor ?? { id: 0, ns: "local.oplog.rs", firstBatch: [server.oplogRow ?? DEFAULT_OPLOG_ROW] } };
      }
      if (database === "target" && name === "listCollections") {
        return {
          ok: 1,
          cursor: {
            id: server.listCursorId ?? 0,
            ns: "gogocash.$cmd.listCollections",
            firstBatch: collections.map((collection) => ({
              name: collection.name,
              type: collection.type ?? "collection",
              // The server drops the option entirely once it is disabled.
              options: collection.enabled ? { changeStreamPreAndPostImages: { enabled: true } } : {},
              info: { readOnly: false },
            })),
          },
        };
      }
      if (database === "target" && name === "aggregate") {
        const collection = collections.find((entry) => entry.name === doc.aggregate);
        if (collection === undefined) throw new Error(`fake has no collection ${String(doc.aggregate)}`);
        const row = collection.stats ?? { count: 1, size: 100, avgObjSize: 100, storageSize: 4_096 };
        return { ok: 1, cursor: { id: 0, ns: `gogocash.${collection.name}`, firstBatch: [row] } };
      }
      throw new Error(`fake has no handler for ${name} on ${database}`);
    },
  };
  const guard = createCommandGuard(inner);
  return { db: guard.db, guard, sent, writes: () => sent.filter((entry) => WRITES.has(entry.name)) };
}

function ctxFor(db: OpsDb, postApply = false): CheckContext {
  return { db, database: "gogocash", mode: "dry-run", postApply };
}

function bytesOf(doc: CommandDocument): Buffer {
  return Buffer.from(BSON.serialize(doc, { ignoreUndefined: false }));
}

/** The sizes-only `$collStats` of one target collection, spelled out so a wider projection fails. */
function collectionStatsRead(collection: string): CommandDocument {
  return {
    aggregate: collection,
    pipeline: [
      { $collStats: { storageStats: {} } },
      {
        $project: {
          _id: 0,
          count: "$storageStats.count",
          size: "$storageStats.size",
          avgObjSize: "$storageStats.avgObjSize",
          storageSize: "$storageStats.storageSize",
        },
      },
    ],
    cursor: {},
    maxTimeMS: 60000,
  };
}

// ---------------------------------------------------------------- plan

test("preimage-storage: plan sends only the fixed reads, in order, and no write", async () => {
  const mongo = fakeMongo();
  await preimageStorage.plan(ctxFor(mongo.db));

  assert.deepEqual(
    mongo.sent.map(({ database, name }) => [database, name]),
    [
      ["admin", "replSetGetStatus"],
      ["admin", "serverStatus"],
      ["target", "dbStats"],
      ["local", "aggregate"],
      ["target", "listCollections"],
      // Code-unit order: "B" sorts before "o" and "u".
      ["target", "aggregate"],
      ["target", "aggregate"],
      ["target", "aggregate"],
    ],
  );
  const byteExact: Array<[number, CommandDocument]> = [
    [2, { dbStats: 1 }],
    [3, oplogStorageRead()],
    [4, listCollectionsRead()],
    [5, collectionStatsRead("Brands")],
    [6, collectionStatsRead("offers")],
    [7, collectionStatsRead("users")],
  ];
  for (const [index, doc] of byteExact) {
    assert.equal(Buffer.compare(bytesOf(mongo.sent[index]!.doc), bytesOf(doc)), 0, `command ${index}`);
  }
  assert.deepEqual(mongo.writes(), []);
  assert.deepEqual(mongo.guard.sent, { reads: 8, writes: 0 });
});

test("preimage-storage: the report holds sizes and counts only, rounded down, with the skips and the worksheet's headroom", async () => {
  const mongo = fakeMongo();
  const report = await preimageStorage.plan(ctxFor(mongo.db));
  assert.deepEqual(report, {
    replica_set_members: 1,
    mode: "baseline",
    filesystem: { total_bytes: 1_000_000_000, used_bytes: 400_000_000, headroom_bytes: 600_000_000 },
    oplog: { size_bytes: 29_520, max_size_bytes: 67_108_864, storage_bytes: 20_480, below_max: true },
    pre_images: { documents: 12, total_bytes: 4_321, storage_bytes: 8_192 },
    database: { name: "gogocash", data_bytes: 50_000, eligible: 3, with_images: 1 },
    collections: [
      { name: "Brands", images_enabled: false, documents: 0, data_bytes: 0, avg_obj_bytes: 0, storage_bytes: 4_096 },
      { name: "offers", images_enabled: true, documents: 2, data_bytes: 301, avg_obj_bytes: 150, storage_bytes: 8_192 },
      { name: "users", images_enabled: false, documents: 3, data_bytes: 600, avg_obj_bytes: 200, storage_bytes: 4_096 },
    ],
  } satisfies PreimageStorageReport);
  const text = JSON.stringify(report);
  assert.doesNotMatch(text, /mongo\.internal|example\.invalid|purgingJob/);
});

test("preimage-storage: --post-apply records the mode, and the mode is bound into the report", async () => {
  const baseline = await preimageStorage.plan(ctxFor(fakeMongo().db));
  const postApply = await preimageStorage.plan(ctxFor(fakeMongo().db, true));
  assert.equal(baseline.mode, "baseline");
  assert.equal(postApply.mode, "post-apply");
  assert.deepEqual({ ...postApply, mode: "baseline" }, baseline);
});

test("preimage-storage: halts rather than guess on a reply it cannot read", async () => {
  const many = (count: number) => Array.from({ length: count }, () => DEFAULT_OPLOG_ROW);
  const broken: Array<[string, FakeServer]> = [
    ["no members", { members: undefined }],
    ["no changeStreamPreImages section", { preImages: undefined }],
    ["a pre-image total that is not a number", { preImages: { ...DEFAULT_PRE_IMAGES, totalBytes: "4321" } }],
    ["a negative pre-image count", { preImages: { ...DEFAULT_PRE_IMAGES, numDocs: -1 } }],
    ["no pre-image storageSize", { preImages: { numDocs: 0, totalBytes: 0 } }],
    ["no fsTotalSize", { dbStats: { ...DEFAULT_DB_STATS, fsTotalSize: undefined } }],
    ["fsUsedSize above fsTotalSize", { dbStats: { ...DEFAULT_DB_STATS, fsUsedSize: 2_000_000_000 } }],
    // dbStats reports 0 for both on a database with no storage yet.
    ["a zero fsTotalSize", { dbStats: { ...DEFAULT_DB_STATS, fsTotalSize: 0, fsUsedSize: 0 } }],
    ["a dataSize that is not finite", { dbStats: { ...DEFAULT_DB_STATS, dataSize: Number.POSITIVE_INFINITY } }],
    ["an empty oplog batch", { oplogCursor: { id: 0, firstBatch: [] } }],
    ["two oplog rows", { oplogCursor: { id: 0, firstBatch: many(2) } }],
    ["an open oplog cursor", { oplogCursor: { id: 7, firstBatch: many(1) } }],
    ["an oplog maxSize that is not a number", { oplogRow: { ...DEFAULT_OPLOG_ROW, maxSize: null } }],
    ["a second listCollections batch", { listCursorId: 9 }],
    ["an avgObjSize missing on a non-empty collection", { collections: [{ name: "users", stats: { count: 3, size: 600, storageSize: 4_096 } }] }],
    ["a collection count that is not a number", { collections: [{ name: "users", stats: { count: CANARY, size: 0, storageSize: 0 } }] }],
  ];
  for (const [label, server] of broken) {
    const mongo = fakeMongo(server);
    await assert.rejects(
      preimageStorage.plan(ctxFor(mongo.db)),
      (error: unknown) => {
        assert.ok(error instanceof Error, label);
        assert.doesNotMatch(error.message, /example\.invalid|mongo\.internal/, label);
        return true;
      },
      label,
    );
    assert.deepEqual(mongo.writes(), [], label);
  }
});

// ---------------------------------------------------------------- evaluate

async function reportWith(collections: FakeCollection[], options: { postApply?: boolean; server?: FakeServer } = {}) {
  return preimageStorage.plan(ctxFor(fakeMongo({ ...options.server, collections }).db, options.postApply ?? false));
}

test("preimage-storage: a baseline PASSes when no regular collection has images, and FAILs naming each one that does", async () => {
  const clean = await reportWith([{ name: "users" }, { name: "offers" }, { name: "active_users", type: "view" }]);
  assert.deepEqual(preimageStorage.evaluate(clean), { ok: true, reasons: [], notes: [] });

  const verdict = preimageStorage.evaluate(await reportWith(MIXED));
  assert.equal(verdict.ok, false);
  assert.deepEqual(verdict.reasons, [
    "gogocash.offers already has changeStreamPreAndPostImages enabled, so this run is not a baseline from before images-on.",
  ]);
  assert.deepEqual(verdict.notes, ["a baseline is taken before images-on; to record the state after it, run with --post-apply."]);
});

test("preimage-storage: an empty image-enabled sync_barrier invalidates the baseline", async () => {
  const before = await reportWith([{ name: "users" }]);
  assert.equal(preimageStorage.evaluate(before).ok, true);
  const after = await reportWith([
    { name: "users" },
    { name: "sync_barrier", enabled: true, stats: { count: 0, size: 0, storageSize: 0 } },
  ]);
  const verdict = preimageStorage.evaluate(after);
  assert.equal(verdict.ok, false);
  assert.match(verdict.reasons.join("\n"), /sync_barrier already has changeStreamPreAndPostImages enabled/);
});

test("preimage-storage: a --post-apply run PASSes when every regular collection has images, and FAILs naming each one without", async () => {
  const covered = await reportWith(
    [{ name: "users", enabled: true }, { name: "offers", enabled: true }, { name: "metrics", type: "timeseries" }],
    { postApply: true },
  );
  assert.deepEqual(preimageStorage.evaluate(covered), { ok: true, reasons: [], notes: [] });

  const partial = preimageStorage.evaluate(await reportWith(MIXED, { postApply: true }));
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.reasons, [
    "gogocash.Brands does not have changeStreamPreAndPostImages enabled, so this run does not measure images-on on the whole database.",
    "gogocash.users does not have changeStreamPreAndPostImages enabled, so this run does not measure images-on on the whole database.",
  ]);
});

test("preimage-storage: notes for a post-apply run with no pre-image yet and an oplog at its maximum never change the verdict", async () => {
  const empty = await reportWith([{ name: "users", enabled: true }], {
    postApply: true,
    server: { preImages: { ...DEFAULT_PRE_IMAGES, numDocs: 0, totalBytes: 0 } },
  });
  const noImages = preimageStorage.evaluate(empty);
  assert.equal(noImages.ok, true);
  assert.deepEqual(noImages.notes, [
    "no pre-image is stored yet, so the pre-image figures show no impact: run a sample of updates, replaces or deletes after images-on, then this check again.",
  ]);

  const full = await reportWith([{ name: "users" }], { server: { oplogRow: { size: 70_000_000, maxSize: 67_108_864, storageSize: 1 } } });
  assert.equal(full.oplog.below_max, false);
  const atMax = preimageStorage.evaluate(full);
  assert.equal(atMax.ok, true);
  assert.deepEqual(atMax.notes, [
    "the oplog is 70000000 bytes against a configured maximum of 67108864, so its size change between two runs is not the bytes written; the g5-runbook measures e only while the oplog is below O_max.",
  ]);
  // A baseline never carries the post-apply note, even with no pre-image stored.
  const baseline = await reportWith([{ name: "users" }], { server: { preImages: { numDocs: 0, totalBytes: 0, storageSize: 0 } } });
  assert.deepEqual(preimageStorage.evaluate(baseline).notes, []);
});

test("preimage-storage: an oplog exactly at O_max is at its maximum, and one byte below is not", async () => {
  const atMax = await reportWith([{ name: "users" }], { server: { oplogRow: { size: 67_108_864, maxSize: 67_108_864, storageSize: 1 } } });
  assert.equal(atMax.oplog.below_max, false);
  assert.equal(preimageStorage.counts(atMax).oplog_at_or_above_max, 1);
  assert.deepEqual(preimageStorage.evaluate(atMax).notes, [
    "the oplog is 67108864 bytes against a configured maximum of 67108864, so its size change between two runs is not the bytes written; the g5-runbook measures e only while the oplog is below O_max.",
  ]);

  const justBelow = await reportWith([{ name: "users" }], { server: { oplogRow: { size: 67_108_863, maxSize: 67_108_864, storageSize: 1 } } });
  assert.equal(justBelow.oplog.below_max, true);
  assert.equal(preimageStorage.counts(justBelow).oplog_at_or_above_max, 0);
  assert.deepEqual(preimageStorage.evaluate(justBelow).notes, []);
});

// ---------------------------------------------------------------- counts and the ledger

test("preimage-storage: counts are the whole-database figures, and a baseline and a post-apply run fit a ledger entry's pre_counts and post_counts", async () => {
  const baseline = await reportWith(MIXED);
  const counts = preimageStorage.counts(baseline);
  assert.deepEqual(counts, {
    replica_set_members: 1,
    post_apply_mode: 0,
    fs_total_bytes: 1_000_000_000,
    fs_used_bytes: 400_000_000,
    fs_headroom_bytes: 600_000_000,
    oplog_size_bytes: 29_520,
    oplog_max_size_bytes: 67_108_864,
    oplog_storage_bytes: 20_480,
    oplog_at_or_above_max: 0,
    pre_images_documents: 12,
    pre_images_bytes: 4_321,
    pre_images_storage_bytes: 8_192,
    database_data_bytes: 50_000,
    collections_eligible: 3,
    collections_with_images: 1,
  });
  const postApply = preimageStorage.counts(await reportWith(MIXED, { postApply: true }));
  assert.equal(postApply.post_apply_mode, 1);

  const draft = renderLedgerDraft({
    stepId: preimageStorage.id,
    stepVersion: preimageStorage.version,
    environment: "preview",
    planDigest: "0123456789abcdef",
    operator: "kunanon",
    preCounts: counts,
    postCounts: postApply,
    runId: "drill-run-41",
    appliedAt: "2026-10-04T12:00:01Z",
    imageSha: "local",
    preApplyDump: null,
    preApplyDumpDeleteBy: null,
    result: "PASS",
  });
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
});

// ---------------------------------------------------------------- through main()

async function runCheck(argv: string[], mongo: ReturnType<typeof fakeMongo>) {
  let stdout = "";
  let stderr = "";
  let connects = 0;
  // The guard main() builds sits on the fake's own guard, so both classify every command.
  const deps: Deps = {
    connect: async () => {
      connects += 1;
      return { command: (database, doc) => mongo.db.command(database, doc), close: async () => undefined };
    },
    g4: { newestScheduledPass: async () => null },
    now: () => new Date("2026-10-04T00:00:00.000Z"),
    env: { OPS_RUN_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0" },
    steps: createRegistry([preimageStorage]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr, connects };
}

const digestOf = (stdout: string) => /^plan_digest: ([0-9a-f]{16})$/m.exec(stdout)?.[1];

test("main: a clean baseline exits 0 and a --post-apply run over the same state exits 6; both are read-only and digest the mode", async () => {
  const clean = [{ name: "users" }, { name: "offers" }];
  const baselineMongo = fakeMongo({ collections: clean });
  const baseline = await runCheck(["preimage-storage", "--environment", "preview"], baselineMongo);
  assert.equal(baseline.code, EXIT.OK, baseline.stderr);
  assert.match(baseline.stdout, /^ops-run preimage-storage v1 \(check\)$/m);
  assert.match(baseline.stdout, /^counts: \{"collections_eligible":2,"collections_with_images":0,.*"post_apply_mode":0,.*\}$/m);
  assert.match(baseline.stdout, /^check: PASS$/m);
  assert.match(baseline.stdout, /^check: read-only; no write command was sent \(7 read commands\)\.$/m);
  assert.equal(baseline.stderr, "");
  assert.deepEqual(baselineMongo.writes(), []);

  const postApplyMongo = fakeMongo({ collections: clean });
  const postApply = await runCheck(["preimage-storage", "--environment", "preview", "--post-apply"], postApplyMongo);
  assert.equal(postApply.code, EXIT.CHECK_FAILED, postApply.stderr);
  assert.match(postApply.stdout, /^check: FAIL$/m);
  assert.match(postApply.stdout, /^check: gogocash\.offers does not have changeStreamPreAndPostImages enabled, so this run does not measure images-on on the whole database\.$/m);
  assert.match(postApply.stderr, /preimage-storage check FAILED: .* Nothing was written\./);
  assert.deepEqual(postApplyMongo.writes(), []);
  assert.notEqual(digestOf(baseline.stdout), digestOf(postApply.stdout), "the mode is bound into the digest");
  assert.doesNotMatch(baseline.stdout + postApply.stdout + postApply.stderr, /mongo\.internal|example\.invalid/);
});

test("main: --apply on preimage-storage exits 2 before connecting", async () => {
  const mongo = fakeMongo();
  const applied = await runCheck(["preimage-storage", "--apply", "--operator", "kunanon", "--environment", "preview"], mongo);
  assert.equal(applied.code, EXIT.USAGE);
  assert.match(applied.stderr, /Refusing to apply: preimage-storage is a read-only check and has no apply/);
  assert.equal(applied.connects, 0);
  assert.deepEqual(mongo.sent, []);
});
