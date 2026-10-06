// The bridge as a least-privilege role (#3020), written once and run on two
// engines: PGlite in `npm test` (test/least-privilege.test.ts) and a real
// postgres:18 in the pg tier (test/pg/least-privilege.pg.test.ts).
//
// The schema owner creates the bridge's schema, the D1 money register and two
// contracted tables (siwenonces; usermycashbacks with its balance child
// table), then grants a role exactly ./bridge-rw-grants.sql and nothing else:
// no membership and no ownership. As that role, through main() and the real
// composition (src/connect.ts connectPorts), the suite runs `init` on the
// owner's schema, `run` (upserts, child rows, a money anomaly, a rebuilt
// post-image, an unmapped event, deletes, a duplicate group and a halt),
// `clear-halt` with its rolled-back probe, `run` again and `export-evidence`.
// Only the MongoDB side is faked: the stream, the pre-open check and the
// source read of a rebuilt image. A statement that needs a grant the fixture
// lacks fails with SQLSTATE 42501 (one case shows it). So does every
// statement of the bridge's own DDL, even with its object in place, because
// Postgres checks the CREATE privilege or the ownership before IF NOT
// EXISTS: that is why `init` checks for the objects first and runs no DDL
// when all exist (src/state/store.ts applySyncSchema). Every value is
// synthetic.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { BSON, Double, ObjectId, type MongoClient } from "mongodb";

import { compareTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { emitContract, validateContract } from "../../../../packages/db/src/index.ts";
import { parseDomains, resolveDomain } from "../../../../packages/db/src/ddl/domains.ts";
import { createApplier, HaltError, type ApplyGroup, type SourceImageReader } from "../../src/apply/applier.ts";
import { createTransformRegistry, type TransformRegistry } from "../../src/apply/transform-registry.ts";
import type { StreamBatch } from "../../src/capture/stream.ts";
import { connectPorts, probeHalt } from "../../src/connect.ts";
import { EXPORT_EXIT, exportEvidenceMain } from "../../src/evidence/cli.ts";
import { EXIT, main, type Ports } from "../../src/main.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../../src/sql/client.ts";
import { applySyncSchema, tsToInt64 } from "../../src/state/store.ts";
import type { WriterLock } from "../../src/state/writer-lock.ts";
import {
  ct,
  deleteOf,
  deltaOf,
  groupOf,
  keyOf,
  missingOf,
  NS,
  RAW_NS,
  siweDoc,
  START,
  statementsOf,
  T0,
  tokenOf,
  upsertOf,
} from "./applier-suite.ts";
import { batch, event } from "./events.ts";

export interface PrivilegeHarness {
  /** The restricted role: lowercase letters, digits and underscores. */
  readonly role: string;
  /**
   * The schema owner's session: creates the schema and the tables, applies
   * the grants and reads back what the bridge wrote. Never used while a
   * bridge command runs.
   */
  readonly owner: SqlClient;
  /** A new pool and writer lock as the restricted role, for one command; connectPorts' close() ends both. */
  targets(): { readonly sql: SqlClient & { end(): Promise<void> }; readonly lock: WriterLock };
  close(): Promise<void>;
}

export type MakePrivilegeHarness = () => Promise<PrivilegeHarness>;

const ROOT = new URL("../../../../", import.meta.url);
const CONTRACTS = new URL("packages/db/contracts/code/", ROOT);
const TYPED_CONTRACTS = ["siwenonces.json", "usermycashbacks.json"] as const;
const GRANTS = new URL("./bridge-rw-grants.sql", import.meta.url);
/** The bridge's own DDL, in the order applySyncSchema runs it. */
const SCHEMA_FILES = [
  new URL("../../src/state/sync-schema.sql", import.meta.url),
  new URL("../../src/state/control-schema.sql", import.meta.url),
];

const UMC_NS = "gogocash.usermycashbacks";
const ID_A = "65c0000000000000000000a1";
const ID_B = "65c0000000000000000000b2";
const RAW_ID = "65c0000000000000000000c3";
const PARENT = "65c000000000000000000001";

/** Satisfies the config's rules; nothing connects to either (the ports are injected). */
const ENV = {
  SYNC_BRIDGE_MONGO_URI: "mongodb://127.0.0.1:27017/gogocash?replicaSet=rs0",
  SYNC_BRIDGE_PG_URL: "postgresql://127.0.0.1:5432/gogocash?sslmode=verify-full",
};
const META = JSON.stringify({
  schema: "archive-meta/v1",
  namespaces: [],
  oplog: { entries: 9, first_ts: START, last_ts: T0 },
});

/** The fixture's statements, granted to `role`, without any statement `without` matches. */
export function grantsFor(role: string, without?: RegExp): string[] {
  assert.match(role, /^[a-z_][a-z0-9_]*$/);
  return statementsOf(readFileSync(GRANTS, "utf8"))
    .filter((statement) => without === undefined || !without.test(statement))
    .map((statement) => statement.replace(/\bbridge_rw\b/g, role));
}

/** As the owner: the bridge's schema, the D1 money register and the contracted tables. No grant. */
export async function prepareOwnerSchema(owner: SqlClient): Promise<void> {
  await applySyncSchema(owner);
  const draft = readFileSync(new URL("packages/db/ddl/draft/sync.sql", ROOT), "utf8");
  for (const statement of statementsOf(draft)) await owner.query(statement);
  const domains = parseDomains(JSON.parse(readFileSync(new URL("packages/db/ddl/domains.json", ROOT), "utf8")));
  for (const name of TYPED_CONTRACTS) {
    const checked = validateContract(JSON.parse(readFileSync(new URL(name, CONTRACTS), "utf8")));
    assert.ok(checked.ok, `${name} must validate`);
    const schema = resolveDomain(checked.contract, domains);
    await owner.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    for (const statement of statementsOf(emitContract(checked.contract, { schema }).sql)) await owner.query(statement);
  }
}

/** The owner's schema, then PUBLIC's EXECUTE on the WAL function revoked, then the fixture's grants. */
async function prepare(h: PrivilegeHarness, without?: RegExp): Promise<void> {
  await prepareOwnerSchema(h.owner);
  // Function privileges belong to the database, so this changes the test's
  // database only: the fixture's own grant must then be what lets the
  // applier read the WAL position.
  await h.owner.query("REVOKE EXECUTE ON FUNCTION pg_catalog.pg_current_wal_insert_lsn() FROM PUBLIC");
  for (const statement of grantsFor(h.role, without)) await h.owner.query(statement);
}

/** The two contracts' registry; it reads its contracts at construction, so the directory is gone before it returns. */
function privilegeRegistry(): TransformRegistry {
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-lp-contracts-"));
  try {
    for (const name of TYPED_CONTRACTS) writeFileSync(join(dir, name), readFileSync(new URL(name, CONTRACTS)));
    return createTransformRegistry({ contractsDir: dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function cashbackDoc(amounts: readonly number[]): Uint8Array {
  return new Uint8Array(
    BSON.serialize({
      _id: new ObjectId(PARENT),
      balance: amounts.map((amount, index) => ({
        _id: new ObjectId(`65c0000000000000000001${index.toString(16).padStart(2, "0")}`),
        amount: new Double(amount),
        currency: "THB",
      })),
      email: "synthetic@example.invalid",
    }),
  );
}

const RAW_DOC = new Uint8Array(BSON.serialize({ _id: new ObjectId(RAW_ID), v: "synthetic" }));

/** Upserts of both contracts (child rows and a money anomaly) and a raw-only namespace, and an unmapped event. */
const G1 = groupOf(
  ct(10),
  1,
  [upsertOf(NS, ID_A, siweDoc(ID_A, "g1")), upsertOf(UMC_NS, PARENT, cashbackDoc([0.1 + 0.2, 5])), upsertOf(RAW_NS, RAW_ID, RAW_DOC)],
  [{ operationType: "create", ns: "gogocash.created_later" }],
  [
    { ns: NS, op: "insert", events: 1 },
    { ns: UMC_NS, op: "insert", events: 1 },
    { ns: RAW_NS, op: "insert", events: 1 },
  ],
);
/** The upserts' update paths: a typed row, its child rows replaced, the anomaly upserted again and a count added to. */
const G2 = groupOf(
  ct(20),
  2,
  [upsertOf(NS, ID_A, siweDoc(ID_A, "g2")), upsertOf(NS, ID_B, siweDoc(ID_B, "g2")), upsertOf(UMC_NS, PARENT, cashbackDoc([0.1 + 0.2]))],
  [],
  [
    { ns: NS, op: "update", events: 1 },
    { ns: NS, op: "insert", events: 1 },
    { ns: UMC_NS, op: "update", events: 1 },
  ],
);
/** A post-image rebuilt from the raw.docs base and checked against the source. */
const G3 = groupOf(ct(30), 3, [missingOf(NS, ID_A, { base: null, deltas: [deltaOf([["nonce", "g3"]])] })], [], [
  { ns: NS, op: "update", events: 1 },
]);
/** Deletes: a typed row, a parent with its child rows, and a raw-only document. */
const G4 = groupOf(ct(40), 4, [deleteOf(NS, ID_B), deleteOf(UMC_NS, PARENT), deleteOf(RAW_NS, RAW_ID)], [], [
  { ns: NS, op: "delete", events: 1 },
  { ns: UMC_NS, op: "delete", events: 1 },
  { ns: RAW_NS, op: "delete", events: 1 },
]);
/** A drop halts the stream before anything is written (expanded-halt, kind apply). */
const G5_HALTS = groupOf(ct(50), 5, [], [{ operationType: "drop", ns: NS }]);
const G6 = groupOf(ct(60), 6, [upsertOf(NS, ID_A, siweDoc(ID_A, "g6"))], [], [{ ns: NS, op: "update", events: 1 }]);

/** The source as it held ID_A at G3's clusterTime: the rebuild's check reads it. */
const SOURCE: SourceImageReader = {
  read: async (ns, documentKey, at) =>
    ns === NS && Buffer.compare(documentKey, keyOf(ID_A)) === 0 && compareTs(at, ct(30)) === 0 ? siweDoc(ID_A, "g3") : null,
};

/** connectPorts connects and closes this; nothing reads from it, because the MongoDB-facing ports are replaced. */
const NO_MONGO = {
  connect: async () => undefined,
  close: async () => undefined,
  db: () => ({}),
} as unknown as MongoClient;

type Batch = readonly ApplyGroup[];

interface Script {
  /** run: the batches the stream delivers, then it ends. */
  readonly batches?: readonly Batch[];
  /** clear-halt: the probe's stream batches. */
  readonly probe?: readonly StreamBatch[];
}

/**
 * main() with `argv` as the restricted role: connectPorts with the harness's
 * pool and writer lock (so init's schema step and every store, lock and
 * close path are the production ones), the MongoDB-facing ports replaced.
 */
async function bridge(h: PrivilegeHarness, registry: TransformRegistry, argv: readonly string[], script: Script = {}) {
  let output = "";
  const write = (chunk: string) => {
    output += chunk;
  };
  const code = await main<Batch, ApplyGroup>(argv, {
    env: ENV,
    stdout: { write },
    stderr: { write },
    readFile: async () => META,
    now: () => new Date(),
    connect: async (config): Promise<Ports<Batch, ApplyGroup>> => {
      let sql: SqlClient | undefined;
      const ports = await connectPorts(config, {
        registry: () => registry,
        targets: () => {
          const targets = h.targets();
          sql = targets.sql;
          return { mongo: NO_MONGO, sql: targets.sql, lock: targets.lock };
        },
        now: () => new Date(),
      });
      const store = sql!;
      return {
        store: ports.store,
        writerLock: ports.writerLock,
        close: ports.close,
        preOpen: async () => ({ ok: true }),
        stream: () =>
          (async function* () {
            for (const next of script.batches ?? []) yield next;
          })(),
        grouper: () => ({ push: (next: Batch) => next, open: false }),
        applier: createApplier({ sql: store, registry, images: SOURCE }),
        probe: (start, t0) =>
          probeHalt(
            {
              sql: store,
              registry,
              images: SOURCE,
              stream: (_start, { signal }) =>
                (async function* () {
                  for (const next of script.probe ?? []) {
                    if (signal.aborted) return;
                    yield next;
                  }
                })(),
            },
            start,
            t0,
          ),
      };
    },
  });
  return { code, output };
}

/** export-evidence as the restricted role, into `out`; the source lists one collection with images on. */
async function exportEvidence(h: PrivilegeHarness, out: string) {
  let output = "";
  const write = (chunk: string) => {
    output += chunk;
  };
  const code = await exportEvidenceMain(["--environment", "preview", "--out", out], {
    env: ENV,
    stdout: { write },
    stderr: { write },
    now: () => new Date(),
    connect: async () => {
      const { sql, lock } = h.targets();
      await lock.close();
      return {
        sql,
        db: {
          listCollections: () => ({
            toArray: async () => [{ name: "siwenonces", options: { changeStreamPreAndPostImages: { enabled: true } } }],
          }),
        },
        close: () => sql.end(),
      };
    },
  });
  return { code, output };
}

/** Runs `fn` on a new pool as the restricted role, then ends it. */
async function asRole<T>(h: PrivilegeHarness, fn: (sql: SqlClient) => Promise<T>): Promise<T> {
  const { sql, lock } = h.targets();
  await lock.close();
  try {
    return await fn(sql);
  } finally {
    await sql.end();
  }
}

const isDenied = (error: unknown) => error instanceof SqlError && error.sqlState === "42501";

async function count(sql: SqlQueryable, table: string): Promise<number> {
  const { rows } = await sql.query<{ n: bigint }>(`SELECT count(*) AS n FROM ${table}`);
  return Number(rows[0]!.n);
}

/** Relations and schemas the role owns: a role that ran no DDL owns none. */
async function ownedBy(owner: SqlQueryable, role: string): Promise<number> {
  const { rows } = await owner.query<{ n: bigint }>(
    `SELECT (SELECT count(*) FROM pg_catalog.pg_class c JOIN pg_catalog.pg_roles r ON r.oid = c.relowner WHERE r.rolname = $1::text)
          + (SELECT count(*) FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles r ON r.oid = n.nspowner WHERE r.rolname = $1::text) AS n`,
    [role],
  );
  return Number(rows[0]!.n);
}

async function checkpointOf(owner: SqlQueryable) {
  const { rows } = await owner.query<Record<string, unknown>>(
    `SELECT state, reason, halt_kind, writer_epoch, start_at, t0, cleared_reason, cleared_by
     FROM sync.checkpoint WHERE id = 1`,
  );
  return rows[0];
}

async function historyTokens(owner: SqlQueryable): Promise<Uint8Array[]> {
  const { rows } = await owner.query<{ resume_token: Uint8Array }>("SELECT resume_token FROM sync.checkpoint_history ORDER BY seq");
  return rows.map((row) => new Uint8Array(row.resume_token));
}

export function leastPrivilegeSuite(make: MakePrivilegeHarness, label: string): void {
  let registry: TransformRegistry | undefined;
  const registryOnce = () => (registry ??= privilegeRegistry());

  const withHarness = (name: string, body: (h: PrivilegeHarness) => Promise<void>) =>
    test(`${label}: ${name}`, { timeout: 120_000 }, async () => {
      const h = await make();
      try {
        await body(h);
      } finally {
        await h.close();
      }
    });

  withHarness("init as the restricted role records the bounds on the owner's schema and runs no DDL", async (h) => {
    await prepare(h);
    assert.equal(await asRole(h, (sql) => applySyncSchema(sql)), "present", "every object exists, so no DDL runs");
    const init = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(init.code, EXIT.OK, init.output);
    assert.match(init.output, /initialised \(archive-oplog\)/);
    const checkpoint = await checkpointOf(h.owner);
    assert.equal(checkpoint?.state, "STREAMING");
    assert.equal(checkpoint?.start_at, tsToInt64(START));
    assert.equal(checkpoint?.t0, tsToInt64(T0));
    assert.equal(await ownedBy(h.owner, h.role), 0, "the restricted role created nothing");
  });

  withHarness("every statement of the bridge's DDL fails with 42501 as the restricted role although its object exists: the privilege is checked before IF NOT EXISTS", async (h) => {
    await prepare(h);
    const ddl = SCHEMA_FILES.flatMap((file) => statementsOf(readFileSync(file, "utf8")));
    assert.ok(ddl.length > 0);
    // One statement per pool: on postgres a failed statement discards its
    // connection, and the next one connects as the role again.
    for (const statement of ddl) {
      await assert.rejects(asRole(h, (sql) => sql.query(statement)), isDenied, statement.split("\n")[0]);
    }
    assert.equal(await ownedBy(h.owner, h.role), 0, "the restricted role created nothing");
  });

  withHarness("a schema missing a control column: init as the restricted role fails with 42501 and writes nothing, until the owner applies the DDL", async (h) => {
    await prepare(h);
    await h.owner.query("ALTER TABLE sync.checkpoint DROP COLUMN cleared_by");
    await assert.rejects(asRole(h, (sql) => applySyncSchema(sql)), isDenied, "a missing object is created, never skipped");
    const refused = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(refused.code, EXIT.HALTED, refused.output);
    assert.match(refused.output, /could not connect or prepare the targets \(SqlError\); no checkpoint was read or written/);
    assert.equal(await count(h.owner, "sync.checkpoint"), 0);

    assert.equal(await applySyncSchema(h.owner), "applied", "the owner adds the column back");
    const init = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(init.code, EXIT.OK, init.output);
    assert.equal(await count(h.owner, "sync.checkpoint"), 1);
  });

  withHarness("run, clear-halt, run again and export-evidence as the restricted role", async (h) => {
    await prepare(h);
    const init = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(init.code, EXIT.OK, init.output);

    // G4 twice: the second is the committed group again, a no-op.
    const run = await bridge(h, registryOnce(), ["run"], { batches: [[G1], [G2], [G3], [G4], [G4], [G5_HALTS]] });
    assert.equal(run.code, EXIT.HALTED, run.output);
    assert.match(run.output, /halted \(expanded-halt\) in gogocash\.siwenonces after 6 batches; 5 groups applied/);
    assert.deepEqual(await historyTokens(h.owner), [tokenOf(1), tokenOf(2), tokenOf(3), tokenOf(4)]);
    assert.deepEqual({ ...(await checkpointOf(h.owner)) }, {
      state: "HALTED",
      reason: "expanded-halt",
      halt_kind: "apply",
      writer_epoch: 1n,
      start_at: tsToInt64(START),
      t0: tsToInt64(T0),
      cleared_reason: null,
      cleared_by: null,
    });
    const siwe = await h.owner.query<Record<string, unknown>>("SELECT id, nonce, _src_ts, _image_source FROM identity.siwenonces ORDER BY id");
    assert.deepEqual(siwe.rows.map((row) => ({ ...row })), [
      { id: ID_A, nonce: "g3", _src_ts: tsToInt64(ct(30)), _image_source: "delta" },
    ]);
    assert.equal(await count(h.owner, "money_core.usermycashbacks"), 0);
    assert.equal(await count(h.owner, "money_core.usermycashbacks__balance"), 0);
    assert.equal(await count(h.owner, "sync.money_conversion_anomalies"), 1);
    assert.equal(await count(h.owner, "raw.docs"), 1);
    assert.equal(await count(h.owner, "sync.delete_log"), 3);
    assert.equal(await count(h.owner, "sync.image_rebuilds"), 1);
    assert.equal(await count(h.owner, "sync.unmapped_events"), 1);
    const counts = await h.owner.query<{ ns: string; op: string; events: bigint }>("SELECT ns, op, events FROM sync.stream_counts ORDER BY ns, op");
    assert.deepEqual(counts.rows.map((row) => [row.ns, row.op, row.events]), [
      [RAW_NS, "delete", 1n],
      [RAW_NS, "insert", 1n],
      [NS, "delete", 1n],
      [NS, "insert", 2n],
      [NS, "update", 2n],
      [UMC_NS, "delete", 1n],
      [UMC_NS, "insert", 1n],
      [UMC_NS, "update", 1n],
    ]);

    // The cause is gone: the probe's first group (a raw-only namespace)
    // applies and rolls back, and the clear lands.
    const clear = await bridge(
      h,
      registryOnce(),
      ["clear-halt", "--reason", "expanded-halt", "--operator", "lp-test", "--environment", "preview"],
      { probe: [batch([event({ ct: [T0.t + 55, 1], id: "a" })], "past")] },
    );
    assert.equal(clear.code, EXIT.OK, clear.output);
    assert.match(clear.output, /probe applied/);
    const cleared = await checkpointOf(h.owner);
    assert.deepEqual([cleared?.state, cleared?.cleared_reason, cleared?.cleared_by], ["STREAMING", "expanded-halt", "lp-test"]);
    assert.equal((await historyTokens(h.owner)).length, 4, "the probe's group rolled back");
    assert.equal(await count(h.owner, "raw.docs"), 1, "and so did its raw.docs row");

    const resumed = await bridge(h, registryOnce(), ["run"], { batches: [[G6]] });
    assert.equal(resumed.code, EXIT.OK, resumed.output);
    assert.match(resumed.output, /resuming from the stored token/);
    assert.deepEqual(await historyTokens(h.owner), [tokenOf(1), tokenOf(2), tokenOf(3), tokenOf(4), tokenOf(6)]);
    assert.equal((await checkpointOf(h.owner))?.writer_epoch, 2n);
    const g6 = await h.owner.query<Record<string, unknown>>("SELECT nonce, _image_source FROM identity.siwenonces");
    assert.deepEqual(g6.rows.map((row) => ({ ...row })), [{ nonce: "g6", _image_source: "post-image" }]);

    const out = mkdtempSync(join(tmpdir(), "sync-bridge-lp-evidence-"));
    try {
      const exported = await exportEvidence(h, out);
      assert.equal(exported.code, EXPORT_EXIT.OK, exported.output);
      assert.match(
        exported.output,
        /wrote bridge-metrics-preview\.json: state STREAMING, dead_letters 0, namespaces_without_images 0, unresolved_unmapped_events 1/,
      );
      assert.ok(existsSync(join(out, "bridge-metrics-preview.json")));
      assert.ok(existsSync(join(out, "coverage-stream-preview.json")));
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
    assert.equal(await ownedBy(h.owner, h.role), 0, "the restricted role created nothing");
  });

  withHarness("a grant the run needs and the fixture lacks fails the group with 42501, and nothing of it commits", async (h) => {
    await prepare(h, /^GRANT INSERT ON sync\.delete_log TO bridge_rw$/);
    const init = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(init.code, EXIT.OK, init.output);
    await asRole(h, async (sql) => {
      const applier = createApplier({ sql, registry: registryOnce() });
      await applier.apply(groupOf(ct(10), 1, [upsertOf(NS, ID_A, siweDoc(ID_A, "g1"))]));
      await assert.rejects(
        applier.apply(groupOf(ct(20), 2, [deleteOf(NS, ID_A)])),
        (error: unknown) => error instanceof HaltError && error.code === "sql-error" && error.sqlState === "42501",
      );
    });
    assert.deepEqual(await historyTokens(h.owner), [tokenOf(1)]);
    assert.equal(await count(h.owner, "identity.siwenonces"), 1, "the delete rolled back");
  });

  withHarness("the restricted role cannot rewrite history, run DDL, or read or write a column outside its grants", async (h) => {
    await prepare(h);
    const init = await bridge(h, registryOnce(), ["init", "--archive-meta", "/a.json"]);
    assert.equal(init.code, EXIT.OK, init.output);
    // One expected failure per statement. On postgres each runs on a pool
    // connection as the role itself (no SET SESSION AUTHORIZATION to lose).
    for (const statement of [
      "DELETE FROM sync.checkpoint",
      "DELETE FROM sync.checkpoint_history",
      "UPDATE sync.checkpoint_history SET resume_token = resume_token",
      "TRUNCATE raw.docs",
      "DELETE FROM sync.money_conversion_anomalies",
      "SELECT ns FROM sync.delete_log",
      "CREATE TABLE sync.extra (id integer)",
      "ALTER TABLE sync.checkpoint ADD COLUMN IF NOT EXISTS writer_epoch bigint",
      "SELECT _row_hash FROM identity.siwenonces",
      "UPDATE identity.siwenonces SET _migrated_at = now()",
      "UPDATE money_core.usermycashbacks__balance SET amount = 0",
    ]) {
      await assert.rejects(asRole(h, (sql) => sql.query(statement)), isDenied, statement);
    }
  });
}
