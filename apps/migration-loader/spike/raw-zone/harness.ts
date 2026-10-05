// The raw-zone spike harness (#3019; zero-loss plan §7.2, decision 10).
//
// It replays one recorded day through the real bridge and measures what the
// raw landing zone costs: the apply latency of every group and the Postgres
// growth. In order:
//
//  1. starts a loopback mongod as a fresh single-node replica set
//     (./mongod.ts) with a 3-day pre- and post-image window;
//  2. restores the seed archive (`mongorestore --archive`, the application
//     database only), turns changeStreamPreAndPostImages on for every
//     collection, creates any contracted collection the seed lacks (as D4's
//     precondition requires) and writes the start marker, whose clusterTime
//     is the stream start and T0;
//  3. prepares the target, which must hold none of the schemas the spike
//     creates (the bridge's sync and raw, and every contract's domain), so a
//     loaded or live database is refused before anything is written: the
//     bridge's schema, the D1 tables of every contract in the registry's
//     directory, the bridge's own `init` with T0 as the archive bounds, and
//     raw.docs seeded with every document as the source holds it at T0 (the
//     loader's snapshot role; the typed tables start empty, so a contracted
//     document's first event writes its row);
//  4. runs the bridge's own main() `run`, composed as bin/sync-bridge.ts
//     composes it (src/connect.ts connectPorts: the real stream, grouper,
//     applier, store and writer lock), with three changes: each group's
//     apply() is timed, the pre-open check has a 0 s margin (a fresh replica
//     set holds no 24 h of oplog) and the 5-minute source checks are off;
//  5. replays the recorded oplog slice into mongod with `mongorestore
//     --oplogReplay` while the bridge streams, then writes the end marker;
//     the bridge stops once the end marker's group is committed;
//  6. measures pg_database_size, pg_total_relation_size('raw.docs') and the
//     WAL bytes between two pg_current_wal_insert_lsn() reads, before the
//     replay and after the bridge stopped, and compares raw.docs with the
//     source document by document (sha256 of the exact bytes);
//  7. writes nothing itself: it returns the raw-zone-spike/v1 report
//     (./report.ts); ./cli.ts writes it.
//
// The latency sample is every group the replay produced: groups after T0 and
// before the end marker. mongorestore applies a source transaction's
// operations one by one, so a transaction replays as one group per operation.
//
// The markers are documents in `<db>._raw_zone_spike` of the local copy; they
// land in raw.docs as raw-only rows and the oracle compares them like any
// other document. Nothing writes to mongod after the end marker (the TTL
// monitor is off), so the oracle's read after the bridge stopped is the
// source at the last group.
//
// Value safety: the bridge's lines are value-free by construction, the
// tools' output is discarded (./mongod.ts), and the report is checked
// before it is returned. Synthetic data in the tests; the founder's day only
// ever reaches this local mongod and a throwaway Postgres target.

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { BSON, Long, MongoClient, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import { emitContract, validateContract, type Contract } from "../../../../packages/db/src/index.ts";
import { createTransformRegistry, type TransformRegistry } from "../../../sync-bridge/src/apply/transform-registry.ts";
import type { TxnGroup } from "../../../sync-bridge/src/capture/grouper.ts";
import { contractedCollections, preOpenCheck } from "../../../sync-bridge/src/capture/preopen.ts";
import type { StreamBatch } from "../../../sync-bridge/src/capture/stream.ts";
import type { BridgeConfig } from "../../../sync-bridge/src/config.ts";
import { connectPorts } from "../../../sync-bridge/src/connect.ts";
import { main, type Deps, type Ports } from "../../../sync-bridge/src/main.ts";
import type { SqlClient } from "../../../sync-bridge/src/sql/client.ts";
import { applySyncSchema, int64ToTs, snapshotSrcTs, tsToInt64 } from "../../../sync-bridge/src/state/store.ts";
import type { WriterLock } from "../../../sync-bridge/src/state/writer-lock.ts";
import { countBsonDocuments, runTool, SpikeStepError, startMongod, type LocalMongod } from "./mongod.ts";
import { buildSpikeReport, type PgSample, type RawZoneSpikeReport, type SpikeMeasurements } from "./report.ts";

type BridgePorts = Ports<StreamBatch, TxnGroup>;

const ROOT = new URL("../../../../", import.meta.url);
export const CODE_CONTRACTS = fileURLToPath(new URL("packages/db/contracts/code/", ROOT));
const DOMAINS = new URL("packages/db/ddl/domains.json", ROOT);
const DRAFT_SYNC = new URL("packages/db/ddl/draft/sync.sql", ROOT);

/** The harness's marker collection in the application database. */
export const MARKERS = "_raw_zone_spike";
/** Long enough that no image expires during a replay; finite, as an archive start requires. */
const IMAGE_EXPIRY_S = 3 * 24 * 3600;
/** The bridge reads only its own path from the archive-meta file; main() is handed the JSON. */
const ARCHIVE_META_PATH = "/raw-zone-spike/archive-meta.json";
/** The token of a seeded raw.docs row: an empty BSON document, as the e2e snapshot rows carry. */
const SEED_TOKEN = new Uint8Array([5, 0, 0, 0, 0]);
const SEED_BATCH = 500;
const ORACLE_PAGE = 5000;
const CODE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

/** The target Postgres: the bridge's connections, and the harness's own. */
export interface SpikeTargets {
  /** What the bridge's config reads as SYNC_BRIDGE_PG_URL; its URL rules apply. */
  readonly pgUrl: string;
  /** A SQL client and writer lock for one bridge command; main() ends the client. */
  bridge(): { readonly sql: SqlClient & { end(): Promise<void> }; readonly lock: WriterLock };
  /** The harness's own connection: DDL, the raw.docs seed, the measurements and the oracle. */
  readonly sql: SqlClient;
}

/** The live state handed to `inspect` before teardown. */
export interface SpikeView {
  readonly db: Db;
  readonly sql: SqlClient;
  /** The last committed group's clusterTime, or null before the first. */
  readonly lastClusterTime: OplogTs | null;
}

export interface SpikeOptions {
  readonly seedArchive: string;
  readonly gzip?: boolean;
  /** A BSON file of oplog entries, as mongodump writes local.oplog.rs. */
  readonly oplogFile: string;
  readonly database: string;
  /** The code contracts the registry reads; default packages/db/contracts/code. */
  readonly contractsDir?: string;
  readonly mongod: string;
  readonly mongorestore: string;
  readonly targets: SpikeTargets;
  readonly wiredTigerCacheGB?: number;
  /** The run stops reading after this long and reports end-not-reached (default 4 h). */
  readonly deadlineMs?: number;
  /** Where the run's temporary directory goes (default the OS temp dir); removed at the end. */
  readonly tmpRoot?: string;
  /** Value-free progress and the bridge's own lines. */
  log(line: string): void;
  /** The rs0 tier's own check, run against the live mongod before teardown. */
  inspect?(view: SpikeView): Promise<void>;
  now?(): Date;
}

const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash("sha256").update(bytes).digest());
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** The name only: a message could quote a value. */
function errorName(error: unknown): string {
  return error instanceof Error && /^[A-Za-z][A-Za-z0-9]{0,63}$/.test(error.name) ? error.name : "non-Error";
}

