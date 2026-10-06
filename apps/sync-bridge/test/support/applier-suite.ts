// The applier's behaviour, written once and run on two engines: PGlite in
// `npm test` (test/applier.test.ts) and a real postgres:18 in the pg tier
// (test/pg/applier.pg.test.ts). Each test gets its own database from
// `makeSql` and closes it.
//
// The contracted fixture is siwenonces, whose tables come from the D1
// emitter itself (emitContract with the domain resolveDomain picks), so the
// suite binds against exactly the DDL the draft ships. Every value here is
// synthetic.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { Binary, BSON, Double, ObjectId } from "mongodb";

import {
  modelFor,
  parseDispositionRegister,
  toPg,
  type FoldResult,
} from "../../../../packages/data-model/src/index.ts";
import { allTypesContract } from "../../../../packages/data-model/test/property/generators.ts";
import type { BridgeFoldResult, ImageRebuild } from "../../src/capture/fold.ts";
import type { OpCount } from "../../src/capture/grouper.ts";
import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { emitContract, validateContract } from "../../../../packages/db/src/index.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import {
  createApplier,
  HaltError,
  type Applier,
  type ApplierHooks,
  type ApplyGroup,
  type SourceImageReader,
} from "../../src/apply/applier.ts";
import { createBinder, type WriteScope } from "../../src/apply/bind.ts";
import {
  createTransformRegistry,
  type TransformRegistry,
} from "../../src/apply/transform-registry.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import {
  applySyncSchema,
  createCheckpointStore,
  tsToInt64,
} from "../../src/state/store.ts";

const ROOT = new URL("../../../../", import.meta.url);
const CONTRACTS = new URL("packages/db/contracts/code/", ROOT);

export const NS = "gogocash.siwenonces";
export const RAW_NS = "gogocash.no_contract_here";
export const EXCLUDED_NS = "gogocash.rate_limit_hits";

export const START: OplogTs = { t: 1_759_000_000, i: 1 };
export const T0: OplogTs = { t: 1_759_000_100, i: 1 };

export interface SqlHarness {
  readonly sql: SqlClient;
  close(): Promise<void>;
}
export type MakeSql = () => Promise<SqlHarness>;

// ------------------------------------------------------------------ fixtures

export const ct = (seconds: number, increment = 1): OplogTs => ({
  t: T0.t + seconds,
  i: increment,
});

export const bytes = (value: Uint8Array): Uint8Array => new Uint8Array(value);

export const keyOf = (idHex: string): Uint8Array =>
  bytes(BSON.serialize({ _id: new ObjectId(idHex) }));

/** A resume token: the change event's _id document, as raw bytes. */
export const tokenOf = (n: number): Uint8Array =>
  bytes(BSON.serialize({ _data: `82${n.toString(16).padStart(8, "0")}` }));

/** A siwenonces post-image in the emitted column order, so it needs no envelope. */
export function siweDoc(
  idHex: string,
  nonce: string,
  createdAtMs = 1_759_000_000_123,
): Uint8Array {
  return bytes(
    BSON.serialize({
      _id: new ObjectId(idHex),
      __v: 0,
      address: "0xsynthetic",
      createdAt: new Date(createdAtMs),
      nonce,
      updatedAt: new Date(createdAtMs + 1),
    }),
  );
}

/** Stored order differs from the column order: toPg keeps it in _extra_bson. */
export function misorderedDoc(idHex: string, nonce: string): Uint8Array {
  return bytes(
    BSON.serialize({ _id: new ObjectId(idHex), nonce, address: "0xsynthetic" }),
  );
}

export const upsertOf = (ns: string, idHex: string, doc: Uint8Array): FoldResult => ({
  kind: "upsert",
  ns,
  documentKey: keyOf(idHex),
  postImage: doc,
});

export const deleteOf = (ns: string, idHex: string): FoldResult => ({
  kind: "delete",
  ns,
  documentKey: keyOf(idHex),
});

export function groupOf(
  at: OplogTs,
  token: number,
  results: readonly BridgeFoldResult[],
  expanded: ApplyGroup["expanded"] = [],
  opCounts?: readonly OpCount[],
): ApplyGroup {
  return {
    maxClusterTime: at,
    resumeToken: tokenOf(token),
    results,
    expanded,
    ...(opCounts === undefined ? {} : { opCounts }),
  };
}

/** An image-missing result with its rebuild chain (absent when `rebuild` is undefined). */
export const missingOf = (
  ns: string,
  idHex: string,
  rebuild?: ImageRebuild | null,
): BridgeFoldResult => ({
  kind: "image-missing",
  ns,
  documentKey: keyOf(idHex),
  ...(rebuild === undefined ? {} : { rebuild }),
});

/**
 * A fake source for the applier's check of rebuilt images: the document the
 * source holds for (ns, documentKey) at one clusterTime, and every read made.
 */
function fakeSource(): {
  readonly reader: SourceImageReader;
  readonly reads: Array<{ ns: string; documentKey: Uint8Array; at: OplogTs }>;
  set(ns: string, idHex: string, at: OplogTs, doc: Uint8Array): void;
} {
  const docs = new Map<string, Uint8Array>();
  const reads: Array<{ ns: string; documentKey: Uint8Array; at: OplogTs }> = [];
  const keyFor = (ns: string, documentKey: Uint8Array, at: OplogTs) =>
    `${ns}|${Buffer.from(documentKey).toString("hex")}|${at.t}.${at.i}`;
  return {
    reads,
    set: (ns, idHex, at, doc) => {
      docs.set(keyFor(ns, keyOf(idHex), at), doc);
    },
    reader: {
      read: async (ns, documentKey, at) => {
        reads.push({ ns, documentKey: bytes(documentKey), at });
        return docs.get(keyFor(ns, documentKey, at)) ?? null;
      },
    },
  };
}

/** An updateDescription that sets `updated` and unsets `removed`, in the server's field order. */
export function deltaOf(updated: Array<[string, unknown]>, removed: string[] = []): Uint8Array {
  return bytes(
    BSON.serialize(
      new Map<string, unknown>([
        ["updatedFields", new Map(updated)],
        ["removedFields", removed],
        ["truncatedArrays", []],
        ["disambiguatedPaths", new Map()],
      ]),
    ),
  );
}

/** A synthetic one-row disposition register for siwenonces. */
export const registerOf = (decision: string, field: string) =>
  parseDispositionRegister({
    version: 1,
    register: "synthetic",
    rows: [
      {
        path: `siwenonces.${field}`,
        source: "code",
        dataClass: "synthetic",
        decision,
        status: "proposed",
      },
    ],
    sensitive: { patterns: [], exemptions: [] },
  });

const ID_A = "65a0000000000000000000a1";
const ID_B = "65a0000000000000000000b2";

// ---------------------------------------------------------- database set-up

/** Statements of a file whose statements end with `;` at the end of a line. */
export function statementsOf(text: string): string[] {
  return text
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .split(/;\s*$/m)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
}

function loadContract(name: string) {
  const checked = validateContract(
    JSON.parse(readFileSync(new URL(name, CONTRACTS), "utf8")),
  );
  assert.ok(checked.ok, `${name} must validate`);
  return checked.contract;
}

/**
 * The bridge state, the D1 money register (the generated draft) and the
 * siwenonces tables, then an initialised checkpoint.
 */
export async function prepareDatabase(sql: SqlClient): Promise<void> {
  await prepareContractTables(sql);
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
}

/**
 * The bridge state, the D1 money register and the siwenonces tables, without
 * a checkpoint: what the loader leaves for the bridge's own `init` (#3018 e2e,
 * #3020 soak).
 */
export async function prepareContractTables(sql: SqlClient): Promise<void> {
  await applySyncSchema(sql);
  const draft = readFileSync(new URL("packages/db/ddl/draft/sync.sql", ROOT), "utf8");
  for (const statement of statementsOf(draft)) await sql.query(statement);
  const contract = loadContract("siwenonces.json");
  const domains = parseDomains(
    JSON.parse(readFileSync(new URL("packages/db/ddl/domains.json", ROOT), "utf8")),
  );
  const schema = resolveDomain(contract, domains);
  await sql.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
  for (const statement of statementsOf(emitContract(contract, { schema }).sql)) {
    await sql.query(statement);
  }
}

/**
 * The registry over a two-contract directory: the real siwenonces contract
 * and an exclude-ephemeral rate_limit_hits (no code contract is excluded
 * today, so the suite makes one). The registry reads its contracts once, at
 * construction, so the directory is removed before this returns and nothing
 * is left behind, even by a SIGKILLed kill child.
 */
