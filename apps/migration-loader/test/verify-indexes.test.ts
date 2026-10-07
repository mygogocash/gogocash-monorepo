// I6, partial and sparse unique counts, in the D3 verify suite (#3022, plan
// section 0 I6), on PGlite. The base load is the clean #3029 synthetic
// archive with four synthetic users values: a referral_code the partial
// unique indexes, an empty one its `$gt: ""` leaves out, an explicit null
// verified_phone_e164 the sparse unique indexes (in Postgres through
// _null_present) and a verified_phone_e164 string. Each test changes a clone
// or the load report and checks that I6 reports it as its own value-free
// failure: predicate drift, a missing or non-unique index, a lost presence
// mark, a failed or missing build. The unit tests at the end drive IndexCheck
// directly for the cases no committed contract reaches: a filter the census
// evaluator cannot evaluate, parallel arrays and a step on a child table.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { PGlite } from "@electric-sql/pglite";

import { walkDocument } from "../../../packages/data-model/src/bson-walk.ts";
import {
  arr,
  doc,
  int32,
  nul,
  objectId,
  str,
} from "../../../packages/data-model/test/fixtures/raw-bson-writer.ts";
import type { Contract } from "../../../packages/db/src/contract.ts";
import { loadInputs } from "../src/inputs.ts";
import { loadArchive, type LoadReport } from "../src/load.ts";
import { pglitePort } from "../src/ports/pglite.ts";
import { planTarget, type NamespaceTarget, type TargetPlan } from "../src/target.ts";
import { verifyLoad, type SampleEntry, type VerifyReport } from "../src/verify.ts";
import { IndexCheck, IndexLayoutError } from "../src/verify-indexes.ts";
import {
  archiveOf,
  assertNoCanary,
  chunks,
  cleanDocs,
  EXPECT_DB,
  namespaces,
  withField,
  type FixtureDoc,
} from "./support/loader-archive.ts";

const inputs = loadInputs({ registerStatus: "any" });
const scratch = mkdtempSync(join(tmpdir(), "loader-verify-indexes-"));
const PLANTED_VALUES = ["R-1", "synthetic-phone-1"];
const USERS = '"identity"."users"';
const WITHDRAWS = '"money_core"."withdraws"';
const REFERRAL = '"identity"."users__uniq_user_referral_code"';
const PHONE = '"identity"."users__uniq_user_verified_phone_e164"';
const PHONE_WHERE = `("verified_phone_e164" IS NOT NULL OR 'verified_phone_e164' = ANY(_null_present))`;

const text = new TextDecoder();
const topLevelNames = (raw: Uint8Array) =>
  walkDocument(raw).map((el) => text.decode(raw.subarray(el.nameStart, el.nameEnd)));

/** The clean fixture with the four synthetic users values; nothing here is real data. */
function indexDocs(): FixtureDoc[] {
  const plants = [
    str("referral_code", "R-1"),
    str("referral_code", ""),
    nul("verified_phone_e164"),
    str("verified_phone_e164", "synthetic-phone-1"),
  ];
  let n = 0;
  const docs = cleanDocs().map((item) => {
    if (item.db !== EXPECT_DB || item.collection !== "users") return item;
    const names = topLevelNames(item.raw);
    // withField appends, so a field already present would become a duplicate key.
    assert.ok(!names.includes("referral_code") && !names.includes("verified_phone_e164"));
    const plant = plants[n];
    n += 1;
    return plant === undefined ? item : { ...item, raw: withField(item.raw, plant) };
  });
  assert.equal(n, 4, "the fixture has four users");
  return docs;
}

const archive = archiveOf(indexDocs());

/** The built unique steps with a WHERE: the sparse and partial uniques I6 compares. */
const presentPlan = planTarget({
  contracts: inputs.contracts,
  domains: inputs.domains,
  expectDb: EXPECT_DB,
  namespaces: namespaces(),
  scope: "present",
});
const comparedSteps = presentPlan.postLoad.filter(
  (step) => step.kind === "unique" && step.sql !== null && / WHERE /.test(step.sql),
);

let base: PGlite;
let loadReport: LoadReport;

test.before(async () => {
  base = new PGlite();
  const port = await pglitePort({ db: base });
  loadReport = await loadArchive({
    archive: chunks(archive),
    port,
    contracts: inputs.contracts,
    domains: inputs.domains,
    register: inputs.register,
    expectDb: EXPECT_DB,
    spoolDir: mkdtempSync(join(scratch, "load-")),
    runKey: randomBytes(32),
    scope: "present",
  });
  await port.close();
  assert.equal(loadReport.result, "PASS", JSON.stringify(loadReport.failure));
});

