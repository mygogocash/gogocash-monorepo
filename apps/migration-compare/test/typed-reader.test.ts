// K12 (#3017): the typed reader over the bridge's D1 tables. Every row here
// is written by the real #3020 applier (apps/sync-bridge createApplier, its
// transform registry and its forward binder) into the D1 tables the emitter
// itself builds (packages/db emitContract, codec columns included since
// #3026), on PGlite. The compare then reads them back through
// sqlTypedRowsReader and checks every contracted document typed against its
// archive truth. Synthetic documents, generated documents and test keys only.

import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

import type { PGlite, Transaction } from "@electric-sql/pglite";
import { BSON, Decimal128, EJSON } from "bson";

import { modelFor, toMongo, toPg, type TransformModel } from "../../../packages/data-model/src/index.ts";
import { EXTRA_EJSON } from "../../../packages/data-model/src/transform/codec.ts";
import { keyPassesCheck } from "../../../packages/data-model/src/transform/to-pg.ts";
import {
  arr,
  binary,
  date,
  decimal128,
  doc,
  double,
  int32,
  nul,
  objectId,
  str,
  sub,
  symbol,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import { allTypesContract, generateDocument } from "../../../packages/data-model/test/property/generators.ts";
import { createRng } from "../../../packages/data-model/test/property/prng.ts";
import type { Contract } from "../../../packages/db/src/contract.ts";
import { parseDomains, resolveDomain, type Domains } from "../../../packages/db/src/ddl/domains.ts";
import { emitContract, validateContract } from "../../../packages/db/src/index.ts";
import { createApplier, type Applier } from "../../sync-bridge/src/apply/applier.ts";
import { createTransformRegistry } from "../../sync-bridge/src/apply/transform-registry.ts";
import type { SqlClient, SqlQueryable as BridgeQueryable } from "../../sync-bridge/src/sql/client.ts";
import { applySyncSchema as applyBridgeSchema, createCheckpointStore } from "../../sync-bridge/src/state/store.ts";
import { planCanaries, seedOfHex } from "../src/canary/plan.ts";
import { keyHex } from "../src/compare/key.ts";
import { runCompare, type CompareRun } from "../src/compare/run-compare.ts";
import { sqlTargetReader } from "../src/compare/target.ts";
import { EXTRAS_COLUMN, loadD1Schemas, sqlTypedRowsReader, TypedReadError } from "../src/compare/typed-reader.ts";
import { EXIT, main } from "../src/main.ts";
import type { PgConnection, SqlParam } from "../src/sql/session.ts";
import { archiveOf, archiveStream, entry, keyOf, noopOp } from "./support/archives.ts";
import { pgliteConnection } from "./support/pglite.ts";

const ROOT = new URL("../../../", import.meta.url);
const CODE_CONTRACTS = new URL("packages/db/contracts/code/", ROOT);
const DOMAINS = new URL("packages/db/ddl/domains.json", ROOT);

const DB = "gogocash";
const BRIDGE_START = { t: 1_790_000_000, i: 1 };
/** The bridge's group: before T0, so no raw.docs row is after it. */
const GROUP_TS = { t: 1_790_000_050, i: 1 };
/** The archive's T0: its last oplog entry. */
const T0 = { t: 1_790_000_100, i: 1 };

type Conn = Awaited<ReturnType<typeof pgliteConnection>>;

// --- The bridge over one PGlite database ------------------------------------

const INT8 = 20;
const PGLITE_OPTIONS = { parsers: { [INT8]: (value: string) => BigInt(value) } };

/** The bridge's SqlClient over the compare's PGlite session (one session, so one transaction at a time). */
function bridgeClient(conn: Conn): SqlClient {
  const on = (target: PGlite | Transaction): BridgeQueryable => ({
    async query<Row extends Record<string, unknown>>(text: string, params?: readonly unknown[]) {
      const result = await target.query<Row>(text, params === undefined ? [] : [...params], PGLITE_OPTIONS);
      return { rows: result.rows, rowCount: Math.max(result.affectedRows ?? 0, result.rows.length) };
    },
  });
  return {
    ...on(conn.db),
    transaction: (fn) => conn.db.transaction((tx) => fn(on(tx))),
  };
}

/** Statements of a file whose statements end with `;` at the end of a line. */
function statementsOf(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

interface BridgeDb {
  readonly conn: Conn;
  /** One applier group at `ts`: each document upserted as its post-image. */
  apply(ts: { t: number; i: number }, docs: readonly (readonly [string, Uint8Array])[]): Promise<void>;
}

let tokens = 0;

/**
 * A database as the bridge leaves it: its sync and raw schemas, the D1 money
 * register, the emitter's tables for `contracts` in the schemas `domains`
 * resolves, an initialised checkpoint and an applier over the same
 * contracts directory and domains file.
 */
async function bridgeDb(options: {
  readonly contracts: readonly Contract[];
  readonly domains: Domains;
  readonly contractsDir?: string;
  readonly domainsFile?: string;
}): Promise<BridgeDb> {
  const conn = await pgliteConnection();
  const sql = bridgeClient(conn);
  await applyBridgeSchema(sql);
  const draft = readFileSync(new URL("packages/db/ddl/draft/sync.sql", ROOT), "utf8");
  for (const statement of statementsOf(draft)) await sql.query(statement);
  for (const contract of options.contracts) {
    const schema = resolveDomain(contract, options.domains);
    await sql.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    for (const statement of statementsOf(emitContract(contract, { schema }).sql)) await sql.query(statement);
  }
  await createCheckpointStore(sql).init({ startAt: BRIDGE_START, t0: BRIDGE_START });
  const applier: Applier = createApplier({
    sql,
    registry: createTransformRegistry({
      ...(options.contractsDir === undefined ? {} : { contractsDir: options.contractsDir }),
      ...(options.domainsFile === undefined ? {} : { domainsFile: options.domainsFile }),
    }),
  });
  return {
    conn,
    async apply(ts, docs) {
      tokens += 1;
      await applier.apply({
        maxClusterTime: ts,
        resumeToken: BSON.serialize({ _data: `82${tokens.toString(16).padStart(8, "0")}` }),
        results: docs.map(([ns, raw]) => ({ kind: "upsert", ns, documentKey: keyOf(raw), postImage: raw })),
        expanded: [],
      });
    },
  };
}

function loadContract(name: string): Contract {
  const checked = validateContract(JSON.parse(readFileSync(new URL(`${name}.json`, CODE_CONTRACTS), "utf8")));
  assert.ok(checked.ok, `${name} must validate`);
  return checked.contract;
}

// --- The documents ----------------------------------------------------------

const oid = (n: number) => Uint8Array.from([0x65, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0, 0, n]);
const decimal = (text: string) => Decimal128.fromString(text).bytes;
/** 9999-12-31T23:59:59.999Z, PG's last instant (past int64 microseconds) and its first. */
const LAST_9999_MS = 253_402_300_799_999n;
const PG_LAST_MS = 9_224_318_016_000_000n - 1n;
const PG_FIRST_MS = -210_866_803_200_000n;

/** siwenonces in the emitted column order, so it needs no envelope. */
const siwe = (n: number, nonce: string) =>
  doc(
    objectId("_id", oid(n)),
    int32("__v", 0),
    str("address", "0xsynthetic"),
    date("createdAt", 1_759_000_000_123n),
    str("nonce", nonce),
    date("updatedAt", 1_759_000_000_124n),
  );
/** Stored order differs from the column order: toPg keeps it in _extra_bson. */
const SIWE_MISORDERED = doc(objectId("_id", oid(3)), str("nonce", "synthetic-3"), str("address", "0xsynthetic"));
const SIWE = [siwe(1, "synthetic-1"), siwe(2, "synthetic-2"), SIWE_MISORDERED];

/** missingorders: a (id__t, id) key, every field in the extras. */
const ORDER_OID = doc(objectId("_id", oid(40)), str("note", "synthetic order"), int32("amount", 5));
const ORDER_STRING = doc(str("_id", "synthetic-order-key"), str("note", "synthetic"), double("ratio", -0));
const ORDERS = [ORDER_OID, ORDER_STRING];

/**
 * -0 in a float8 column, a money double -0 (numeric plus its flag), 1.0, the
 * 9999 boundary, text that starts with U+FEFF, a binary subtype, an explicit
 * null and three child rows.
 */
const ALL_1 = doc(
  objectId("_id", oid(10)),
  double("f_double", -0),
  str("f_string", new TextEncoder().encode("สวัสดี")),
  nul("f_oid"),
  date("f_date", LAST_9999_MS),
  decimal128("f_decimal", decimal("1.0")),
  binary("f_bin", 4, [1, 2, 3]),
  symbol("f_symbol", [0xef, 0xbb, 0xbf, 0x73]),
  str("currency", "THB"),
  double("f_money", -0),
  nul("f_obj"),
  arr(
    "lines",
    ...[0, 1, 2].map(
      (n) => (name: string) =>
        sub(name, objectId("_id", oid(100 + n)), int32("amount", n * 10), str("note", `line ${n}`)),
    ),
  ),
  arr("vals", (name) => double(name, -0), (name) => double(name, 1.5), (name) => double(name, 2.25)),
  date("expires", LAST_9999_MS),
);
/** 1.00 beside 1.0, a double float8 text would round, PG's first and last instants, an empty child array. */
const ALL_2 = doc(
  objectId("_id", oid(11)),
  double("f_double", 0.1 + 0.2),
  date("f_date", PG_LAST_MS),
  decimal128("f_decimal", decimal("1.00")),
  binary("f_bin", 0, [9]),
  double("f_money", 0),
  arr("lines"),
  date("expires", PG_FIRST_MS),
);

const ALL_TYPES = allTypesContract();
const ALL_MODEL = modelFor(ALL_TYPES);
const GENERATED_CASES = Number(process.env.COMPARE_TYPED_CASES ?? "90");
const GENERATED_SEED = Number(process.env.COMPARE_TYPED_SEED ?? "3017") >>> 0;
const caseSeed = (seed: number, index: number) => (seed ^ Math.imul(index + 1, 0x9e3779b1)) >>> 0;

/**
 * Generated all-types documents the bridge can write: toPg refuses an _id
 * with no canonical key text (the applier halts on it), and D1's key CHECK
 * refuses a non-hex key in an ObjectId table.
 */
function generatedDocuments(): Uint8Array[] {
  const out: Uint8Array[] = [];
  const keys = new Set([ALL_1, ALL_2].map((raw) => keyHex(keyOf(raw))));
  for (let index = 0; index < GENERATED_CASES; index += 1) {
    const raw = generateDocument(createRng(caseSeed(GENERATED_SEED, index)), ALL_MODEL);
    try {
      if (!keyPassesCheck(ALL_MODEL, toPg(ALL_MODEL, raw))) continue;
    } catch {
      continue;
    }
    const key = keyHex(keyOf(raw));
    if (keys.has(key)) continue;
    keys.add(key);
    out.push(raw);
  }
  return out;
}

// --- The shared database ----------------------------------------------------

let dir: string;
let contractsDir: string;
let domainsFile: string;
let db: BridgeDb;
let archive: Uint8Array;
let total: number;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "typed-reader-"));
  contractsDir = join(dir, "contracts");
  mkdirSync(contractsDir);
  for (const name of ["siwenonces", "missingorders"]) {
    copyFileSync(new URL(`${name}.json`, CODE_CONTRACTS), join(contractsDir, `${name}.json`));
  }
  writeFileSync(join(contractsDir, "d2_all_types.json"), JSON.stringify(ALL_TYPES));
  // The real domains, plus a schema for the synthetic all-types collection.
  const domainsJson = JSON.parse(readFileSync(DOMAINS, "utf8"));
  domainsJson.collections = { ...domainsJson.collections, d2_all_types: "app_config" };
  domainsFile = join(dir, "domains.json");
  writeFileSync(domainsFile, JSON.stringify(domainsJson));

  const generated = generatedDocuments();
  assert.ok(generated.length >= GENERATED_CASES * 0.6, `only ${generated.length} generated documents are writable`);
  const allDocs = [ALL_1, ALL_2, ...generated];
  total = SIWE.length + ORDERS.length + allDocs.length;
  db = await bridgeDb({
    contracts: [loadContract("siwenonces"), loadContract("missingorders"), ALL_TYPES],
    domains: parseDomains(domainsJson),
    contractsDir,
    domainsFile,
  });
  await db.apply(GROUP_TS, [
    ...SIWE.map((raw) => [`${DB}.siwenonces`, raw] as const),
    ...ORDERS.map((raw) => [`${DB}.missingorders`, raw] as const),
    ...allDocs.map((raw) => [`${DB}.d2_all_types`, raw] as const),
  ]);
  archive = archiveOf(
    [
      { db: DB, collection: "siwenonces", docs: SIWE },
      { db: DB, collection: "missingorders", docs: ORDERS },
      { db: DB, collection: "d2_all_types", docs: allDocs },
    ],
    [entry(T0.t, T0.i, noopOp())],
  );
});

