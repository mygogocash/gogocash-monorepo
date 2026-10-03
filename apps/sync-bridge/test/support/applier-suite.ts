// The applier's behaviour, written once and run on two engines: PGlite in
// `npm test` (test/applier.test.ts) and a real postgres:17 in the pg tier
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

import { BSON, ObjectId } from "mongodb";

import {
  parseDispositionRegister,
  type FoldResult,
} from "../../../../packages/data-model/src/index.ts";
import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { emitContract, validateContract } from "../../../../packages/db/src/index.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import {
  createApplier,
  HaltError,
  type ApplierHooks,
  type ApplyGroup,
} from "../../src/apply/applier.ts";
import {
  createTransformRegistry,
  type TransformRegistry,
} from "../../src/apply/transform-registry.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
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
  results: readonly FoldResult[],
  expanded: ApplyGroup["expanded"] = [],
): ApplyGroup {
  return { maxClusterTime: at, resumeToken: tokenOf(token), results, expanded };
}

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
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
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

  const applierFor = (sql: SqlClient, hooks?: ApplierHooks, registry = testRegistry()) =>
    createApplier({ sql, registry, ...(hooks === undefined ? {} : { hooks }) });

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
    const applier = applierFor(sql);
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n10"))]));
    await assert.rejects(
      applier.apply(groupOf(ct(9), 2, [upsertOf(NS, ID_A, siweDoc(ID_A, "n9"))])),
      isHalt("src-ts-regressed", NS),
    );
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
    assert.equal((await historyOf(sql)).length, 1);
    assert.equal((await siweRowsOf(sql))[0]!.nonce, "n10");
    // The same clusterTime again (a group re-applied after an unknown commit outcome) applies.
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "n10"))]));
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

  withDb("a cell with no column (key order needs _extra_bson) halts and rolls back", async (sql) => {
    await assert.rejects(
      applierFor(sql).apply(
        groupOf(ct(10), 1, [
          upsertOf(NS, ID_A, siweDoc(ID_A, "good")),
          upsertOf(NS, ID_B, misorderedDoc(ID_B, "bad")),
        ]),
      ),
      isHalt("column-not-in-ddl", NS),
    );
    assert.equal((await siweRowsOf(sql)).length, 0);
    assert.equal((await rawDocsOf(sql)).length, 0);
    assert.equal((await checkpointOf(sql)).resume_token, null);
    assert.equal((await historyOf(sql)).length, 0);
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

  withDb("a missing post-image halts", async (sql) => {
    await assert.rejects(
      applierFor(sql).apply(
        groupOf(ct(10), 1, [{ kind: "image-missing", ns: NS, documentKey: keyOf(ID_A) }]),
      ),
      isHalt("image-missing", NS),
    );
    assert.equal((await checkpointOf(sql)).resume_token, null);
  });

  withDb("the register runs before raw.docs and toPg; an hmac row without a key halts", async (sql) => {
    const registerOf = (decision: string, field: string) =>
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
    await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_S, siweDoc(ID_S, SENTINEL))]));

    // A unique violation: the server's DETAIL quotes the value.
    await capture(
      applier.apply(groupOf(ct(11), 2, [upsertOf(NS, ID_T, siweDoc(ID_T, SENTINEL))])),
    );
    assert.equal(failures[0]!.code, "sql-error");
    assert.equal(failures[0]!.sqlState, "23505");
    // A cell with no column, a regressed clusterTime and a TransformError.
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
      ["sql-error", "column-not-in-ddl", "src-ts-regressed", "id-missing"],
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
      assert.equal(error.message, `${error.code} ${NS}`);
    }
    assert.deepEqual((await checkpointOf(sql)).resume_token, tokenOf(1));
  });
}