test.after(async () => {
  await base?.close();
  rmSync(scratch, { recursive: true, force: true });
});

async function verifyAfter(
  plant?: (db: PGlite) => Promise<void>,
  report: LoadReport = loadReport,
): Promise<VerifyReport> {
  const db = (await base.clone()) as PGlite;
  try {
    if (plant !== undefined) await plant(db);
    const port = await pglitePort({ db });
    const verified = await verifyLoad({
      archive: chunks(archive),
      port,
      contracts: inputs.contracts,
      domains: inputs.domains,
      register: inputs.register,
      expectDb: EXPECT_DB,
      spoolDir: mkdtempSync(join(scratch, "verify-")),
      runKey: randomBytes(32),
      loadReport: report,
      scope: "present",
    });
    await port.close();
    const json = JSON.stringify(verified);
    assertNoCanary(json, "the verify report");
    for (const value of PLANTED_VALUES) assert.ok(!json.includes(value), "the report holds no planted value");
    return verified;
  } finally {
    await db.close();
  }
}

const check = (report: VerifyReport, id: string) => {
  const found = report.checks.find((entry) => entry.id === id);
  assert.ok(found, `check ${id}`);
  return found;
};

const i6Sample = (report: VerifyReport) =>
  [...check(report, "I6").sample].sort((a, b) => `${a.path}|${a.kind}`.localeCompare(`${b.path}|${b.kind}`));

async function indexExists(db: PGlite, qualified: string): Promise<boolean> {
  const rows = await db.query<{ n: string }>("SELECT count(*)::text AS n FROM pg_class WHERE oid = to_regclass($1)", [
    qualified,
  ]);
  return rows.rows[0]!.n === "1";
}

test("a clean load passes I6: every built sparse or partial unique has the archive's indexed count", async () => {
  // users: six partial uniques and one sparse; withdraws: four partial.
  assert.ok(comparedSteps.length > 0);
  assert.ok(comparedSteps.some((step) => step.name === "uniq_user_referral_code"));
  assert.ok(comparedSteps.some((step) => step.name === "uniq_user_verified_phone_e164"));
  const report = await verifyAfter();
  assert.equal(report.result, "PASS", JSON.stringify(report.checks.filter((c) => c.result === "FAIL")));
  const i6 = check(report, "I6");
  assert.equal(i6.result, "PASS");
  assert.equal(i6.reason, null);
  assert.equal(i6.failures, 0);
  assert.deepEqual(i6.sample, []);
  assert.equal(i6.indexes, comparedSteps.length);
  assert.equal(i6.oracle, "archive-evaluator");
  // The planted values reach the target as the evaluator counts them.
  const counts = await base.query<{ referral: string; phone: string }>(
    `SELECT count(*) FILTER (WHERE referral_code IS NOT NULL AND referral_code > '')::text AS referral,
            count(*) FILTER (WHERE ${PHONE_WHERE})::text AS phone
       FROM ${USERS}`,
  );
  assert.deepEqual(counts.rows[0], { referral: "1", phone: "2" });
});