after(async () => {
  await db?.conn.end();
  rmSync(dir, { recursive: true, force: true });
});

/** The compare of the shared archive, typed through the D1 tables. */
function compare(options: { readonly batchSize?: number } = {}): Promise<CompareRun> {
  const schemas = loadD1Schemas({ contractsDir, domainsFile });
  return runCompare(archiveStream(archive), sqlTargetReader(db.conn), {
    t0: T0,
    database: DB,
    contractsDir,
    typed: sqlTypedRowsReader(db.conn, schemas, options),
  });
}

/** Runs `fn` inside a transaction that is always rolled back. */
async function rolledBack<T>(fn: () => Promise<T>): Promise<T> {
  await db.conn.query("BEGIN");
  try {
    return await fn();
  } finally {
    await db.conn.query("ROLLBACK");
  }
}

const schemaOf = (collection: string) =>
  resolveDomain(
    collection === "d2_all_types" ? ALL_TYPES : loadContract(collection),
    parseDomains(JSON.parse(readFileSync(domainsFile, "utf8"))),
  );

// --- Tests ------------------------------------------------------------------

test("rows the bridge applier wrote compare typed-equal to the archive, every document checked", async () => {
  const run = await compare();
  assert.deepEqual(run.diffs, []);
  assert.equal(run.report.typed, "checked");
  assert.equal(run.report.complete, true);
  assert.equal(run.report.checked, total);
  assert.equal(run.report.equal, total);
  assert.deepEqual(
    run.report.namespaces.map((n) => [n.ns, n.model, n.documents, n.diffs]),
    [
      [`${DB}.d2_all_types`, "contract", total - SIWE.length - ORDERS.length, 0],
      [`${DB}.missingorders`, "contract", ORDERS.length, 0],
      [`${DB}.siwenonces`, "contract", SIWE.length, 0],
    ],
  );
  // Batches smaller than a namespace read the same rows.
  assert.deepEqual((await compare({ batchSize: 2 })).diffs, []);
});

