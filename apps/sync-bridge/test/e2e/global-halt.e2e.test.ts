// The global halt on the real engines (#3018; plan §7 "Errors": without the
// raw zone, a transform error halts the whole stream at the last committed
// checkpoint and pages; §14.2-B "a global halt"). A stage child runs the
// bridge's real composition on rs0 and Postgres 17 (or a file-backed PGlite)
// with its real dead-man and pager on the loopback HTTPS stub
// (../support/https-stub.ts).
//
// Two namespaces are written: A, siwenonces (the code contract: typed rows),
// and B, docs (raw.docs only). Group k is a transaction that inserts a
// document into B and, into A, a document whose _id is a 24-hex string, which
// the D2 codec refuses (id-ambiguous: the contract keys the table by ObjectId
// hex, and Mongo keeps the string apart from the ObjectId with the same hex,
// which A also holds). Expected: exit 4, the store HALTED with that code, the
// checkpoint at group k-1, nothing of group k or later in either namespace,
// one halt page, and the dead-man stopped before the mark and silent after
// the page.
//
// The fix is a contract fix: A's _id becomes objectId or string with a type
// tag (D2), and the table gains the tag column and the (id__t, id) key the D1
// emitter writes for that contract. Until it lands, clear-halt refuses
// (cause-persists) and writes nothing; after it, clear-halt on preview
// clears, and the next run applies both namespaces exactly (the e2e oracle).
//
// The control runs the same workload with the fix from the start, so nothing
// halts: the same checks must fail.
//
// Run with --test-concurrency=1 (npm run test:e2e). Synthetic data only.

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BSON, ObjectId, type Db, type Document } from "mongodb";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { compareTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { emitContract, validateContract } from "../../../../packages/db/src/index.ts";
import type { SqlClient } from "../../src/sql/client.ts";
import { statementsOf } from "../support/applier-suite.ts";
import { assertValueFree, startHttpsStub, type HttpsStub } from "../support/https-stub.ts";
import { operationTimeOf } from "../rs0/harness.ts";
import {
  assertExit,
  assertOracle,
  oracle,
  openScenario,
  readReference,
  sourceAt,
  storeState,
  transaction,
  writeEnd,
  writtenDigest,
  type ChildResult,
  type RefEvent,
  type Scenario,
} from "./harness.ts";
import { e2eTest } from "./e2e-test.ts";

/** The drill's scale (./deadman-drill.e2e.test.ts): a ping at most every 2 s, a provider window of 15 s. */
const PING_INTERVAL_MS = 2_000;
const STUB_WINDOW_MS = 15_000;
const CHILD_TIMEOUT_MS = 300_000;

const CONTRACTS = new URL("../../../../packages/db/contracts/code/", import.meta.url);
const CODE = "id-ambiguous";
/** A's seed document is ObjectId(SHARED_HEX); the poison's _id is the string SHARED_HEX. */
const SHARED_HEX = "a1b2c3d4e5f6a1b2c3d4e5f6";
const SEED_ID = new ObjectId(SHARED_HEX);
const POISON_NONCE = "global-halt-nonce-sentinel";
const ADDRESS = "0xsynthetic-global-halt";
/** The collections the workload writes: A, B and the markers. */
const COLLECTIONS = ["siwenonces", "docs", "_markers"];

/** A siwenonces document, keyed by an ObjectId or (the poison) a string. */
type Nonce = { _id: ObjectId | string } & Document;

/** A siwenonces document in the contract's column order. */
function nonce(id: ObjectId | string, value: string): Nonce {
  const createdAt = new Date(1_759_000_000_000);
  return { _id: id, __v: 0, address: ADDRESS, createdAt, nonce: value, updatedAt: new Date(createdAt.getTime() + 1) };
}

interface HaltWorkload {
  /** Group k-1: the last group before the poison. */
  readonly beforePoison: OplogTs;
  /** Group k+1: after the poison, before the poison is deleted again. */
  readonly afterPoison: OplogTs;
  readonly end: OplogTs;
  readonly tail: OplogTs;
}

/** Groups 1 to k-1 in A and B, the poison group k, then groups in both namespaces after it. */
async function writeHaltWorkload(db: Db): Promise<HaltWorkload> {
  const docs = db.collection<{ _id: string } & Document>("docs");
  const nonces = db.collection<Nonce>("siwenonces");
  await docs.insertOne({ _id: "b-1", n: 1 });
  await nonces.insertOne(nonce(SEED_ID, "seed-1"));
  await transaction(db, async (session) => {
    await docs.updateOne({ _id: "b-1" }, { $set: { n: 2 } }, { session });
    await nonces.updateOne({ _id: SEED_ID }, { $set: { nonce: "seed-2" } }, { session });
  });
  const beforePoison = operationTimeOf(await db.command({ insert: "docs", documents: [{ _id: "b-2", n: 1 }] }));
  await transaction(db, async (session) => {
    await docs.insertOne({ _id: "b-3", n: 1 }, { session });
    await nonces.insertOne(nonce(SHARED_HEX, POISON_NONCE), { session });
  });
  const afterPoison = operationTimeOf(await db.command({ insert: "docs", documents: [{ _id: "b-4", n: 1 }] }));
  await nonces.updateOne({ _id: SEED_ID }, { $set: { nonce: "seed-3" } });
  await nonces.deleteOne({ _id: SHARED_HEX });
  await docs.updateOne({ _id: "b-2" }, { $set: { n: 2 } });
  return { beforePoison, afterPoison, ...(await writeEnd(db)) };
}

// ------------------------------------------------------------------ the fix

/** siwenonces' contract with its _id as objectId or string, type-tagged: the D2 half of the fix. */
function fixedContract(): Document {
  const contract = JSON.parse(readFileSync(new URL("siwenonces.json", CONTRACTS), "utf8"));
  const id = contract.paths.find((path: { segments: string[] }) => path.segments.length === 1 && path.segments[0] === "_id");
  assert.ok(id !== undefined, "the contract declares _id");
  id.declared_types = ["objectId", "string"];
  id.type_tag = true;
  return contract;
}

/** A contracts directory as testRegistry() builds it, with the fixed siwenonces contract. */
function writeFixedContracts(dir: string): string {
  const contract = fixedContract();
  writeFileSync(join(dir, "siwenonces.json"), JSON.stringify(contract));
  const excluded = structuredClone(contract);
  excluded.namespace.collection = "rate_limit_hits";
  excluded.collection_disposition = "exclude-ephemeral";
  writeFileSync(join(dir, "rate_limit_hits.json"), JSON.stringify(excluded));
  return dir;
}

/** Columns, primary key and CHECK constraints of `<schema>.siwenonces`, order-free. */
async function tableShape(sql: SqlClient, schema: string): Promise<string[]> {
  const table = `"${schema}"."siwenonces"`;
  const columns = await sql.query<{ line: string }>(
    `SELECT column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(collation_name, '-') AS line
     FROM information_schema.columns WHERE table_schema = $1::text AND table_name = 'siwenonces'`,
    [schema],
  );
  const key = await sql.query<{ name: string }>(
    `SELECT a.attname AS name FROM pg_index i
     JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = '${table}'::regclass AND i.indisprimary
     ORDER BY array_position(i.indkey::int2[], a.attnum)`,
  );
  const checks = await sql.query<{ def: string }>(
    `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = '${table}'::regclass AND contype = 'c'`,
  );
  return [
    ...columns.rows.map((row) => `column ${row.line}`).sort(),
    `primary key (${key.rows.map((row) => row.name).join(", ")})`,
    ...checks.rows.map((row) => `check ${row.def}`).sort(),
  ];
}

/**
 * The D1 half of the fix, as the schema owner would apply it: every stored
 * row is ObjectId-keyed (BSON type 7), the key becomes (id__t, id) and the
 * hex CHECK goes. The result must be the table the D1 emitter writes for the
 * fixed contract, checked against a scratch copy of the emitted DDL.
 */
async function applyFixDdl(scenario: Scenario): Promise<void> {
  await scenario.backend.read(async (sql) => {
    await sql.query(`ALTER TABLE "identity"."siwenonces" ADD COLUMN id__t smallint NOT NULL DEFAULT 7`);
    await sql.query(`ALTER TABLE "identity"."siwenonces" ALTER COLUMN id__t DROP DEFAULT`);
    const { rows } = await sql.query<{ name: string }>(
      `SELECT conname AS name FROM pg_constraint
       WHERE conrelid = '"identity"."siwenonces"'::regclass
         AND (contype = 'p' OR (contype = 'c' AND conkey = ARRAY[(
           SELECT attnum FROM pg_attribute WHERE attrelid = '"identity"."siwenonces"'::regclass AND attname = 'id')]))`,
    );
    for (const { name } of rows) await sql.query(`ALTER TABLE "identity"."siwenonces" DROP CONSTRAINT "${name}"`);
    await sql.query(`ALTER TABLE "identity"."siwenonces" ADD PRIMARY KEY (id__t, id)`);

    const checked = validateContract(fixedContract());
    assert.ok(checked.ok, "the fixed contract is valid");
    await sql.query(`CREATE SCHEMA "fix_check"`);
    try {
      for (const statement of statementsOf(emitContract(checked.contract, { schema: "fix_check" }).sql)) await sql.query(statement);
      assert.deepEqual(await tableShape(sql, "identity"), await tableShape(sql, "fix_check"), "the fixed table is the D1 emitter's");
    } finally {
      await sql.query(`DROP SCHEMA "fix_check" CASCADE`);
    }
  });
}

// ------------------------------------------------------------------ the checks

/** What a group from k on would have left in either namespace. */
async function writtenFromK(scenario: Scenario): Promise<string[]> {
  const prefix = `${scenario.db.databaseName}.`;
  return scenario.backend.read(async (sql) => {
    const found: string[] = [];
    const raw = await sql.query<{ ns: string; id: Uint8Array }>("SELECT ns, id FROM raw.docs WHERE ns = ANY ($1::text[])", [
      [`${prefix}docs`, `${prefix}siwenonces`],
    ]);
    const keys = new Set(raw.rows.map((row) => `${row.ns} ${Buffer.from(row.id).toString("hex")}`));
    const has = (ns: string, id: unknown) => keys.has(`${prefix}${ns} ${Buffer.from(BSON.serialize({ _id: id })).toString("hex")}`);
    for (const id of ["b-3", "b-4"]) if (has("docs", id)) found.push(`B holds ${id}, written from group k on`);
    if (has("siwenonces", SHARED_HEX)) found.push("A holds the poison");
    const seed = await sql.query<{ nonce: string }>("SELECT nonce FROM identity.siwenonces WHERE id = $1::text", [SHARED_HEX]);
    if (seed.rows.some((row) => row.nonce !== "seed-2")) found.push("A's seed row moved past group k-1");
    return found;
  });
}

/** Every check of the global halt, as value-free problems: empty when the bridge halted exactly as required. */
async function globalHaltProblems(
  scenario: Scenario,
  stub: HttpsStub,
  workload: HaltWorkload,
  reference: readonly RefEvent[],
  result: ChildResult,
  trace: string,
): Promise<string[]> {
  const problems: string[] = [];
  if (result.code !== 4) problems.push(`exit ${result.code ?? result.signal} (expected 4)`);
  const { state, reason } = await storeState(scenario);
  if (state !== "HALTED" || reason !== CODE) problems.push(`store ${state} (${reason ?? "no reason"})`);

  // The oracle against the source as of the last committed group, which must be group k-1.
  const report = await oracle(scenario, reference, { state: "HALTED", collections: COLLECTIONS });
  problems.push(...report.problems.map((problem) => `oracle: ${problem}`));
  if (report.resumeAt === null || compareTs(report.resumeAt, workload.beforePoison) !== 0) problems.push("the checkpoint is not at group k-1");
  problems.push(...(await writtenFromK(scenario)));

  // Halt pages only: a lag-high page (a slow runner's apply lag) is not the halt's concern.
  const ns = `${scenario.db.databaseName}.siwenonces`;
  const haltPages = stub.events.filter((event) => event.kind === "page" && event.page?.kind === "halt");
  const halts = haltPages.filter((event) => event.page?.code === CODE && event.page.ns === ns);
  if (halts.length !== 1 || haltPages.length !== 1) problems.push(`${halts.length} halt pages for A of ${haltPages.length} halt pages`);

  // The dead-man stops before the store is marked, and never pings after the page.
  const stages = trace.split("\n").map((line) => line.split(" ")[2]);
  const stopAt = stages.indexOf("heartbeat-stop");
  const markAt = stages.indexOf("after-halt-mark");
  if (markAt < 0 || stopAt < 0 || stopAt > markAt) problems.push("the dead-man was not stopped before a halt mark");
  const page = halts[0];
  if (page !== undefined && stub.events.some((event) => event.kind === "ping" && event.at > page.at)) problems.push("a ping after the halt page");
  return problems;
}

async function waitForPing(stub: HttpsStub, from: number, timeoutMs: number): Promise<void> {
  assert.ok((await stub.waitFor("ping", from, timeoutMs)) !== null, `the bridge pings the stub within ${timeoutMs} ms`);
}

const clearHalt = ["clear-halt", "--reason", CODE, "--operator", "e2e", "--environment", "preview"];

e2eTest("a global halt: a document the D2 codec refuses in A stops A and B at group k-1, pages and silences the dead-man; after the contract fix clear-halt resumes both exactly", async (rs) => {
  const stub = await startHttpsStub({ windowMs: STUB_WINDOW_MS });
  const scenario = await openScenario(rs, "global_halt");
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-global-halt-"));
  try {
    const env = stub.childEnv(PING_INTERVAL_MS);
    const tracePath = join(dir, "run.trace");
    writeFileSync(tracePath, "");

    // The bridge is live and beating before anything is written.
    const startedAt = performance.now();
    const child = scenario.start(["run"], { env, trace: tracePath, timeoutMs: CHILD_TIMEOUT_MS });
    await waitForPing(stub, startedAt, 90_000);
    const workload = await writeHaltWorkload(scenario.db);
    const result = await child.done;
    const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
    assert.deepEqual(
      await globalHaltProblems(scenario, stub, workload, reference, result, readFileSync(tracePath, "utf8")),
      [],
      `the global halt\n${result.output}`,
    );
    assert.match(result.output, new RegExp(`halted \\(${CODE}\\) in ${scenario.db.databaseName}\\.siwenonces`));

    // Before the fix, clear-halt's probe meets the same group: nothing changes.
    const before = await writtenDigest(scenario);
    const refused = await scenario.run(clearHalt, { env });
    assertExit(refused, 4, "clear-halt before the fix");
    assert.match(refused.output, new RegExp(`cause-persists \\(${CODE}\\)`));
    assert.deepEqual(await storeState(scenario), { state: "HALTED", reason: CODE });
    assert.equal(await writtenDigest(scenario), before, "the refused clear-halt wrote nothing");

    // The contract fix: D1 first (the schema owner), then D2 (the registry).
    await applyFixDdl(scenario);
    const fixed = { ...env, SYNC_BRIDGE_E2E_CONTRACTS_DIR: writeFixedContracts(mkdtempSync(join(dir, "contracts-"))) };
    const pagesBefore = stub.events.filter((event) => event.kind === "page").length;
    const clearedRun = await scenario.run(clearHalt, { env: fixed });
    assertExit(clearedRun, 0, "clear-halt on preview after the fix");
    const cleared = stub.events.filter((event) => event.kind === "page").slice(pagesBefore);
    assert.deepEqual(
      cleared.map((event) => [event.page?.kind, event.page?.code]),
      [["halt-cleared", CODE]],
      "the clear pages halt-cleared",
    );

    // The poison group now applies: A's typed row keyed (string, hex), its raw.docs bytes the source's.
    // One event per batch, so the run stops right after group k+1, before the poison is deleted.
    const throughK1 = await scenario.run(["run"], { env: fixed, until: workload.afterPoison, batchSize: 1, timeoutMs: CHILD_TIMEOUT_MS });
    assertExit(throughK1, 0, "the run through group k+1");
    const poisonKey = new Uint8Array(BSON.serialize({ _id: SHARED_HEX }));
    const source = (await sourceAt(scenario.db, "siwenonces", workload.afterPoison)).get(Buffer.from(poisonKey).toString("hex"));
    assert.ok(source !== undefined, "the source held the poison at group k+1");
    await scenario.backend.read(async (sql) => {
      const typed = await sql.query<{ tag: number; nonce: string }>(
        "SELECT id__t AS tag, nonce FROM identity.siwenonces WHERE id = $1::text ORDER BY id__t",
        [SHARED_HEX],
      );
      assert.deepEqual(typed.rows.map((row) => [Number(row.tag), row.nonce]), [[2, POISON_NONCE], [7, "seed-2"]], "both A rows, apart");
      const raw = await sql.query<{ doc: Uint8Array }>("SELECT doc FROM raw.docs WHERE ns = $1::text AND id = $2::bytea", [
        `${scenario.db.databaseName}.siwenonces`,
        poisonKey,
      ]);
      assert.ok(Buffer.from(raw.rows[0]!.doc).equals(Buffer.from(source)), "the poison's raw.docs bytes are the source's at group k+1");
    });

    // To the end: both namespaces exact.
    const toEnd = await scenario.run(["run"], { env: fixed, until: workload.end, timeoutMs: CHILD_TIMEOUT_MS });
    assertExit(toEnd, 0, "the run to the end");
    const final = await assertOracle(scenario, reference, "after the fix", { final: workload.end, collections: COLLECTIONS });
    assert.ok(final.compared > 0);

    // No run printed the poison's or the seed's values, and the stub recorded none.
    assertValueFree(
      {
        "the halted run's output": result.output,
        "the refused clear-halt's output": refused.output,
        "the clear-halt's output": clearedRun.output,
        "the run through group k+1's output": throughK1.output,
        "the run to the end's output": toEnd.output,
        "the stub's log": stub.log.join("\n"),
        "the stub's records": JSON.stringify(stub.events),
      },
      [...stub.forbidden, SHARED_HEX, POISON_NONCE, ADDRESS],
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await scenario.close();
    await stub.close();
  }
});

e2eTest("control: without the halt (the fixed contract from the start) the global-halt checks fail", async (rs) => {
  const stub = await startHttpsStub({ windowMs: STUB_WINDOW_MS });
  const scenario = await openScenario(rs, "global_halt_control");
  const dir = mkdtempSync(join(tmpdir(), "sync-bridge-global-halt-"));
  try {
    await applyFixDdl(scenario);
    const env = { ...stub.childEnv(PING_INTERVAL_MS), SYNC_BRIDGE_E2E_CONTRACTS_DIR: writeFixedContracts(mkdtempSync(join(dir, "contracts-"))) };
    const tracePath = join(dir, "run.trace");
    writeFileSync(tracePath, "");
    const workload = await writeHaltWorkload(scenario.db);
    const result = await scenario.run(["run"], { env, trace: tracePath, until: workload.end, timeoutMs: CHILD_TIMEOUT_MS });
    const reference = await readReference(scenario.db, scenario.startAt, workload.tail);
    const problems = await globalHaltProblems(scenario, stub, workload, reference, result, readFileSync(tracePath, "utf8"));
    for (const expected of [
      "exit 0 (expected 4)",
      "store STREAMING (no reason)",
      "the checkpoint is not at group k-1",
      "B holds b-3, written from group k on",
      "A's seed row moved past group k-1",
      "0 halt pages for A of 0 halt pages",
      "the dead-man was not stopped before a halt mark",
    ]) {
      assert.ok(problems.includes(expected), `the control fails "${expected}"; it reported ${JSON.stringify(problems)}`);
    }
    // The fixed contract alone mirrors the whole workload exactly.
    await assertOracle(scenario, reference, "the control", { final: workload.end, collections: COLLECTIONS });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    await scenario.close();
    await stub.close();
  }
});