test("the uniques over a Mixed or multi-typed path on withdraws are built on the class key, and I6 counts their expression indexes", async () => {
  // user_id is Mixed (`type: Types.ObjectId`), chain_record_chain_id is a Number.
  const keyed = comparedSteps.filter(
    (step) => step.table === "money_core.withdraws" && step.sql!.includes('"money_core"."mongo_key"('),
  );
  assert.ok(keyed.length >= 5);
  assert.ok(keyed.some((step) => step.name === "uniq_withdraw_solana_active_slot_per_user"));
  for (const step of keyed) {
    const built = loadReport.constraints.find(
      (c) => c.kind === "unique" && c.name === step.name && c.table === step.table,
    );
    assert.equal(built?.result, "PASS", step.name);
  }
  assert.ok(!loadReport.constraints.some((c) => c.reason === "unique-mixed" || c.reason === "unique-multi-type"));
  // A row the archive does not index entering the expression index's predicate moves its count.
  const report = await verifyAfter(async (db) => {
    const before = await db.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM ${WITHDRAWS} WHERE "solana_slot_active" = true`,
    );
    assert.equal(before.rows[0]!.n, "0");
    const updated = await db.query(
      `UPDATE ${WITHDRAWS} SET "solana_slot_active" = true WHERE id = (SELECT min(id) FROM ${WITHDRAWS}) RETURNING 1`,
    );
    assert.equal(updated.rows.length, 1);
  });
  assert.equal(check(report, "I6").failures, 1);
  assert.deepEqual(i6Sample(report), [
    {
      ns: "gogocash.withdraws",
      id: null,
      path: "money_core.withdraws:uniq_withdraw_solana_active_slot_per_user",
      kind: "count",
    },
  ]);
});

test("a partial unique rebuilt without its `> ''` predicate counts the empty referral_code and fails I6 count", async () => {
  const report = await verifyAfter(async (db) => {
    assert.ok(await indexExists(db, REFERRAL));
    await db.exec(
      `DROP INDEX ${REFERRAL};
       CREATE UNIQUE INDEX "users__uniq_user_referral_code" ON ${USERS} ("referral_code") NULLS NOT DISTINCT
         WHERE "referral_code" IS NOT NULL;`,
    );
  });
  assert.equal(report.result, "FAIL");
  const i6 = check(report, "I6");
  assert.equal(i6.result, "FAIL");
  assert.equal(i6.failures, 1);
  assert.deepEqual(i6Sample(report), [
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_referral_code", kind: "count" },
  ]);
  for (const id of ["I1", "I2", "I3", "I7"]) assert.equal(check(report, id).result, "PASS", id);
});

test("a dropped sparse unique is I6 index-missing", async () => {
  const report = await verifyAfter(async (db) => {
    assert.ok(await indexExists(db, PHONE));
    await db.exec(`DROP INDEX ${PHONE}`);
  });
  assert.equal(check(report, "I6").failures, 1);
  assert.deepEqual(i6Sample(report), [
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_verified_phone_e164", kind: "index-missing" },
  ]);
});

test("the sparse unique rebuilt as a plain index with the same predicate is I6 index-not-unique", async () => {
  const report = await verifyAfter(async (db) => {
    await db.exec(
      `DROP INDEX ${PHONE};
       CREATE INDEX "users__uniq_user_verified_phone_e164" ON ${USERS} ("verified_phone_e164") WHERE ${PHONE_WHERE};`,
    );
  });
  assert.equal(check(report, "I6").failures, 1);
  assert.deepEqual(i6Sample(report), [
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_verified_phone_e164", kind: "index-not-unique" },
  ]);
});

test("an explicit null that lost its _null_present mark leaves the sparse index and fails I6 count", async () => {
  const report = await verifyAfter(async (db) => {
    const updated = await db.query(
      `UPDATE ${USERS} SET _null_present = array_remove(_null_present, 'verified_phone_e164')
        WHERE 'verified_phone_e164' = ANY(_null_present) RETURNING 1`,
    );
    assert.equal(updated.rows.length, 1);
  });
  // I2 also sees the lost null; I6 is checked on its own.
  assert.equal(check(report, "I6").failures, 1);
  assert.deepEqual(i6Sample(report), [
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_verified_phone_e164", kind: "count" },
  ]);
});

test("a load report with a failed unique build is I6 build-failed, and one without a built step's entry is build-missing", async () => {
  const altered: LoadReport = {
    ...loadReport,
    constraints: loadReport.constraints
      .filter((c) => c.name !== "uniq_user_verified_phone_e164")
      .map((c) =>
        c.name === "uniq_user_referral_code"
          ? { ...c, result: "FAIL" as const, sqlstate: "23505", reason: "exec-failed" }
          : c,
      ),
  };
  assert.equal(altered.constraints.length, loadReport.constraints.length - 1);
  const report = await verifyAfter(undefined, altered);
  assert.equal(report.result, "FAIL");
  const i6 = check(report, "I6");
  assert.equal(i6.failures, 2);
  assert.deepEqual(i6Sample(report), [
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_referral_code", kind: "build-failed" },
    { ns: "gogocash.users", id: null, path: "identity.users:uniq_user_verified_phone_e164", kind: "build-missing" },
  ]);
  assert.equal(i6.indexes, comparedSteps.length);
});

test("a unique SKIPPED as deferred-empty-oplog is not I6 build-missing and is not compared", async () => {
  const unique = loadReport.constraints.find((c) => c.kind === "unique" && c.result === "PASS" && c.name === "uniq_user_referral_code");
  assert.ok(unique, "the present plan builds uniq_user_referral_code");
  const altered: LoadReport = {
    ...loadReport,
    constraints: loadReport.constraints.map((c) =>
      c === unique ? { ...c, result: "SKIPPED" as const, reason: "deferred-empty-oplog" } : c,
    ),
  };
  const report = await verifyAfter(undefined, altered);
  assert.equal(check(report, "I6").result, "PASS");
  assert.equal(
    i6Sample(report).filter((entry) => entry.path === "identity.users:uniq_user_referral_code").length,
    0,
    "the deferred unique is not compared",
  );
});

test("a load report without a built non-unique step's entry is I6 build-missing too: the constraint build must be clean", async () => {
  const index = loadReport.constraints.find((c) => c.kind === "index" && c.result === "PASS");
  assert.ok(index, "the present plan builds at least one index");
  const altered: LoadReport = { ...loadReport, constraints: loadReport.constraints.filter((c) => c !== index) };
  const report = await verifyAfter(undefined, altered);
  assert.deepEqual(
    check(report, "I6").sample.map(({ path, kind }) => ({ path, kind })),
    [{ path: `${index.table}:${index.name}`, kind: "build-missing" }],
  );
});

// ------------------------------------------------- IndexCheck on its own

const S_T = '"s"."t"';

/** A one-namespace plan whose parent s.t has one unique index `u` over `fields` with `where`. */
function unitPlan(
  index: Contract["indexes"][number],
  sql: string,
  table = "s.t",
): Pick<TargetPlan, "postLoad" | "targets"> {
  const target = {
    ns: "db.t",
    kind: "contract",
    schema: "s",
    table: "t",
    model: {} as NamespaceTarget["model"],
    contract: { indexes: [index] } as unknown as Contract,
  } satisfies NamespaceTarget;
  return {
    postLoad: [{ kind: "unique", name: index.name, table, sql, skip: null }],
    targets: [target],
  };
}

const unitIndex = (over: Partial<Contract["indexes"][number]>): Contract["indexes"][number] => ({
  name: "u",
  key: [["a", 1]],
  unique: true,
  sparse: false,
  source: "code",
  autoIndex_effective: true,
  ...over,
});

/** A load report whose one constraint, the unit plan's unique, built. */
const passReport = (): LoadReport =>
  ({
    constraints: [{ kind: "unique", name: "u", table: "s.t", result: "PASS", sqlstate: null, reason: null }],
  }) as unknown as LoadReport;

async function unitDb(ddl: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`CREATE SCHEMA s; CREATE TABLE ${S_T} (id text PRIMARY KEY, a text, b text); ${ddl}`);
  return db;
}

test("IndexCheck fails closed with not-evaluated for a filter the census evaluator cannot evaluate", async () => {
  const sql = `CREATE UNIQUE INDEX "t__u" ON ${S_T} ("a") NULLS NOT DISTINCT WHERE "a" IS NOT NULL;`;
  const db = await unitDb(sql);
  try {
    const failures: SampleEntry[] = [];
    const indexes = new IndexCheck(
      unitPlan(unitIndex({ partialFilterExpression: { a: { $regex: "^x" } } }), sql),
      (entry) => failures.push(entry),
    );
    assert.equal(indexes.indexes, 1);
    indexes.document("db.t", doc(objectId("_id", Buffer.alloc(12, 1)), str("a", "x")));
    const port = await pglitePort({ db });
    await indexes.finish(port, passReport());
    assert.deepEqual(failures, [{ ns: "db.t", id: null, path: "s.t:u", kind: "not-evaluated" }]);
  } finally {
    await db.close();
  }
});

test("IndexCheck fails a document whose key fields run through two different arrays as parallel-arrays", async () => {
  const sql = `CREATE UNIQUE INDEX "t__u" ON ${S_T} ("a", "b") NULLS NOT DISTINCT WHERE ("a" IS NOT NULL OR "b" IS NOT NULL);`;
  const db = await unitDb(sql);
  try {
    const failures: SampleEntry[] = [];
    const indexes = new IndexCheck(
      unitPlan(unitIndex({ key: [["a", 1], ["b", 1]], sparse: true }), sql),
      (entry) => failures.push(entry),
    );
    indexes.document(
      "db.t",
      doc(
        objectId("_id", Buffer.alloc(12, 2)),
        arr("a", (i) => int32(i, 1), (i) => int32(i, 2)),
        arr("b", (i) => int32(i, 3), (i) => int32(i, 4)),
      ),
    );
    const port = await pglitePort({ db });
    await indexes.finish(port, passReport());
    assert.deepEqual(failures, [{ ns: "db.t", id: null, path: "s.t:u", kind: "parallel-arrays" }]);
  } finally {
    await db.close();
  }
});

test("IndexCheck refuses a compared unique whose table is not its namespace's parent (unsupported-layout)", () => {
  const sql = `CREATE UNIQUE INDEX "t__x__u" ON "s"."t__x" ("a") NULLS NOT DISTINCT WHERE "a" IS NOT NULL;`;
  assert.throws(
    () => new IndexCheck(unitPlan(unitIndex({ sparse: true }), sql, "s.t__x"), () => undefined),
    (error: unknown) => error instanceof IndexLayoutError && error.code === "unsupported-layout",
  );
});