test("the reader gives back toPg's cells exactly whatever the session's output settings", async () => {
  const reader = sqlTypedRowsReader(db.conn, loadD1Schemas({ contractsDir, domainsFile }));
  const keys = [ALL_1, ALL_2, doc(objectId("_id", oid(99)))].map(keyOf);
  const read = await rolledBack(async () => {
    for (const setting of [
      "SET LOCAL extra_float_digits = -15",
      "SET LOCAL bytea_output = 'escape'",
      "SET LOCAL TimeZone = 'Pacific/Kiritimati'",
      "SET LOCAL DateStyle = 'SQL, DMY'",
      "SET LOCAL IntervalStyle = 'sql_standard'",
    ]) {
      await db.conn.query(setting);
    }
    return reader.rows(`${DB}.d2_all_types`, ALL_MODEL, keys);
  });
  assert.equal(read.size, 2, "a key with no row must be left out");
  const rows1 = read.get(keyHex(keys[0]!))!;
  const rows2 = read.get(keyHex(keys[1]!))!;
  assert.deepEqual(toMongo(ALL_MODEL, rows1), ALL_1);
  assert.deepEqual(toMongo(ALL_MODEL, rows2), ALL_2);
  const c1 = rows1.parent.cells;
  const c2 = rows2.parent.cells;
  assert.ok(Object.is(c1.f_double, -0));
  assert.equal(c2.f_double, 0.30000000000000004);
  assert.equal(c1.f_money, "0");
  assert.equal(c1.f_money_neg_zero, true);
  assert.ok(!("f_money_neg_zero" in c2), "a NULL codec cell is left out, as toPg leaves it out");
  assert.equal(c1.f_decimal, "1.0");
  assert.equal(c2.f_decimal, "1.00");
  assert.equal(c1.f_date, LAST_9999_MS * 1000n);
  assert.equal(c2.f_date, PG_LAST_MS * 1000n);
  assert.equal(c2.expires, PG_FIRST_MS * 1000n);
  assert.equal(c1.f_symbol, "﻿s");
  assert.deepEqual(c1.f_bin, new Uint8Array([1, 2, 3]));
  assert.equal(c1.f_bin__subtype, 4);
  assert.deepEqual(c1._null_present, ["f_oid"]);
  assert.deepEqual(
    rows1.children.map((row) => [row.table, row.cells.ordinal]),
    [
      ["d2_all_types__lines", 0],
      ["d2_all_types__lines", 1],
      ["d2_all_types__lines", 2],
      ["d2_all_types__vals", 0],
      ["d2_all_types__vals", 1],
      ["d2_all_types__vals", 2],
    ],
  );
  assert.deepEqual(rows2.children, []);
});