export function testRegistry(
  options: Parameters<typeof createTransformRegistry>[0] = {},
): TransformRegistry {
  const contractsDir = mkdtempSync(join(tmpdir(), "sync-bridge-contracts-"));
  try {
    const siwe = readFileSync(new URL("siwenonces.json", CONTRACTS), "utf8");
    writeFileSync(join(contractsDir, "siwenonces.json"), siwe);
    const excluded = JSON.parse(siwe);
    excluded.namespace.collection = "rate_limit_hits";
    excluded.collection_disposition = "exclude-ephemeral";
    writeFileSync(join(contractsDir, "rate_limit_hits.json"), JSON.stringify(excluded));
    return createTransformRegistry({ contractsDir, ...options });
  } finally {
    rmSync(contractsDir, { recursive: true, force: true });
  }
}

// ------------------------------------------------------------------ reading

export interface CheckpointRow {
  readonly state: string;
  readonly resume_token: Uint8Array | null;
  readonly last_seq: bigint | null;
}

export async function checkpointOf(sql: SqlQueryable): Promise<CheckpointRow> {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT state, resume_token, last_seq FROM sync.checkpoint WHERE id = 1",
  );
  const row = rows[0]!;
  return {
    state: row.state as string,
    resume_token: row.resume_token === null ? null : bytes(row.resume_token as Uint8Array),
    last_seq: row.last_seq as bigint | null,
  };
}