/** Runs one step; any failure becomes `code`, with the error's name logged. */
async function step<T>(code: string, log: (line: string) => void, fn: () => Promise<T> | T): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof SpikeStepError) throw error;
    log(`${code} (${errorName(error)})`);
    throw new SpikeStepError(code);
  }
}

/** The SQL text of a DDL script, one statement each, comments dropped. */
function statementsOf(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

function loadContracts(dir: string): Contract[] {
  const contracts: Contract[] = [];
  for (const name of readdirSync(dir).filter((file) => file.endsWith(".json")).sort()) {
    const checked = validateContract(JSON.parse(readFileSync(join(dir, name), "utf8")));
    if (!checked.ok) throw new SpikeStepError("contract-invalid");
    contracts.push(checked.contract);
  }
  return contracts;
}

/** The application collections: real collections, not views, not system.*. */
async function collectionsOf(db: Db): Promise<string[]> {
  const listed = await db.listCollections({ type: "collection" }, { nameOnly: true }).toArray();
  return listed.map((info) => info.name).filter((name) => !name.startsWith("system.")).sort();
}

/** Inserts a marker outside any session; returns its operationTime. */
async function marker(db: Db, id: string): Promise<OplogTs> {
  const reply = await db.command({ insert: MARKERS, documents: [{ _id: id }] });
  const time = reply.operationTime as { t: number; i: number } | undefined;
  if (time === undefined) throw new SpikeStepError("marker-no-operation-time");
  return { t: time.t, i: time.i };
}

/**
 * The `cursor` of a raw find or getMore reply, its batch left as raw
 * documents. The driver returns a raw reply whole, as bytes, or with the top
 * level parsed and `cursor` left as bytes.
 */
function cursorOf(reply: unknown): { batch: Uint8Array[]; id: Long } {
  const raw = { fieldsAsRaw: { firstBatch: true, nextBatch: true }, promoteLongs: false } as const;
  const bytes = reply instanceof Uint8Array ? reply : (reply as { cursor?: unknown }).cursor;
  if (!(bytes instanceof Uint8Array)) throw new SpikeStepError("find-reply-not-raw");
  const parsed = BSON.deserialize(bytes, raw) as { cursor?: Document } & Document;
  const cursor = (reply instanceof Uint8Array ? parsed.cursor : parsed) as {
    firstBatch?: Uint8Array[];
    nextBatch?: Uint8Array[];
    id: Long;
  };
  return { batch: cursor.firstBatch ?? cursor.nextBatch ?? [], id: cursor.id };
}

/** Every document of `coll` as its exact bytes, a batch at a time, with its documentKey bytes. */
async function* documentsOf(db: Db, coll: string): AsyncGenerator<{ id: Uint8Array; doc: Uint8Array }[]> {
  const session = db.client.startSession();
  const keyed = (batch: readonly Uint8Array[]) =>
    batch.map((raw) => {
      const doc = new Uint8Array(raw);
      const { _id } = BSON.deserialize(doc, { promoteValues: false }) as { _id: unknown };
      return { id: new Uint8Array(BSON.serialize({ _id })), doc };
    });
  try {
    let cursor = cursorOf(await db.command({ find: coll, filter: {}, batchSize: 1000 }, { raw: true, session }));
    yield keyed(cursor.batch);
    while (!cursor.id.isZero()) {
      cursor = cursorOf(await db.command({ getMore: cursor.id, collection: coll, batchSize: 1000 }, { raw: true, session }));
      yield keyed(cursor.batch);
    }
  } finally {
    await session.endSession();
  }
}

interface ContractTarget {
  readonly contract: Contract;
  /** Its domain's Postgres schema; checked to be a plain lower-case name. */
  readonly schema: string;
}

/** Every contract the target gets D1 tables for (all but exclude-ephemeral), with its schema. */
function contractTargets(contracts: readonly Contract[]): ContractTarget[] {
  const domains = parseDomains(JSON.parse(readFileSync(DOMAINS, "utf8")));
  return contracts
    .filter((contract) => contract.collection_disposition !== "exclude-ephemeral")
    .map((contract) => {
      const schema = resolveDomain(contract, domains);
      if (!SCHEMA_NAME.test(schema)) throw new SpikeStepError("schema-name-invalid");
      return { contract, schema };
    });
}

/** The bridge's schema and the D1 tables of every contract target, as prepareContractTables does for one. */
async function prepareTarget(sql: SqlClient, targets: readonly ContractTarget[]): Promise<void> {
  await applySyncSchema(sql);
  for (const statement of statementsOf(readFileSync(DRAFT_SYNC, "utf8"))) await sql.query(statement);
  for (const { contract, schema } of targets) {
    await sql.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    for (const statement of statementsOf(emitContract(contract, { schema }).sql)) await sql.query(statement);
  }
}

/** raw.docs as the loader's snapshot would leave it: every document at T0, cluster_time = the start. */
async function seedRawDocs(
  db: Db,
  sql: SqlClient,
  registry: TransformRegistry,
  t0: OplogTs,
): Promise<{ collections: number; documents: number }> {
  const clusterTime = snapshotSrcTs({ startAt: t0 });
  let collections = 0;
  let documents = 0;
  for (const coll of await collectionsOf(db)) {
    const ns = `${db.databaseName}.${coll}`;
    if (registry.resolve(ns) === "excluded") continue;
    collections += 1;
    for await (const batch of documentsOf(db, coll)) {
      for (let at = 0; at < batch.length; at += SEED_BATCH) {
        const rows = batch.slice(at, at + SEED_BATCH);
        const params: (string | bigint | Uint8Array)[] = [];
        const values = rows.map(({ id, doc }) => {
          const stored = registry.dispose(ns, doc);
          const base = params.length;
          params.push(ns, id, stored, clusterTime, SEED_TOKEN, sha256(stored));
          return `($${base + 1}::text, $${base + 2}::bytea, $${base + 3}::bytea, $${base + 4}::bigint, $${base + 5}::bytea, $${base + 6}::bytea)`;
        });
        await sql.query(`INSERT INTO raw.docs (ns, id, doc, cluster_time, token, sha256) VALUES ${values.join(", ")}`, params);
        documents += rows.length;
      }
    }
  }
  return { collections, documents };
}

async function pgSample(sql: SqlClient): Promise<PgSample> {
  const { rows } = await sql.query<{ database_size: bigint; raw_docs: bigint }>(
    `SELECT pg_database_size(current_database())::bigint AS database_size,
            COALESCE(pg_total_relation_size(to_regclass('raw.docs')), 0)::bigint AS raw_docs`,
  );
  return { databaseSize: Number(rows[0]!.database_size), rawDocsBytes: Number(rows[0]!.raw_docs) };
}

async function walInsertLsn(sql: SqlClient): Promise<string> {
  const { rows } = await sql.query<{ lsn: string }>("SELECT pg_current_wal_insert_lsn()::text AS lsn");
  return rows[0]!.lsn;
}

async function walBytesSince(sql: SqlClient, lsn: string): Promise<number> {
  const { rows } = await sql.query<{ bytes: bigint }>(
    "SELECT pg_wal_lsn_diff(pg_current_wal_insert_lsn(), $1::text::pg_lsn)::bigint AS bytes",
    [lsn],
  );
  return Number(rows[0]!.bytes);
}

/**
 * raw.docs against the source, document by document: the sha256 of each
 * source document's bytes (after the registry's disposition) against the
 * sha256 Postgres computes over the stored bytes. Excluded namespaces are
 * skipped, as the bridge writes nothing for them; a raw.docs row of any
 * namespace that is not one of the compared collections is extra.
 */
async function compareRawDocs(
  db: Db,
  sql: SqlClient,
  registry: TransformRegistry,
): Promise<NonNullable<SpikeMeasurements["oracle"]>> {
  let collections = 0;
  let compared = 0;
  let diffs = 0;
  let missing = 0;
  let extra = 0;
  const comparedNs = new Set<string>();
  for (const coll of await collectionsOf(db)) {
    const ns = `${db.databaseName}.${coll}`;
    if (registry.resolve(ns) === "excluded") continue;
    collections += 1;
    comparedNs.add(ns);
    const source = new Map<string, string>();
    for await (const batch of documentsOf(db, coll)) {
      for (const { id, doc } of batch) source.set(hex(id), hex(sha256(registry.dispose(ns, doc))));
    }
    let after: Uint8Array = new Uint8Array(0);
    for (;;) {
      const { rows } = await sql.query<{ id: Uint8Array; h: Uint8Array }>(
        `SELECT id, sha256(doc) AS h FROM raw.docs WHERE ns = $1::text AND id > $2::bytea ORDER BY id LIMIT ${ORACLE_PAGE}`,
        [ns, after],
      );
      for (const row of rows) {
        const key = hex(row.id);
        const expected = source.get(key);
        if (expected === undefined) {
          extra += 1;
          continue;
        }
        source.delete(key);
        compared += 1;
        if (expected !== hex(row.h)) diffs += 1;
      }
      if (rows.length < ORACLE_PAGE) break;
      after = rows.at(-1)!.id;
    }
    missing += source.size;
  }
  const { rows } = await sql.query<{ ns: string; n: bigint }>("SELECT ns, count(*)::bigint AS n FROM raw.docs GROUP BY ns");
  for (const row of rows) if (!comparedNs.has(row.ns)) extra += Number(row.n);
  return { collections, compared, diffs, missing, extra };
}

/** The schemas the bridge's own DDL creates (src/state/sync-schema.sql, the D1 draft). */
const BRIDGE_SCHEMAS = ["sync", "raw"];

/**
 * True when the target already holds any schema the spike would create: the
 * bridge's or a contract domain's. The spike writes only to a database of its
 * own, so a loaded or live database (which has the domain schemas) is refused
 * before anything is written to it. Schema names are plain lower-case names,
 * so they travel as one comma-separated parameter.
 */
async function targetHolds(sql: SqlClient, schemas: readonly string[]): Promise<boolean> {
  const { rows } = await sql.query<{ held: bigint }>(
    "SELECT count(*)::bigint AS held FROM pg_namespace WHERE nspname = ANY (string_to_array($1::text, ','))",
    [[...new Set(schemas)].join(",")],
  );
  return rows[0]!.held > 0n;
}

/** Turns images on for every collection, and creates each contracted collection the seed lacks, with images. */
async function enableImages(db: Db, contracted: readonly string[]): Promise<void> {
  const present = new Set(await collectionsOf(db));
  for (const coll of present) await db.command({ collMod: coll, changeStreamPreAndPostImages: { enabled: true } });
  for (const coll of contracted) {
    if (!present.has(coll)) await db.createCollection(coll, { changeStreamPreAndPostImages: { enabled: true } });
  }
}

/** Replays the oplog slice: mongorestore wants a dump directory, so it gets an empty one and the file by --oplogFile. */
async function replayOplog(mongod: LocalMongod, options: SpikeOptions, tmp: string): Promise<void> {
  const empty = join(tmp, "replay");
  mkdirSync(empty, { mode: 0o700 });
  const code = await runTool(
    options.mongorestore,
    ["--uri", mongod.uri(), "--oplogReplay", `--oplogFile=${options.oplogFile}`, "--quiet", empty],
    "mongorestore-not-found",
  );
  if (code !== 0) throw new SpikeStepError("oplog-replay-failed");
}

export async function runRawZoneSpike(options: SpikeOptions): Promise<RawZoneSpikeReport> {
  const now = options.now ?? (() => new Date());
  const log = options.log;
  const { sql } = options.targets;
  const database = options.database;
  const contractsDir = options.contractsDir ?? CODE_CONTRACTS;
  const started = performance.now();

  let input: SpikeMeasurements["input"] = { seedArchiveBytes: 0, oplogBytes: 0, oplogEntries: 0, contracts: 0 };
  let seed: SpikeMeasurements["seed"] = null;
  let pg: SpikeMeasurements["pg"] = null;
  let oracle: SpikeMeasurements["oracle"] = null;
  const bridge = { initExit: null as number | null, runExit: null as number | null, state: null as string | null, reason: null as string | null, endReached: false };
  let replayMs: number | null = null;
  let failure: string | null = null;
  /** Every applied group: its clusterTime as the int64 the store holds, and how long apply() took. */
  const samples: { ct: bigint; ms: number }[] = [];
  let t0: bigint | null = null;
  let until: bigint | null = null;

  const tmp = mkdtempSync(join(options.tmpRoot ?? tmpdir(), "raw-zone-spike-"));
  let mongod: LocalMongod | null = null;
  try {
    const contracts = await step("contracts-unreadable", log, () => loadContracts(contractsDir));
    input = await step("inputs-unreadable", log, () => ({
      seedArchiveBytes: statSync(options.seedArchive).size,
      oplogBytes: statSync(options.oplogFile).size,
      oplogEntries: countBsonDocuments(options.oplogFile),
      contracts: contracts.length,
    }));
    const tables = await step("domains-invalid", log, () => contractTargets(contracts));
    const schemas = [...BRIDGE_SCHEMAS, ...tables.map(({ schema }) => schema)];
    if (await step("target-unreadable", log, () => targetHolds(sql, schemas))) throw new SpikeStepError("target-not-empty");
    const registry = await step("registry-invalid", log, () => createTransformRegistry({ contractsDir }));
    const contracted = await step("registry-invalid", log, () => contractedCollections(database, contractsDir));

    // 1-2. mongod, the seed, the images and T0.
    log("starting mongod (single-node replica set rs0)");
    mongod = await startMongod({
      binary: options.mongod,
      dir: join(tmp, "mongod"),
      ...(options.wiredTigerCacheGB === undefined ? {} : { wiredTigerCacheGB: options.wiredTigerCacheGB }),
    });
    const live = mongod;
    const db = live.client.db(database);
    await step("image-window-failed", log, () =>
      live.client.db("admin").command({
        setClusterParameter: { changeStreamOptions: { preAndPostImages: { expireAfterSeconds: IMAGE_EXPIRY_S } } },
      }),
    );
    log("restoring the seed archive");
    const restored = await runTool(
      options.mongorestore,
      ["--uri", live.uri(), `--archive=${options.seedArchive}`, ...(options.gzip === true ? ["--gzip"] : []), "--nsInclude", `${database}.*`, "--quiet"],
      "mongorestore-not-found",
    );
    if (restored !== 0) throw new SpikeStepError("seed-restore-failed");
    await step("images-failed", log, () => enableImages(db, contracted));
    const startAt = await step("marker-failed", log, () => marker(db, "start"));
    t0 = tsToInt64(startAt);

    // 3. The target: schema, D1 tables, init, the raw.docs seed.
    log(`preparing the target (${contracts.length} contracts)`);
    await step("target-ddl-failed", log, () => prepareTarget(sql, tables));

    let reached: bigint | null = null;
    let stopReading = false;
    const past = () => stopReading || (until !== null && reached !== null && reached >= until);
    const connect = async (config: BridgeConfig): Promise<BridgePorts> => {
      const mongo = new MongoClient(config.mongo.uri, { appName: "raw-zone-spike-bridge", serverSelectionTimeoutMS: 10_000 });
      const target = options.targets.bridge();
      const real: BridgePorts = await connectPorts(config, {
        registry: () => createTransformRegistry({ contractsDir }),
        targets: () => ({ mongo, sql: target.sql, lock: target.lock }),
        now,
        contracted: () => contracted,
      });
      return {
        store: real.store,
        grouper: real.grouper,
        writerLock: real.writerLock,
        probe: real.probe,
        close: real.close,
        // A fresh replica set holds no 24 h of oplog: the windows are checked with a 0 s margin.
        preOpen: (start, opts) =>
          preOpenCheck(mongo, start, now(), {
            marginSeconds: 0,
            resumeAt: opts?.resumeAt ?? null,
            contracted: { database: config.mongo.database, collections: contracted },
          }),
        applier: {
          apply: async (group) => {
            const begun = performance.now();
            const outcome = await real.applier.apply(group);
            const ct = tsToInt64(group.maxClusterTime);
            samples.push({ ct, ms: performance.now() - begun });
            reached = ct;
            return outcome;
          },
          resumeFrom: (token, epoch) => real.applier.resumeFrom(token, epoch),
        },
        // Ends the stream once the end marker's group is committed (or the deadline passed), so main() returns.
        stream: (start) =>
          (async function* () {
            if (past()) return;
            for await (const batch of real.stream(start)) {
              yield batch;
              if (past()) return;
            }
          })(),
      };
    };
    const bridgeLine = { write: (chunk: string) => void chunk.split("\n").filter((line) => line !== "").forEach((line) => log(line)) };
    const archiveMeta = JSON.stringify({
      schema: "archive-meta/v1",
      namespaces: [],
      oplog: { entries: 1, first_ts: startAt, last_ts: startAt },
    });
    const deps: Deps<StreamBatch, TxnGroup> = {
      env: { ...process.env, SYNC_BRIDGE_MONGO_URI: live.uri(database), SYNC_BRIDGE_PG_URL: options.targets.pgUrl },
      stdout: bridgeLine,
      stderr: bridgeLine,
      readFile: async () => archiveMeta,
      now,
      connect,
    };

    bridge.initExit = await main(["init", "--archive-meta", ARCHIVE_META_PATH], deps);
    if (bridge.initExit !== 0) throw new SpikeStepError("bridge-init-failed");
    log("seeding raw.docs at T0");
    seed = await step("seed-failed", log, () => seedRawDocs(db, sql, registry, startAt));
    const before = await step("measure-failed", log, () => pgSample(sql));
    const lsnBefore = await step("measure-failed", log, () => walInsertLsn(sql));

    // 4-5. The bridge streams while the day replays.
    const deadline = setTimeout(() => {
      stopReading = true;
    }, options.deadlineMs ?? 4 * 3600_000);
    deadline.unref();
    const run = main(["run"], deps);
    try {
      log(`replaying ${input.oplogEntries} oplog entries`);
      const replayStarted = performance.now();
      await replayOplog(live, options, tmp);
      replayMs = performance.now() - replayStarted;
      until = tsToInt64(await step("marker-failed", log, () => marker(db, "end")));
    } catch (error) {
      // The bridge must still stop: it ends at its next batch.
      stopReading = true;
      failure = error instanceof SpikeStepError ? error.code : "replay-failed";
    } finally {
      bridge.runExit = await run;
      clearTimeout(deadline);
    }

    // 6. Growth, the stored state and the oracle.
    const after = await step("measure-failed", log, () => pgSample(sql));
    pg = { before, after, walBytes: await step("measure-failed", log, () => walBytesSince(sql, lsnBefore)) };
    const stored = await step("measure-failed", log, async () => {
      const state = (await sql.query<{ state: string; reason: string | null }>("SELECT state, reason FROM sync.checkpoint WHERE id = 1")).rows[0];
      const last = (await sql.query<{ ct: bigint }>("SELECT group_max_cluster_time AS ct FROM sync.checkpoint_history ORDER BY seq DESC LIMIT 1")).rows[0];
      return { state: state?.state ?? null, reason: state?.reason ?? null, last: last?.ct ?? null };
    });
    bridge.state = stored.state;
    bridge.reason = stored.reason === null ? null : CODE.test(stored.reason) ? stored.reason : "unprintable-reason";
    bridge.endReached = until !== null && stored.last !== null && stored.last >= until;
    log("comparing raw.docs with the source");
    oracle = await step("oracle-failed", log, () => compareRawDocs(db, sql, registry));
    if (options.inspect !== undefined) {
      await options.inspect({ db, sql, lastClusterTime: stored.last === null ? null : int64ToTs(stored.last) });
    }
  } catch (error) {
    if (!(error instanceof SpikeStepError)) throw error;
    failure ??= error.code;
  } finally {
    if (mongod !== null) await mongod.stop();
    rmSync(tmp, { recursive: true, force: true });
  }

  const replayed = samples.filter(({ ct }) => t0 !== null && ct > t0 && (until === null || ct < until));
  return buildSpikeReport(
    {
      input,
      seed,
      applyMs: replayed.map(({ ms }) => ms),
      pg,
      bridge,
      oracle,
      elapsedMs: { replay: replayMs, total: performance.now() - started },
      failure,
    },
    now(),
  );
}