test("a mutated typed cell is a typed diff of the expected kind at a value-free path; raw.docs stays equal", async () => {
  const all = `"${schemaOf("d2_all_types")}"`;
  const siweTable = `"${schemaOf("siwenonces")}".siwenonces`;
  const ordersTable = `"${schemaOf("missingorders")}".missingorders`;
  const run = await rolledBack(async () => {
    await db.conn.query(`UPDATE ${siweTable} SET nonce = 'MUTATED_VALUE' WHERE id = $1`, [
      Buffer.from(oid(1)).toString("hex"),
    ]);
    await db.conn.query(`UPDATE ${all}.d2_all_types SET f_money_neg_zero = NULL WHERE id = $1`, [
      Buffer.from(oid(10)).toString("hex"),
    ]);
    await db.conn.query(`UPDATE ${all}.d2_all_types__lines SET amount = 99 WHERE parent_id = $1 AND ordinal = 1`, [
      Buffer.from(oid(10)).toString("hex"),
    ]);
    // Another type tag: the row no longer holds this document's key.
    await db.conn.query(`UPDATE ${ordersTable} SET id__t = id__t + 1 WHERE id = 'synthetic-order-key'`);
    return compare();
  });
  const idOf = (raw: Uint8Array) => run.idOfKey(keyOf(raw));
  const tuples = run.diffs
    .map((d) => [d.ns, d.id, d.target, d.path, d.kind, d.window])
    .sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  assert.deepEqual(
    tuples,
    [
      [`${DB}.d2_all_types`, idOf(ALL_1), "typed", "f_money", "negative-zero", "exact"],
      [`${DB}.d2_all_types`, idOf(ALL_1), "typed", "lines[1].amount", "value", "exact"],
      [`${DB}.missingorders`, idOf(ORDER_STRING), "typed", "", "missing-in-target", "exact"],
      [`${DB}.siwenonces`, idOf(SIWE[0]!), "typed", "nonce", "value", "exact"],
    ].sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)),
  );
  assert.ok(run.diffs.every((d) => d.target === "typed"), "raw.docs is untouched");
  assert.ok(!JSON.stringify(run).includes("MUTATED_VALUE"));
  assert.ok(!JSON.stringify(run).includes("synthetic-order-key"));
});