export async function historyOf(sql: SqlQueryable) {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT seq, group_max_cluster_time, resume_token, lsn_before::text AS lsn_before
     FROM sync.checkpoint_history ORDER BY seq`,
  );
  return rows.map((row) => ({
    seq: row.seq as bigint,
    ct: row.group_max_cluster_time as bigint,
    token: bytes(row.resume_token as Uint8Array),
    lsn: row.lsn_before as string,
  }));
}

export async function rawDocsOf(sql: SqlQueryable) {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT ns, id, doc, cluster_time, token, sha256 FROM raw.docs ORDER BY ns, id",
  );
  return rows.map((row) => ({
    ns: row.ns as string,
    id: bytes(row.id as Uint8Array),
    doc: bytes(row.doc as Uint8Array),
    ct: row.cluster_time as bigint,
    token: bytes(row.token as Uint8Array),
    sha256: bytes(row.sha256 as Uint8Array),
  }));
}

export async function siweRowsOf(sql: SqlQueryable) {
  const { rows } = await sql.query<Record<string, unknown>>(
    `SELECT id, nonce, address, "createdAt" = $1::timestamptz AS created_ok,
            _src_ts, _image_source, _ttl_expires_at IS NOT NULL AS has_ttl
     FROM identity.siwenonces ORDER BY id`,
    ["2025-09-27 19:06:40.123+00"],
  );
  return rows;
}

async function count(sql: SqlQueryable, table: string): Promise<number> {
  const { rows } = await sql.query<{ n: bigint }>(`SELECT count(*) AS n FROM ${table}`);
  return Number(rows[0]!.n);
}

const sha256 = (value: Uint8Array) => bytes(createHash("sha256").update(value).digest());

async function streamCountsOf(sql: SqlQueryable) {
  const { rows } = await sql.query<Record<string, unknown>>(
    "SELECT ns, op, events FROM sync.stream_counts ORDER BY ns, op",
  );
  return rows.map((row) => [row.ns as string, row.op as string, row.events as bigint] as const);
}

/** Everything a group writes, so a re-applied group can be shown to have written nothing. */
async function appliedStateOf(sql: SqlQueryable) {
  return {
    raw: await rawDocsOf(sql),
    rows: await siweRowsOf(sql),
    checkpoint: await checkpointOf(sql),
    history: await historyOf(sql),
    counts: await streamCountsOf(sql),
    unmapped: await count(sql, "sync.unmapped_events"),
    deletes: await count(sql, "sync.delete_log"),
  };
}

/**
 * A SqlClient whose next transaction commits and then fails as a dropped
 * connection does: the commit landed, the acknowledgement was lost.
 */
function ackLostOnce(inner: SqlClient): SqlClient {
  let armed = true;
  return {
    query: (text, params) => inner.query(text, params),
    async transaction(fn) {
      const result = await inner.transaction(fn);
      if (armed) {
        armed = false;
        throw new SqlError(null);
      }
      return result;
    },
  };
}

/** A SqlClient whose next transaction fails before COMMIT as a dropped connection does: nothing landed. */
function droppedBeforeCommitOnce(inner: SqlClient): SqlClient {
  let armed = true;
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction(async (tx) => {
        const result = await fn(tx);
        if (armed) {
          armed = false;
          throw new SqlError(null);
        }
        return result;
      }),
  };
}

/** One statement a recorded transaction ran, with the rows it returned. */
interface Recorded {
  readonly text: string;
  readonly rows: readonly Record<string, unknown>[];
}

/** A SqlClient whose transactions record every statement they run and its rows. */
function recording(inner: SqlClient, log: Recorded[]): SqlClient {
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          async query<Row extends Record<string, unknown>>(
            text: string,
            params?: Parameters<SqlQueryable["query"]>[1],
          ) {
            const result = await tx.query<Row>(text, params);
            log.push({ text, rows: result.rows });
            return result;
          },
        }),
      ),
  };
}

/**
 * Arms an applier's single-writer fence (#3020, #3012) at `token`, the
 * checkpoint its process resumed from (null before the first group), and
 * `epoch`, the writer epoch its lock claimed (0, a new checkpoint's, unless a
 * case claims one).
 */
function fenceAt(applier: Applier, token: Uint8Array | null, epoch = 0n): Applier {
  applier.resumeFrom(token, epoch);
  return applier;
}

/** writer_epoch + 1, as a writer-lock acquisition claims it on its session; the new epoch. */
async function claimEpoch(sql: SqlQueryable): Promise<bigint> {
  const { rows } = await sql.query<{ writer_epoch: bigint }>(
    "UPDATE sync.checkpoint SET writer_epoch = writer_epoch + 1 WHERE id = 1 RETURNING writer_epoch",
  );
  return rows[0]!.writer_epoch;
}

/**
 * A SqlClient whose next apply transaction claims a new writer epoch right
 * after the applier's place read, inside the same transaction: what a claim
 * that got past the row lock would leave for the checkpoint UPDATE.
 */
function epochClaimedAfterPlaceOnce(inner: SqlClient): SqlClient {
  let armed = true;
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          async query<Row extends Record<string, unknown>>(
            text: string,
            params?: Parameters<SqlQueryable["query"]>[1],
          ) {
            const result = await tx.query<Row>(text, params);
            if (armed && /FOR UPDATE OF c\s*$/.test(text)) {
              armed = false;
              await claimEpoch(tx);
            }
            return result;
          },
        }),
      ),
  };
}

/**
 * A SqlClient whose next apply transaction moves the checkpoint token right
 * after the applier's place read, inside the same transaction: what a second
 * writer that got past the row lock would leave for the checkpoint UPDATE.
 */
function tokenMovedAfterPlaceOnce(inner: SqlClient, moved: Uint8Array): SqlClient {
  let armed = true;
  return {
    query: (text, params) => inner.query(text, params),
    transaction: (fn) =>
      inner.transaction((tx) =>
        fn({
          async query<Row extends Record<string, unknown>>(
            text: string,
            params?: Parameters<SqlQueryable["query"]>[1],
          ) {
            const result = await tx.query<Row>(text, params);
            if (armed && /FOR UPDATE OF c\s*$/.test(text)) {
              armed = false;
              await tx.query("UPDATE sync.checkpoint SET resume_token = $1::bytea WHERE id = 1", [moved]);
            }
            return result;
          },
        }),
      ),
  };
}

function isHalt(code: string, ns?: string | null) {
  return (error: unknown) => {
    assert.ok(error instanceof HaltError, `expected a HaltError, got ${String(error)}`);
    assert.equal(error.name, "HaltError");
    assert.equal(error.code, code);
    if (ns !== undefined) assert.equal(error.ns, ns);
    return true;
  };
}

async function lsnLessOrEqual(sql: SqlQueryable, a: string, b: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(
    "SELECT $1::pg_lsn <= $2::pg_lsn AS ok",
    [a, b],
  );
  return rows[0]!.ok;
}

// -------------------------------------------------------------- kill scenario

export const KILL_GROUP_1 = groupOf(ct(10), 1, [
  upsertOf(NS, ID_A, siweDoc(ID_A, "nonce-a1")),
]);

export const KILL_GROUP_2 = groupOf(
  ct(20),
  2,
  [upsertOf(NS, ID_A, siweDoc(ID_A, "nonce-a2")), upsertOf(NS, ID_B, siweDoc(ID_B, "nonce-b1"))],
  [{ operationType: "create", ns: "gogocash.brand_new" }],
);

/** KILL_GROUP_2 with its stream counts: what a re-applied group must not add twice. */
const COUNTED_GROUP_2 = groupOf(
  ct(20),
  2,
  KILL_GROUP_2.results,
  KILL_GROUP_2.expanded,
  [
    { ns: NS, op: "insert", events: 1 },
    { ns: NS, op: "update", events: 2 },
  ],
);

/** Group 1's state only: none of group 2's rows, raw docs, token or history. */
export async function assertOnlyGroupOne(sql: SqlQueryable): Promise<void> {
  const rows = await siweRowsOf(sql);
  assert.deepEqual(
    rows.map((row) => [row.id, row.nonce]),
    [[ID_A, "nonce-a1"]],
  );
  const raw = await rawDocsOf(sql);
  assert.equal(raw.length, 1);
  assert.deepEqual(raw[0]!.doc, siweDoc(ID_A, "nonce-a1"));
  assert.equal(raw[0]!.ct, tsToInt64(ct(10)));
  const checkpoint = await checkpointOf(sql);
  assert.deepEqual(checkpoint.resume_token, tokenOf(1));
  const history = await historyOf(sql);
  assert.equal(history.length, 1);
  assert.equal(checkpoint.last_seq, history[0]!.seq);
  assert.equal(await count(sql, "sync.unmapped_events"), 0);
}

/** Group 2 applied exactly once on top of group 1. */
export async function assertGroupTwoOnce(sql: SqlQueryable): Promise<void> {
  const rows = await siweRowsOf(sql);
  assert.deepEqual(
    rows.map((row) => [row.id, row.nonce]),
    [
      [ID_A, "nonce-a2"],
      [ID_B, "nonce-b1"],
    ],
  );
  assert.deepEqual(
    (await rawDocsOf(sql)).map((row) => row.ct),
    [tsToInt64(ct(20)), tsToInt64(ct(20))],
  );
  const history = await historyOf(sql);
  assert.equal(history.length, 2);
  assert.deepEqual(history[1]!.token, tokenOf(2));
  const checkpoint = await checkpointOf(sql);
  assert.deepEqual(checkpoint.resume_token, tokenOf(2));
  assert.equal(checkpoint.last_seq, history[1]!.seq);
  assert.equal(await count(sql, "sync.unmapped_events"), 1);
}

// --------------------------------------------------------------------- suite

export function applierSuite(makeSql: MakeSql, label: string): void {
  const withDb = (name: string, body: (sql: SqlClient) => Promise<void>) =>
    test(`${label}: ${name}`, { timeout: 120_000 }, async () => {
      const harness = await makeSql();
      try {
        await prepareDatabase(harness.sql);
        await body(harness.sql);
      } finally {
        await harness.close();
      }
    });

  const applierFor = (
    sql: SqlClient,
    hooks?: ApplierHooks,
    registry: TransformRegistry = testRegistry(),
    images?: SourceImageReader,
  ) =>
    createApplier({
      sql,
      registry,
      ...(hooks === undefined ? {} : { hooks }),
      ...(images === undefined ? {} : { images }),
    });

  withDb("one transaction writes the typed row, raw.docs, the checkpoint and history", async (sql) => {
    const doc = siweDoc(ID_A, "nonce-a1");
    const outcome = await applierFor(sql).apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, doc)]));
    assert.deepEqual(
      { upserts: outcome.upserts, deletes: outcome.deletes, excluded: outcome.excluded },
      { upserts: 1, deletes: 0, excluded: 0 },
    );

    const rows = await siweRowsOf(sql);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.id, ID_A);
    assert.equal(rows[0]!.nonce, "nonce-a1");
    assert.equal(rows[0]!.created_ok, true);
    assert.equal(rows[0]!._src_ts, tsToInt64(ct(10)));
    assert.equal(rows[0]!._image_source, "post-image");
    assert.equal(rows[0]!.has_ttl, true);

    const raw = await rawDocsOf(sql);
    assert.equal(raw.length, 1);
    assert.equal(raw[0]!.ns, NS);
    assert.deepEqual(raw[0]!.id, keyOf(ID_A));
    assert.deepEqual(raw[0]!.doc, doc);
    assert.equal(raw[0]!.ct, tsToInt64(ct(10)));
    assert.deepEqual(raw[0]!.token, tokenOf(1));
    assert.deepEqual(raw[0]!.sha256, sha256(doc));

    const checkpoint = await checkpointOf(sql);
    assert.equal(checkpoint.state, "STREAMING");
    assert.deepEqual(checkpoint.resume_token, tokenOf(1));
    assert.equal(checkpoint.last_seq, outcome.seq);

    const history = await historyOf(sql);
    assert.equal(history.length, 1);
    assert.equal(history[0]!.seq, outcome.seq);
    assert.equal(history[0]!.ct, tsToInt64(ct(10)));
    assert.deepEqual(history[0]!.token, tokenOf(1));
    assert.match(history[0]!.lsn, /^[0-9A-F]+\/[0-9A-F]+$/);
  });

  withDb("lsn_before is the transaction's first statement and orders the groups", async (sql) => {
    const log: Recorded[] = [];
    const applier = applierFor(recording(sql, log));
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n1"))]));
    assert.match(log[0]!.text, /^SELECT pg_current_wal_insert_lsn\(\)::text\b/);
    // The stored lsn_before is exactly what that first statement returned,
    // not a position read later in the transaction.
    const [first] = await historyOf(sql);
    assert.equal(first!.lsn, Object.values(log[0]!.rows[0]!)[0]);

    const { rows } = await sql.query<{ lsn: string }>(
      "SELECT pg_current_wal_insert_lsn()::text AS lsn",
    );
    assert.ok(await lsnLessOrEqual(sql, first!.lsn, rows[0]!.lsn));

    log.length = 0;
    await applier.apply(groupOf(ct(11), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "n2"))]));
    assert.match(log[0]!.text, /^SELECT pg_current_wal_insert_lsn\(\)::text\b/);
    const [one, two] = await historyOf(sql);
    assert.equal(two!.lsn, Object.values(log[0]!.rows[0]!)[0]);
    assert.ok(await lsnLessOrEqual(sql, one!.lsn, two!.lsn));
    assert.notEqual(one!.lsn, two!.lsn);
  });

  withDb("a failing checkpoint_history insert rolls back the rows, raw.docs and the token", async (sql) => {
    // The history row is the §7.4 restore point, so it must commit with the
    // group or not at all. A trigger makes the server refuse the insert at
    // whatever point, and through whichever connection, the applier runs it.
    const applier = applierFor(sql);
    await applier.apply(KILL_GROUP_1);
    await sql.query(
      `CREATE FUNCTION sync.test_refuse_history() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'checkpoint_history refused by the test'; END $$`,
    );
    await sql.query(
      `CREATE TRIGGER test_refuse_history BEFORE INSERT ON sync.checkpoint_history
       FOR EACH ROW EXECUTE FUNCTION sync.test_refuse_history()`,
    );
    await assert.rejects(applier.apply(KILL_GROUP_2), (error: unknown) => {
      isHalt("sql-error", null)(error);
      assert.equal((error as HaltError).sqlState, "P0001");
      return true;
    });
    await assertOnlyGroupOne(sql);

    await sql.query("DROP TRIGGER test_refuse_history ON sync.checkpoint_history");
    await applier.apply(KILL_GROUP_2);
    await assertGroupTwoOnce(sql);
  });

  withDb("a clusterTime that regresses on a document halts and keeps the checkpoint", async (sql) => {
    // An older group halts on its place in the stream first (group-regressed),
    // so this guard is for a raw.docs row ahead of the stream, written
    // outside it: here the row is moved past the next group by hand.
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n10"))]));
    await sql.query("UPDATE raw.docs SET cluster_time = $1::bigint WHERE ns = $2::text AND id = $3::bytea", [
      tsToInt64(ct(30)),
      NS,
      keyOf(ID_A),
    ]);
    await assert.rejects(
      applier.apply(groupOf(ct(20), 2, [upsertOf(NS, ID_A, siweDoc(ID_A, "n20"))])),
      isHalt("src-ts-regressed", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await historyOf(sql)).length, 1);
    assert.equal((await siweRowsOf(sql))[0]!.nonce, "n10");
    // An equal clusterTime on the document is not a regression: another
    // group at that clusterTime applies.
    await applier.apply(groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "n30"))]));
    assert.equal((await siweRowsOf(sql))[0]!.nonce, "n30");
  });

  withDb("a TransformError rolls the whole group back", async (sql) => {
    const noId = bytes(BSON.serialize({ nonce: "no-id" }));
    await assert.rejects(
      applierFor(sql).apply(
        groupOf(ct(10), 1, [
          upsertOf(NS, ID_A, siweDoc(ID_A, "good")),
          upsertOf(NS, ID_B, noId),
        ]),
      ),
      isHalt("id-missing", NS),
    );
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.equal((await checkpointOf(sql)).resume_token, null);
    assert.equal((await historyOf(sql)).length, 0);
  });

  withDb("a misordered post-image keeps its key order in _extra_bson; a later in-order one clears it", async (sql) => {
    const applier = applierFor(sql);
    const misordered = misorderedDoc(ID_B, "b1");
    await applier.apply(
      groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "a1")), upsertOf(NS, ID_B, misordered)]),
    );
    const envelope = toPg(modelFor(loadContract("siwenonces.json")), misordered).parent.cells._extra_bson;
    assert.ok(envelope instanceof Uint8Array);
    const envelopes = async () =>
      (
        await sql.query<{ id: string; _extra_bson: Uint8Array | null }>(
          "SELECT id, _extra_bson FROM identity.siwenonces ORDER BY id",
        )
      ).rows.map((row) => [row.id, row._extra_bson === null ? null : bytes(row._extra_bson)]);
    assert.deepEqual(await envelopes(), [
      [ID_A, null],
      [ID_B, bytes(envelope)],
    ]);
    // The in-order image has no _extra_bson cell: the upsert writes NULL
    // there, or toMongo would read the old envelope's key order back.
    await applier.apply(groupOf(ct(11), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "b2"))]));
    assert.deepEqual(await envelopes(), [
      [ID_A, null],
      [ID_B, null],
    ]);
    assert.deepEqual(
      (await siweRowsOf(sql)).map((row) => [row.id, row.nonce]),
      [
        [ID_A, "a1"],
        [ID_B, "b2"],
      ],
    );
  });

  withDb("a parent upsert sets each codec column it has no cell for to NULL; a scoped one only those it owns", async (sql) => {
    // The all-types contract has every kind of codec column: _extra_bson,
    // f_money_neg_zero (a tagged money double) and f_bin__subtype (bytea).
    const schema = "codec_probe";
    const model = modelFor(allTypesContract());
    const target = { model, schema };
    await sql.query(`CREATE SCHEMA ${schema}`);
    for (const statement of statementsOf(emitContract(allTypesContract(), { schema }).sql)) {
      await sql.query(statement);
    }
    const id = new ObjectId(ID_A);
    // currency before f_bin is out of column order, so this one needs every codec cell.
    const flagged = bytes(
      BSON.serialize({
        _id: id,
        currency: "THB",
        f_bin: new Binary(Uint8Array.from([1, 2, 3]), 4),
        f_money: new Double(-0),
      }),
    );
    const plain = bytes(
      BSON.serialize({ _id: id, f_bin: new Binary(Uint8Array.from([1, 2, 3])), currency: "THB", f_money: new Double(1) }),
    );
    assert.deepEqual(
      ["_extra_bson", "f_money_neg_zero", "f_bin__subtype"].map((cell) => [
        cell in toPg(model, flagged).parent.cells,
        cell in toPg(model, plain).parent.cells,
      ]),
      [
        [true, false],
        [true, false],
        [true, false],
      ],
    );
    const binder = createBinder();
    const write = (doc: Uint8Array, srcTs: bigint, scope?: WriteScope) =>
      sql.transaction((tx) =>
        binder.writeRows(tx, "gogocash.d2_all_types", target, toPg(model, doc), srcTs, "post-image", scope),
      );
    const stored = async () =>
      (
        await sql.query(
          `SELECT f_money::text AS money, f_money_neg_zero AS neg_zero, f_bin__subtype AS subtype,
                  _extra_bson IS NOT NULL AS envelope
           FROM ${schema}.d2_all_types`,
        )
      ).rows;

    await write(flagged, 1n);
    assert.deepEqual(await stored(), [{ money: "0", neg_zero: true, subtype: 4, envelope: true }]);
    await write(plain, 2n);
    assert.deepEqual(await stored(), [{ money: "1", neg_zero: null, subtype: null, envelope: false }]);

    // With a scope, a codec column is the write's only when the scope's
    // columns list it. f_money's group is withheld, so its -0 flag stays with
    // its value; _extra_bson is in no group here (its cell would halt
    // ownership-column-unowned), so it stays too; f_bin__subtype is owned.
    await write(flagged, 3n);
    const { rows } = await sql.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'd2_all_types'",
      [schema],
    );
    const withheld = new Set(["f_money__t", "f_money", "f_money_neg_zero"]);
    const scope: WriteScope = {
      columns: new Set(
        rows.map((row) => row.column_name).filter((column) => !withheld.has(column) && column !== "_extra_bson"),
      ),
      withheld,
      keptPresence: ["f_money"],
      children: new Set(["d2_all_types__lines", "d2_all_types__vals"]),
      anomaly: () => true,
    };
    await write(plain, 4n, scope);
    assert.deepEqual(await stored(), [{ money: "0", neg_zero: true, subtype: null, envelope: true }]);
  });

  withDb("a delete removes the row and raw.docs and logs id and time only", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    const outcome = await applier.apply(groupOf(ct(11), 2, [deleteOf(NS, ID_A)]));
    assert.equal(outcome.deletes, 1);
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal((await rawDocsOf(sql)).length, 0);
    const { rows } = await sql.query<Record<string, unknown>>("SELECT * FROM sync.delete_log");
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]!).sort(), ["cluster_time", "id", "logged_at", "ns"]);
    assert.equal(rows[0]!.ns, NS);
    assert.deepEqual(bytes(rows[0]!.id as Uint8Array), keyOf(ID_A));
    assert.equal(rows[0]!.cluster_time, tsToInt64(ct(11)));
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(2));
  });

  withDb("a namespace with no contract writes raw.docs only", async (sql) => {
    const doc = bytes(BSON.serialize({ _id: new ObjectId(ID_A), anything: "goes" }));
    const outcome = await applierFor(sql).apply(
      groupOf(ct(10), 1, [upsertOf(RAW_NS, ID_A, doc)]),
    );
    assert.equal(outcome.upserts, 1);
    const raw = await rawDocsOf(sql);
    assert.deepEqual(
      raw.map((row) => [row.ns, row.doc]),
      [[RAW_NS, doc]],
    );
    const { rows } = await sql.query(
      "SELECT 1 FROM information_schema.tables WHERE table_name = 'no_contract_here'",
    );
    assert.equal(rows.length, 0);
    assert.equal((await siweRowsOf(sql)).length, 0);

    await applierFor(sql).apply(groupOf(ct(11), 2, [deleteOf(RAW_NS, ID_A)]));
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.equal(await count(sql, "sync.delete_log"), 1);
  });

  withDb("an excluded namespace writes nothing but still advances the token", async (sql) => {
    const doc = bytes(BSON.serialize({ _id: new ObjectId(ID_A), hits: 3 }));
    const outcome = await applierFor(sql).apply(
      groupOf(ct(10), 1, [upsertOf(EXCLUDED_NS, ID_A, doc), deleteOf(EXCLUDED_NS, ID_B)]),
    );
    assert.deepEqual(
      { upserts: outcome.upserts, deletes: outcome.deletes, excluded: outcome.excluded },
      { upserts: 0, deletes: 0, excluded: 2 },
    );
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.equal(await count(sql, "sync.delete_log"), 0);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  });

  withDb("an expanded create is recorded as metadata; a drop halts", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(
      groupOf(ct(10), 1, [], [{ operationType: "create", ns: "gogocash.brand_new" }]),
    );
    const { rows } = await sql.query<Record<string, unknown>>(
      "SELECT * FROM sync.unmapped_events",
    );
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]!).sort(), [
      "cluster_time",
      "ns",
      "operation_type",
      "recorded_at",
      "seq",
      "token",
    ]);
    assert.equal(rows[0]!.ns, "gogocash.brand_new");
    assert.equal(rows[0]!.operation_type, "create");
    assert.equal(rows[0]!.cluster_time, tsToInt64(ct(10)));
    assert.deepEqual(bytes(rows[0]!.token as Uint8Array), tokenOf(1));
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));

    for (const operationType of ["drop", "rename", "dropDatabase", "invalidate"]) {
      await assert.rejects(
        applier.apply(
          groupOf(ct(11), 2, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))], [
            { operationType, ns: NS },
          ]),
        ),
        isHalt("expanded-halt", NS),
      );
    }
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal(await count(sql, "sync.unmapped_events"), 1);
  });

  withDb("a missing post-image without a rebuild chain halts", async (sql) => {
    for (const rebuild of [undefined, null]) {
      await assert.rejects(
        applierFor(sql).apply(groupOf(ct(10), 1, [missingOf(NS, ID_A, rebuild)])),
        isHalt("image-missing", NS),
      );
    }
    assert.equal((await checkpointOf(sql)).resume_token, null);
  });

  withDb("a missing post-image is rebuilt from the raw.docs base: _image_source delta, one image_rebuilds row", async (sql) => {
    const source = fakeSource();
    source.set(NS, ID_A, ct(11), siweDoc(ID_A, "nonce-delta"));
    const applier = applierFor(sql, undefined, testRegistry(), source.reader);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "nonce-a1"))]));
    const outcome = await applier.apply(
      groupOf(ct(11), 2, [
        missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "nonce-delta"]])] }),
      ]),
    );
    assert.deepEqual(outcome.rebuilt, [NS]);
    assert.equal(outcome.upserts, 1);
    // The source was read once, for this document, at the group's clusterTime.
    assert.deepEqual(source.reads, [{ ns: NS, documentKey: keyOf(ID_A), at: ct(11) }]);

    // The nonce is replaced in place, so the image is siweDoc's with the new nonce.
    const expected = siweDoc(ID_A, "nonce-delta");
    const raw = await rawDocsOf(sql);
    assert.equal(raw.length, 1);
    assert.deepEqual(raw[0]!.doc, expected);
    assert.deepEqual(raw[0]!.sha256, sha256(expected));
    assert.equal(raw[0]!.ct, tsToInt64(ct(11)));

    const [row] = await siweRowsOf(sql);
    assert.equal(row!.nonce, "nonce-delta");
    assert.equal(row!._image_source, "delta");
    assert.equal(row!._src_ts, tsToInt64(ct(11)));

    const { rows } = await sql.query<Record<string, unknown>>("SELECT * FROM sync.image_rebuilds");
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]!).sort(), ["cluster_time", "id", "ns", "recorded_at"]);
    assert.equal(rows[0]!.ns, NS);
    assert.deepEqual(bytes(rows[0]!.id as Uint8Array), keyOf(ID_A));
    assert.equal(rows[0]!.cluster_time, tsToInt64(ct(11)));
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(2));

    // A later post-image marks the row post-image again.
    await applier.apply(groupOf(ct(12), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "nonce-a3"))]));
    assert.equal((await siweRowsOf(sql))[0]!._image_source, "post-image");
  });

  withDb("a base from the group itself needs no raw.docs row; rebuilt namespaces are sorted and distinct", async (sql) => {
    const rawDoc = bytes(BSON.serialize({ _id: new ObjectId(ID_B), n: 1 }));
    const source = fakeSource();
    source.set(NS, ID_A, ct(10), siweDoc(ID_A, "n2"));
    source.set(RAW_NS, ID_B, ct(10), bytes(BSON.serialize({ _id: new ObjectId(ID_B), n: 2 })));
    source.set(RAW_NS, ID_A, ct(10), bytes(BSON.serialize({ _id: new ObjectId(ID_B) })));
    const outcome = await applierFor(sql, undefined, testRegistry(), source.reader).apply(
      groupOf(ct(10), 1, [
        missingOf(NS, ID_A, {
          base: siweDoc(ID_A, "n0"),
          deltas: [deltaOf([["nonce", "n1"]]), deltaOf([["nonce", "n2"]])],
        }),
        missingOf(RAW_NS, ID_B, { base: rawDoc, deltas: [deltaOf([["n", 2]])] }),
        missingOf(RAW_NS, ID_A, { base: rawDoc, deltas: [deltaOf([], ["n"])] }),
      ]),
    );
    assert.deepEqual(outcome.rebuilt, [RAW_NS, NS]);
    assert.equal(outcome.upserts, 3);
    const raw = await rawDocsOf(sql);
    assert.deepEqual(
      raw.map((row) => [row.ns, row.doc]),
      [
        [RAW_NS, bytes(BSON.serialize({ _id: new ObjectId(ID_B) }))],
        [RAW_NS, bytes(BSON.serialize({ _id: new ObjectId(ID_B), n: 2 }))],
        [NS, siweDoc(ID_A, "n2")],
      ],
    );
    assert.equal((await siweRowsOf(sql))[0]!._image_source, "delta");
    assert.equal(await count(sql, "sync.image_rebuilds"), 3);
  });

  withDb("image-rebuild-base-missing: no raw.docs row, and checkpoint, history and raw.docs stay as they were", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_B, siweDoc(ID_B, "kept"))]));
    const rawBefore = await rawDocsOf(sql);
    await assert.rejects(
      applier.apply(
        groupOf(ct(11), 2, [
          upsertOf(NS, ID_B, siweDoc(ID_B, "rolled-back")),
          missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "x"]])] }),
        ]),
      ),
      isHalt("image-rebuild-base-missing", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await historyOf(sql)).length, 1);
    assert.deepEqual(await rawDocsOf(sql), rawBefore);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
  });

  withDb("image-rebuild-base-missing: a raw.docs row already at the group's clusterTime is not the image before the group", async (sql) => {
    // The same group applied again (plan §7.1: an equal clusterTime is a
    // re-apply): raw.docs already holds this group's own image, and applying
    // the deltas on top of it again would apply them twice.
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    const rawBefore = await rawDocsOf(sql);
    await assert.rejects(
      applier.apply(groupOf(ct(10), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([], ["nonce"])] })])),
      isHalt("image-rebuild-base-missing", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.deepEqual(await rawDocsOf(sql), rawBefore);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
  });

  withDb("image-rebuild-disposed: with a register, raw.docs holds the disposed image, never a rebuild base", async (sql) => {
    const registry = testRegistry({ register: registerOf("exclude-from-transform", "address") });
    const source = fakeSource();
    // The source image: the register runs on it after the check.
    source.set(NS, ID_A, ct(12), siweDoc(ID_A, "y"));
    const applier = applierFor(sql, undefined, registry, source.reader);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    await assert.rejects(
      applier.apply(
        groupOf(ct(11), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "x"]])] })]),
      ),
      isHalt("image-rebuild-disposed", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));

    // A source post-image earlier in the group is a base; the register runs on the rebuilt image.
    await applier.apply(
      groupOf(ct(12), 3, [
        missingOf(NS, ID_A, { base: siweDoc(ID_A, "n"), deltas: [deltaOf([["nonce", "y"]])] }),
      ]),
    );
    const [raw] = await rawDocsOf(sql);
    assert.equal(BSON.deserialize(raw!.doc).address, undefined);
    assert.equal(BSON.deserialize(raw!.doc).nonce, "y");
  });

  withDb("a description the rebuild cannot apply halts with the rebuild's code and rolls back", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    await assert.rejects(
      applier.apply(
        groupOf(ct(11), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([], ["not_there"])] })]),
      ),
      (error: unknown) => {
        isHalt("image-rebuild-path-missing", NS)(error);
        assert.equal((error as HaltError).message, `image-rebuild-path-missing ${NS}`);
        return true;
      },
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
  });

  withDb("image-rebuild-disposed: a registry without disposes() is treated as disposing", async (sql) => {
    // The interface's default: no disposes() means raw.docs may hold a
    // disposed image, so it is never a rebuild base.
    const full = testRegistry();
    const registry: TransformRegistry = {
      resolve: (ns) => full.resolve(ns),
      dispose: (ns, doc) => full.dispose(ns, doc),
    };
    const source = fakeSource();
    source.set(NS, ID_A, ct(11), siweDoc(ID_A, "x"));
    const applier = applierFor(sql, undefined, registry, source.reader);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    const rawBefore = await rawDocsOf(sql);
    await assert.rejects(
      applier.apply(groupOf(ct(11), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "x"]])] })])),
      isHalt("image-rebuild-disposed", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await historyOf(sql)).length, 1);
    assert.deepEqual(await rawDocsOf(sql), rawBefore);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
    assert.equal(source.reads.length, 0);
  });

  withDb("image-rebuild-mismatch: a rebuild that differs from the source at the group's clusterTime halts and rolls back", async (sql) => {
    // A pipeline that moves a field reads as an in-place set, so the rebuild
    // keeps the old order; the source holds the field at the end.
    const source = fakeSource();
    source.set(
      NS,
      ID_A,
      ct(11),
      bytes(
        BSON.serialize({
          _id: new ObjectId(ID_A),
          __v: 0,
          address: "0xsynthetic",
          createdAt: new Date(1_759_000_000_123),
          updatedAt: new Date(1_759_000_000_124),
          nonce: "moved",
        }),
      ),
    );
    const applier = applierFor(sql, undefined, testRegistry(), source.reader);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    const rawBefore = await rawDocsOf(sql);
    const rowsBefore = await siweRowsOf(sql);
    await assert.rejects(
      applier.apply(groupOf(ct(11), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "moved"]])] })])),
      (error: unknown) => {
        isHalt("image-rebuild-mismatch", NS)(error);
        assert.equal((error as HaltError).message, `image-rebuild-mismatch ${NS}`);
        return true;
      },
    );
    assert.equal(source.reads.length, 1);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await historyOf(sql)).length, 1);
    assert.deepEqual(await rawDocsOf(sql), rawBefore);
    assert.deepEqual(await siweRowsOf(sql), rowsBefore);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
  });

  withDb("image-rebuild-unverified: no source check, a failed read or no document at that time halts and rolls back", async (sql) => {
    const failing: SourceImageReader = {
      read: async () => {
        throw new Error("sentinel-read-detail 0xsynthetic");
      },
    };
    const empty = fakeSource();
    const seed = applierFor(sql);
    await seed.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]));
    const rawBefore = await rawDocsOf(sql);
    for (const images of [undefined, failing, empty.reader]) {
      await assert.rejects(
        applierFor(sql, undefined, testRegistry(), images).apply(
          groupOf(ct(11), 2, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "x"]])] })]),
        ),
        (error: unknown) => {
          isHalt("image-rebuild-unverified", NS)(error);
          // The read's message never reaches the halt.
          assert.equal((error as HaltError).message, `image-rebuild-unverified ${NS}`);
          assert.doesNotMatch(String((error as Error).stack), /sentinel-read-detail|0xsynthetic/);
          return true;
        },
      );
    }
    assert.equal(empty.reads.length, 1);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.deepEqual(await rawDocsOf(sql), rawBefore);
    assert.equal(await count(sql, "sync.image_rebuilds"), 0);
  });

  withDb("stream_counts add up across groups in each group's transaction; a halted group adds nothing", async (sql) => {
    const log: Recorded[] = [];
    const applier = applierFor(recording(sql, log));
    await applier.apply(
      groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n1"))], [], [
        { ns: NS, op: "insert", events: 2 },
        { ns: NS, op: "update", events: 1 },
      ]),
    );
    // The counts are written before the checkpoint moves, in the same transaction.
    const countsAt = log.findIndex((entry) => /\bsync\.stream_counts\b/.test(entry.text));
    const checkpointAt = log.findIndex((entry) => /^UPDATE sync\.checkpoint\b/.test(entry.text));
    assert.ok(countsAt > 0 && countsAt < checkpointAt, "stream_counts is written before the checkpoint UPDATE");

    await applier.apply(
      groupOf(ct(11), 2, [deleteOf(RAW_NS, ID_B)], [], [
        { ns: NS, op: "update", events: 3 },
        { ns: RAW_NS, op: "delete", events: 1 },
      ]),
    );
    const noId = bytes(BSON.serialize({ nonce: "no-id" }));
    await assert.rejects(
      applier.apply(
        groupOf(ct(12), 3, [upsertOf(NS, ID_B, noId)], [], [{ ns: NS, op: "insert", events: 100 }]),
      ),
      isHalt("id-missing", NS),
    );
    // A group without opCounts counts nothing.
    await applier.apply(groupOf(ct(13), 4, [upsertOf(NS, ID_B, siweDoc(ID_B, "n"))]));

    const { rows } = await sql.query<Record<string, unknown>>(
      "SELECT ns, op, events FROM sync.stream_counts ORDER BY ns, op",
    );
    assert.deepEqual(
      rows.map((row) => [row.ns, row.op, row.events]),
      [
        [RAW_NS, "delete", 1n],
        [NS, "insert", 2n],
        [NS, "update", 4n],
      ],
    );
  });

  withDb("the register runs before raw.docs and toPg; an hmac row without a key halts", async (sql) => {
    const excluding = testRegistry({ register: registerOf("exclude-from-transform", "address") });
    await applierFor(sql, undefined, excluding).apply(
      groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n"))]),
    );
    const [raw] = await rawDocsOf(sql);
    assert.equal(BSON.deserialize(raw!.doc).address, undefined);
    assert.deepEqual(raw!.sha256, sha256(raw!.doc));
    assert.equal((await siweRowsOf(sql))[0]!.address, null);

    const hmac = testRegistry({ register: registerOf("hmac", "nonce") });
    await assert.rejects(
      applierFor(sql, undefined, hmac).apply(
        groupOf(ct(11), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "n"))]),
      ),
      isHalt("hmac-key-missing", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  });

  withDb("a far-future date is exact (no float rounding on the way in)", async (sql) => {
    // 9999-12-31T23:59:59.999Z: `bigint * interval` goes through float8 and
    // lands on .999008 here; the binder must not.
    const far = 253_402_300_799_999;
    await applierFor(sql).apply(
      groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n", far))]),
    );
    const { rows } = await sql.query<{ ok: boolean }>(
      `SELECT "createdAt" = '9999-12-31 23:59:59.999+00'::timestamptz AS ok FROM identity.siwenonces`,
    );
    assert.equal(rows[0]!.ok, true);
  });

  withDb("the same group applied twice is a no-op: stream_counts, unmapped_events and history stay exactly-once", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(KILL_GROUP_1);
    const first = await applier.apply(COUNTED_GROUP_2);
    const once = await appliedStateOf(sql);
    assert.deepEqual(once.counts, [
      [NS, "insert", 1n],
      [NS, "update", 2n],
    ]);
    assert.equal(once.unmapped, 1);
    assert.equal(once.history.length, 2);
    assert.deepEqual(first.ddl, [{ operationType: "create", ns: "gogocash.brand_new" }]);

    // Delivered again (a retry after an unknown commit outcome, or a stream
    // that re-delivers the last group): its token is the committed one.
    const again = await applier.apply(COUNTED_GROUP_2);
    assert.deepEqual(again.ddl, []);
    assert.deepEqual(
      { seq: again.seq, upserts: again.upserts, deletes: again.deletes, excluded: again.excluded, rebuilt: again.rebuilt },
      { seq: first.seq, upserts: 0, deletes: 0, excluded: 0, rebuilt: [] },
    );
    assert.deepEqual(await appliedStateOf(sql), once);
  });

  withDb("a group older than the last committed one halts group-regressed and writes nothing", async (sql) => {
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(20), 2, [upsertOf(NS, ID_A, siweDoc(ID_A, "newer"))], [], [{ ns: NS, op: "insert", events: 1 }]));
    const before = await appliedStateOf(sql);
    // It touches a document the newer group did not, so no per-document
    // guard can catch it: only the group's place in the stream can.
    await assert.rejects(
      applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_B, siweDoc(ID_B, "older"))], [], [{ ns: NS, op: "insert", events: 1 }])),
      (error: unknown) => {
        isHalt("group-regressed", null)(error);
        assert.equal((error as HaltError).message, "group-regressed");
        return true;
      },
    );
    assert.deepEqual(await appliedStateOf(sql), before);
  });

  withDb("a rewound checkpoint: the older groups re-delivered after it halt, the last group is a no-op", async (sql) => {
    const applier = applierFor(sql);
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const g2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const g3 = groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))], [], [{ ns: NS, op: "update", events: 1 }]);
    for (const group of [g1, g2, g3]) await applier.apply(group);
    // The stored token moved back to g1's history row; a stream resumed from
    // it delivers g2 and g3 again.
    await sql.query("UPDATE sync.checkpoint SET resume_token = $1::bytea WHERE id = 1", [tokenOf(1)]);
    const before = await appliedStateOf(sql);
    await assert.rejects(applier.apply(g2), isHalt("group-regressed", null));
    assert.deepEqual(await appliedStateOf(sql), before);
    // g3 is the last committed group (its token is history's last), so it is
    // the same group again, not a new one at an equal clusterTime.
    await applier.apply(g3);
    assert.deepEqual(await appliedStateOf(sql), before);
  });

  withDb("distinct groups that share a clusterTime both apply", async (sql) => {
    // The grouper lets two groups close at one clusterTime (an expanded event
    // is a group of its own), so an equal clusterTime with another token is
    // a new group, never a duplicate.
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "a"))], [], [{ ns: NS, op: "insert", events: 1 }]));
    await applier.apply(groupOf(ct(10), 2, [], [{ operationType: "createIndexes", ns: NS }]));
    await applier.apply(groupOf(ct(10), 3, [upsertOf(NS, ID_B, siweDoc(ID_B, "b"))], [], [{ ns: NS, op: "insert", events: 1 }]));
    assert.deepEqual(
      (await historyOf(sql)).map((row) => [row.ct, row.token]),
      [1, 2, 3].map((n) => [tsToInt64(ct(10)), tokenOf(n)]),
    );
    assert.deepEqual(await streamCountsOf(sql), [[NS, "insert", 2n]]);
    assert.equal(await count(sql, "sync.unmapped_events"), 1);
    assert.equal((await rawDocsOf(sql)).length, 2);
  });

  withDb("an ambiguous COMMIT that landed: the retry of the same group is a no-op, so it counts exactly once", async (sql) => {
    await applierFor(sql).apply(KILL_GROUP_1);
    await assert.rejects(applierFor(ackLostOnce(sql)).apply(COUNTED_GROUP_2), (error: unknown) => {
      isHalt("sql-error", null)(error);
      assert.equal((error as HaltError).sqlState, null);
      return true;
    });
    // The commit landed even though the applier reported a failure.
    await assertGroupTwoOnce(sql);
    const landed = await appliedStateOf(sql);
    await applierFor(sql).apply(COUNTED_GROUP_2);
    assert.deepEqual(await appliedStateOf(sql), landed);
    assert.deepEqual(landed.counts, [
      [NS, "insert", 1n],
      [NS, "update", 2n],
    ]);
  });

  withDb("an ambiguous COMMIT that never landed: the retry applies the group exactly once", async (sql) => {
    await applierFor(sql).apply(KILL_GROUP_1);
    await assert.rejects(applierFor(droppedBeforeCommitOnce(sql)).apply(COUNTED_GROUP_2), isHalt("sql-error", null));
    await assertOnlyGroupOne(sql);
    await applierFor(sql).apply(COUNTED_GROUP_2);
    await assertGroupTwoOnce(sql);
    assert.deepEqual(await streamCountsOf(sql), [
      [NS, "insert", 1n],
      [NS, "update", 2n],
    ]);
  });

  withDb("errors carry no value: message, stack and sqlState stay clean", async (sql) => {
    const SENTINEL = "SENTINEL-7f3a-value-do-not-print";
    const ID_S = "5e5e5e5e5e5e5e5e5e5e5e5e";
    const ID_T = "5e5e5e5e5e5e5e5e5e5e5e5f";
    const failures: HaltError[] = [];
    const capture = async (promise: Promise<unknown>) => {
      try {
        await promise;
        assert.fail("expected a halt");
      } catch (error) {
        assert.ok(error instanceof HaltError);
        failures.push(error);
      }
    };
    const applier = applierFor(sql);
    await sql.query(`CREATE UNIQUE INDEX siwe_nonce_unique ON identity.siwenonces (nonce)`);
    // As on a database built before #3026: a cell with no column halts.
    await sql.query("ALTER TABLE identity.siwenonces DROP COLUMN _extra_bson");
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_S, siweDoc(ID_S, SENTINEL))]));

    // A unique violation: the server's DETAIL quotes the value.
    await capture(
      applier.apply(groupOf(ct(11), 2, [upsertOf(NS, ID_T, siweDoc(ID_T, SENTINEL))])),
    );
    assert.equal(failures[0]!.code, "sql-error");
    assert.equal(failures[0]!.sqlState, "23505");
    // A cell with no column, a regressed group and a TransformError.
    await capture(
      applier.apply(groupOf(ct(12), 3, [upsertOf(NS, ID_T, misorderedDoc(ID_T, SENTINEL))])),
    );
    await capture(
      applier.apply(groupOf(ct(9), 4, [upsertOf(NS, ID_S, siweDoc(ID_S, SENTINEL))])),
    );
    await capture(
      applier.apply(
        groupOf(ct(13), 5, [
          upsertOf(NS, ID_T, bytes(BSON.serialize({ nonce: SENTINEL, x: ID_T }))),
        ]),
      ),
    );
    assert.deepEqual(
      failures.map((error) => error.code),
      ["sql-error", "column-not-in-ddl", "group-regressed", "id-missing"],
    );
    for (const error of failures) {
      for (const text of [
        error.message,
        String(error.stack),
        String(error.sqlState),
        JSON.stringify(error),
        String(error),
      ]) {
        assert.ok(!text.includes(SENTINEL), `${error.code} leaks the value`);
        assert.ok(!text.includes(ID_S) && !text.includes(ID_T), `${error.code} leaks the id`);
      }
      assert.equal(error.cause, undefined);
      // group-regressed names no namespace: the group's place failed, not a document.
      assert.equal(error.message, error.ns === null ? error.code : `${error.code} ${NS}`);
      assert.equal(error.ns, error.code === "group-regressed" ? null : NS);
    }
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  });
  // ------------------------------------------------------------ single writer
  // #3020, #3012: numReplicas 1 does not stop two bridges overlapping during a
  // deploy. Each process arms its applier at the checkpoint it resumed from;
  // a group commits only on top of the checkpoint its own process last saw.

  withDb("two appliers resumed from the same checkpoint cannot both commit: the second is fenced and writes nothing", async (sql) => {
    const first = fenceAt(applierFor(sql), null);
    const second = fenceAt(applierFor(sql), null);
    await first.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "first"))], [], [{ ns: NS, op: "insert", events: 1 }]));
    const before = await appliedStateOf(sql);
    await assert.rejects(
      second.apply(groupOf(ct(11), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "second"))], [], [{ ns: NS, op: "insert", events: 1 }])),
      isHalt("checkpoint-fenced", null),
    );
    assert.deepEqual(await appliedStateOf(sql), before);
  });

  withDb("a lagging writer cannot re-apply a group the other committed at the same clusterTime", async (sql) => {
    // Distinct groups at one clusterTime (an expanded event closes its own
    // group): the lagging writer's copy of g1 is neither the stored token nor
    // older than the last group, so only the fence stops it counting twice
    // and moving the checkpoint back.
    const ahead = fenceAt(applierFor(sql), null);
    const behind = fenceAt(applierFor(sql), null);
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "a"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const g2 = groupOf(ct(10), 2, [], [{ operationType: "createIndexes", ns: NS }]);
    await ahead.apply(g1);
    await ahead.apply(g2);
    const before = await appliedStateOf(sql);
    await assert.rejects(behind.apply(g1), isHalt("checkpoint-fenced", null));
    assert.deepEqual(await appliedStateOf(sql), before);
    assert.deepEqual(before.counts, [[NS, "insert", 1n]]);
  });

  withDb("two appliers racing on one checkpoint: exactly one commits, the other is fenced", async (sql) => {
    const a = fenceAt(applierFor(sql), null);
    const b = fenceAt(applierFor(sql), null);
    const ga = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "a"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const gb = groupOf(ct(11), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "b"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const settled = await Promise.allSettled([a.apply(ga), b.apply(gb)]);
    const won = settled.flatMap((result, k) => (result.status === "fulfilled" ? [k] : []));
    const lost = settled.flatMap((result) => (result.status === "rejected" ? [result.reason as unknown] : []));
    assert.equal(won.length, 1, "exactly one writer commits");
    assert.equal(lost.length, 1);
    isHalt("checkpoint-fenced", null)(lost[0]);
    const history = await historyOf(sql);
    assert.equal(history.length, 1);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(won[0] === 0 ? 1 : 2));
    assert.deepEqual(await streamCountsOf(sql), [[NS, "insert", 1n]]);
  });

  withDb("the checkpoint UPDATE is a compare-and-set: a token moved after the place check refuses the group", async (sql) => {
    const applier = fenceAt(applierFor(tokenMovedAfterPlaceOnce(sql, tokenOf(99))), null);
    await assert.rejects(
      applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "x"))], [], [{ ns: NS, op: "insert", events: 1 }])),
      isHalt("checkpoint-fenced", null),
    );
    // The whole transaction rolled back, the moved token with it.
    assert.equal((await checkpointOf(sql)).resume_token, null);
    assert.equal((await historyOf(sql)).length, 0);
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.deepEqual(await streamCountsOf(sql), []);
  });
  withDb("an armed applier goes on across its own commits and a re-delivered group", async (sql) => {
    const applier = fenceAt(applierFor(sql), null);
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))]);
    const g2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))]);
    const g3 = groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))]);
    await applier.apply(g1);
    await applier.apply(g2);
    const again = await applier.apply(g2);
    assert.equal(again.upserts, 0, "the same group again is a no-op, not a fence");
    await applier.apply(g3);
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1), tokenOf(2), tokenOf(3)]);
  });

  withDb("a writer armed before another's commit takes that commit as the group it already has, then goes on after it", async (sql) => {
    // The lock moved while a process committed: the new holder read the
    // checkpoint first. Its stream from there delivers the same group, which
    // is now the committed one, so the two never write over each other.
    const old = fenceAt(applierFor(sql), null);
    const holder = fenceAt(applierFor(sql), null);
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const g2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    await old.apply(g1);
    assert.equal((await holder.apply(g1)).upserts, 0);
    await holder.apply(g2);
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1), tokenOf(2)]);
    assert.deepEqual(await streamCountsOf(sql), [[NS, "insert", 2n]]);
    // The old process is now behind the holder.
    await assert.rejects(
      old.apply(groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))])),
      isHalt("checkpoint-fenced", null),
    );
  });

  withDb("the fence is checked before the regression: a writer that lost the race reports checkpoint-fenced, never group-regressed", async (sql) => {
    // main() marks the store HALTED for group-regressed; a process that is
    // not the writer must never do that to the holder's store.
    const holder = fenceAt(applierFor(sql), null);
    await holder.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))]));
    const behind = fenceAt(applierFor(sql), tokenOf(1));
    await holder.apply(groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))]));
    await holder.apply(groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))]));
    const before = await appliedStateOf(sql);
    // Older than the last group and from a stale checkpoint: both rules apply.
    await assert.rejects(behind.apply(groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))])), isHalt("checkpoint-fenced", null));
    assert.deepEqual(await appliedStateOf(sql), before);
    // An unarmed applier (the clear-halt probe, rolled back anyway) still
    // reports the regression.
    await assert.rejects(applierFor(sql).apply(groupOf(ct(20), 4, [])), isHalt("group-regressed", null));
  });

  withDb("an ambiguous COMMIT that landed is no fence: the retry and a restarted process both take it as already applied", async (sql) => {
    const applier = fenceAt(applierFor(ackLostOnce(sql)), null);
    await applier.apply(KILL_GROUP_1).catch(() => undefined);
    await assertOnlyGroupOne(sql);
    // The same process retries: the landed group is the stored token.
    assert.equal((await applier.apply(KILL_GROUP_1)).upserts, 0);
    await applier.apply(KILL_GROUP_2);
    await assertGroupTwoOnce(sql);

    // A restart reads the stored token under the lock and arms there.
    const restarted = fenceAt(applierFor(sql), tokenOf(2));
    assert.equal((await restarted.apply(KILL_GROUP_2)).upserts, 0);
    await restarted.apply(groupOf(ct(30), 3, [deleteOf(NS, ID_B)]));
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(3));
  });
  withDb("an armed applier after a checkpoint rewound by one row: the re-delivered last group is a no-op and the next group applies", async (sql) => {
    // The #3018 rewind with the fence armed, as run arms it: at the rewound
    // token it read. The last group is a duplicate through the history row,
    // so this process has now seen the stored (rewound) token, not the
    // group's, and the next group commits on top of it.
    const first = applierFor(sql);
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const g2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    await first.apply(g1);
    await first.apply(g2);
    await sql.query("UPDATE sync.checkpoint SET resume_token = $1::bytea WHERE id = 1", [tokenOf(1)]);

    const restarted = fenceAt(applierFor(sql), tokenOf(1));
    assert.equal((await restarted.apply(g2)).upserts, 0);
    await restarted.apply(groupOf(ct(30), 3, [upsertOf(NS, ID_A, siweDoc(ID_A, "g3"))], [], [{ ns: NS, op: "update", events: 1 }]));
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1), tokenOf(2), tokenOf(3)]);
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(3));
    assert.deepEqual(await streamCountsOf(sql), [
      [NS, "insert", 2n],
      [NS, "update", 1n],
    ]);
  });

  // ------------------------------------------------------------ writer epoch
  // #3020, #3012: every writer-lock acquisition claims writer_epoch + 1, and a
  // group commits only while the epoch is still the one its process claimed.

  withDb("a writer whose epoch was claimed over cannot commit, even while the new holder is idle and the token is unchanged", async (sql) => {
    // The token fence alone passes here: the holder has committed nothing.
    const stale = fenceAt(applierFor(sql), null, await claimEpoch(sql));
    const holder = fenceAt(applierFor(sql), null, await claimEpoch(sql));
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const before = await appliedStateOf(sql);
    await assert.rejects(stale.apply(g1), isHalt("writer-epoch-fenced", null));
    assert.deepEqual(await appliedStateOf(sql), before, "nothing written");
    // The holder applies the same group once.
    assert.equal((await holder.apply(g1)).upserts, 1);
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1)]);
    assert.deepEqual(await streamCountsOf(sql), [[NS, "insert", 1n]]);
  });

  withDb("the checkpoint UPDATE also compares the writer epoch: a claim that lands after the place check refuses the group and rolls it back", async (sql) => {
    const applier = fenceAt(applierFor(epochClaimedAfterPlaceOnce(sql)), null, 0n);
    await assert.rejects(
      applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "x"))], [], [{ ns: NS, op: "insert", events: 1 }])),
      isHalt("writer-epoch-fenced", null),
    );
    assert.equal((await checkpointOf(sql)).resume_token, null);
    assert.equal((await historyOf(sql)).length, 0);
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.deepEqual(await streamCountsOf(sql), []);
    const { rows } = await sql.query<{ writer_epoch: bigint }>("SELECT writer_epoch FROM sync.checkpoint WHERE id = 1");
    assert.equal(rows[0]!.writer_epoch, 0n, "the in-transaction claim rolled back with the group");
  });

  withDb("a superseded epoch is reported first: before a re-delivered group, a store that is not STREAMING, a moved token or a regression", async (sql) => {
    const stale = fenceAt(applierFor(sql), null, await claimEpoch(sql));
    const holder = fenceAt(applierFor(sql), null, await claimEpoch(sql));
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))]);
    const g2 = groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))]);
    await holder.apply(g1);
    await holder.apply(g2);
    // The holder's last group again: a duplicate, but not this writer's to skip.
    await assert.rejects(stale.apply(g2), isHalt("writer-epoch-fenced", null));
    // Older than the last group, from a stale token.
    await assert.rejects(stale.apply(g1), isHalt("writer-epoch-fenced", null));
    // A store the holder marked HALTED: never checkpoint-not-streaming, which main() would mark again.
    await createCheckpointStore(sql).markHalted("image-missing", "apply");
    await assert.rejects(stale.apply(groupOf(ct(30), 3, [])), isHalt("writer-epoch-fenced", null));
    assert.equal((await checkpointOf(sql)).state, "HALTED");
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1), tokenOf(2)]);
  });

  withDb("a claim waits for an apply transaction of the old epoch in flight: that group commits first, and the new holder resumes on top of it", async (sql) => {
    // The old writer locked the checkpoint row (its place read) before the
    // claim. The claim cannot pass the row lock, so the old group commits
    // under its epoch, then the epoch moves, then the new holder reads the
    // checkpoint: the two writers' commits never interleave.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached: () => void = () => undefined;
    const atCommit = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const old = fenceAt(
      applierFor(sql, {
        beforeCommit: async () => {
          reached();
          await gate;
        },
      }),
      null,
      0n,
    );
    const g1 = groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))], [], [{ ns: NS, op: "insert", events: 1 }]);
    const applying = old.apply(g1);
    await atCommit;
    let claimed: bigint | null = null;
    const claiming = claimEpoch(sql).then((epoch) => {
      claimed = epoch;
      return epoch;
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(claimed, null, "the claim waits for the row lock");
    release();
    await applying;
    const epoch = await claiming;
    assert.equal(epoch, 1n);
    // The new holder reads the checkpoint after its claim: the old group is in it.
    const stored = (await checkpointOf(sql)).resume_token;
    assert.deepEqual(stored, tokenOf(1));
    const holder = fenceAt(applierFor(sql), stored, epoch);
    assert.equal((await holder.apply(g1)).upserts, 0, "the re-delivered group is the committed one");
    await holder.apply(groupOf(ct(20), 2, [upsertOf(NS, ID_B, siweDoc(ID_B, "g2"))]));
    // The old writer is fenced from here on.
    await assert.rejects(old.apply(groupOf(ct(30), 3, [])), isHalt("writer-epoch-fenced", null));
    assert.deepEqual((await historyOf(sql)).map((row) => row.token), [tokenOf(1), tokenOf(2)]);
  });
}