test("a D1 table or codec column the session cannot see fails the night closed, naming no value", async () => {
  const siweTable = `"${schemaOf("siwenonces")}".siwenonces`;
  for (const [ddl, code] of [
    [`ALTER TABLE ${siweTable} DROP COLUMN _extra_bson`, "fidelity-column-missing"],
    [`ALTER TABLE ${siweTable} DROP COLUMN nonce`, "column-missing"],
    [`DROP TABLE ${siweTable}`, "table-missing"],
  ] as const) {
    await rolledBack(async () => {
      await db.conn.query(ddl);
      await assert.rejects(compare(), (error: unknown) => {
        assert.ok(error instanceof TypedReadError, String(error));
        assert.equal(error.code, code);
        assert.equal(error.message, `${code}: ${schemaOf("siwenonces")}.siwenonces`);
        return true;
      });
    });
  }
});

test("a key asked for twice is read once, not taken for a key two rows hold", async () => {
  const reader = sqlTypedRowsReader(db.conn, loadD1Schemas({ contractsDir, domainsFile }));
  const model = modelFor(loadContract("siwenonces"));
  const key = keyOf(SIWE[0]!);
  const read = await reader.rows(`${DB}.siwenonces`, model, [key, key, keyOf(SIWE[1]!)]);
  assert.equal(read.size, 2);
  assert.deepEqual(toMongo(model, read.get(keyHex(key))!), SIWE[0]);
});

test("a model whose children would join a type-tagged key is refused, as the loader refuses it", async () => {
  const [idSlot, ...rest] = ALL_MODEL.slots;
  assert.ok(idSlot !== undefined && idSlot.shape.kind === "id");
  const tagged: TransformModel = {
    ...ALL_MODEL,
    slots: [{ ...idSlot, shape: { ...idSlot.shape, tag: "id__t" } }, ...rest],
  };
  const reader = sqlTypedRowsReader(db.conn, loadD1Schemas({ contractsDir, domainsFile }));
  await assert.rejects(reader.rows(`${DB}.d2_all_types`, tagged, [keyOf(ALL_1)]), (error: unknown) => {
    assert.ok(error instanceof TypedReadError);
    assert.equal(error.code, "layout-unsupported");
    return true;
  });
});

test("the reader's extras column is the codec's", () => {
  assert.equal(EXTRAS_COLUMN, EXTRA_EJSON);
});

test("contracts or domains the reader cannot place fail at construction, before any read", () => {
  const unmapped = join(dir, "unmapped.json");
  const domainsJson = JSON.parse(readFileSync(domainsFile, "utf8"));
  delete domainsJson.collections.d2_all_types;
  writeFileSync(unmapped, JSON.stringify(domainsJson));
  assert.throws(
    () => loadD1Schemas({ contractsDir, domainsFile: unmapped }),
    (error: unknown) => error instanceof TypedReadError && error.code === "domain-unmapped",
  );
  const broken = join(dir, "broken.json");
  writeFileSync(broken, "{");
  assert.throws(
    () => loadD1Schemas({ contractsDir, domainsFile: broken }),
    (error: unknown) => error instanceof TypedReadError && error.code === "domains-invalid",
  );
  assert.throws(
    () => loadD1Schemas({ contractsDir: join(dir, "absent"), domainsFile }),
    (error: unknown) => error instanceof TypedReadError && error.code === "contracts-unreadable",
  );
});

// --- The CLI ----------------------------------------------------------------

test("the night CLI checks contracted namespaces typed: the outcome says typed: checked", async () => {
  const ARCHIVE_KEY = "mongo/gogocash-production-2026-10-02T190000Z.archive.gz";
  const SNAPSHOT = "00000003-0000001B-1";
  const PG_URL = "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full";
  const cliDir = mkdtempSync(join(dir, "cli-"));
  // The real contracts and domains, as main and the bridge load them by default.
  const cli = await bridgeDb({
    contracts: [loadContract("siwenonces")],
    domains: parseDomains(JSON.parse(readFileSync(DOMAINS, "utf8"))),
  });
  try {
    const plan = planCanaries({
      night: "2026-10-02",
      database: DB,
      seed: seedOfHex("7e57".repeat(16))!,
      count: 1,
      manifest: { archiveKey: ARCHIVE_KEY, createdAtMs: Date.UTC(2026, 9, 2, 23, 0, 0) },
    });
    assert.equal(plan.canaries[0]!.mode, "withheld-insert");
    const canary = BSON.serialize(EJSON.deserialize({ ...plan.canaries[0]!.document }, { relaxed: false }));
    // Group 1 at or before T0 (the canary's insert withheld), group 2 after
    // it; both moved an hour or two into the past, as a real night finds them.
    await cli.apply(GROUP_TS, SIWE.map((raw) => [`${DB}.siwenonces`, raw] as const));
    await cli.apply({ t: T0.t + 10, i: 1 }, []);
    await cli.conn.query(
      "UPDATE sync.checkpoint_history SET committed_at = now() - (3 - seq) * interval '1 hour'",
    );
    const archiveBytes = archiveOf(
      [
        { db: DB, collection: "siwenonces", docs: SIWE },
        { db: DB, collection: "sync_canary", docs: [canary] },
      ],
      [entry(T0.t, T0.i, noopOp())],
    );
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const paths = {
      archive: join(cliDir, "archive.gz"),
      sha256: join(cliDir, "archive.sha256"),
      manifest: join(cliDir, "manifest.json"),
      signature: join(cliDir, "manifest.sig"),
      publicKey: join(cliDir, "canary.pub.pem"),
    };
    writeFileSync(paths.archive, archiveBytes);
    writeFileSync(paths.sha256, `${createHash("sha256").update(archiveBytes).digest("hex")}  archive.gz\n`);
    writeFileSync(paths.manifest, plan.manifestBytes!);
    writeFileSync(paths.signature, `${sign(null, plan.manifestBytes!, privateKey).toString("base64")}\n`);
    writeFileSync(paths.publicKey, publicKey.export({ type: "spki", format: "pem" }).toString());

    /** A session over the PGlite database; the snapshot import hides every group after group 1. */
    const connect = async (): Promise<PgConnection> => ({
      query<Row extends Record<string, unknown>>(text: string, params?: readonly SqlParam[]) {
        if (text === "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY") return cli.conn.query<Row>("BEGIN");
        if (text === `SET TRANSACTION SNAPSHOT '${SNAPSHOT}'`) {
          return cli.conn.query<Row>("DELETE FROM sync.checkpoint_history WHERE seq > 1");
        }
        return cli.conn.query<Row>(text, params);
      },
      end: async () => {},
    });
    const night = async (out: string) => {
      const lines: string[] = [];
      const code = await main(
        [
          "night",
          "--archive",
          paths.archive,
          "--archive-key",
          ARCHIVE_KEY,
          "--sha256-file",
          paths.sha256,
          "--manifest",
          paths.manifest,
          "--signature",
          paths.signature,
          "--out",
          out,
          "--provider",
          "local",
          "--snapshot",
          SNAPSHOT,
          "--database",
          DB,
        ],
        { COMPARE_PG_URL: PG_URL, COMPARE_CANARY_PUBLIC_KEY_FILE: paths.publicKey },
        { stdout: (line) => lines.push(line), stderr: (line) => lines.push(line) },
        { connect },
      );
      const text = lines.join("\n");
      assert.ok(!text.includes("SENTINEL"), "output echoed the connection string");
      assert.ok(!text.includes("MUTATED_VALUE"), "output echoed a value");
      return { code, text, outcome: JSON.parse(readFileSync(out, "utf8")) };
    };

    const counting = await night(join(cliDir, "counting.json"));
    assert.equal(counting.code, EXIT.COUNTING, counting.text);
    assert.equal(counting.outcome.report.typed, "checked");
    assert.deepEqual(
      counting.outcome.report.namespaces.map((n: { ns: string; model: string }) => [n.ns, n.model]),
      [
        [`${DB}.siwenonces`, "contract"],
        [`${DB}.sync_canary`, "raw-only"],
      ],
    );
    assert.equal(counting.outcome.verdict.found, 1);

    // One typed cell changed and nothing else: a FAIL the typed check alone finds.
    const siweTable = `"${resolveDomain(loadContract("siwenonces"), parseDomains(JSON.parse(readFileSync(DOMAINS, "utf8"))))}".siwenonces`;
    await cli.conn.query(`UPDATE ${siweTable} SET nonce = 'MUTATED_VALUE' WHERE id = $1`, [
      Buffer.from(oid(2)).toString("hex"),
    ]);
    const failed = await night(join(cliDir, "failed.json"));
    assert.equal(failed.code, EXIT.FAIL, failed.text);
    assert.deepEqual(failed.outcome.verdict.reasons, ["unplanned-diff"]);
    assert.equal(failed.outcome.report.typed, "checked");
    assert.equal(failed.outcome.report.raw_bytes_differ, 0);
    assert.ok(!readFileSync(join(cliDir, "failed.json"), "utf8").includes("MUTATED_VALUE"));
  } finally {
    await cli.conn.end();
  }
});
