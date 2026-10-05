import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";

import { BSON, Timestamp } from "mongodb";

import { CommandRefusedError, classifyCommand, createCommandGuard } from "../src/commands.ts";
import type { DrillEvidenceSource } from "../src/g4.ts";
import { EXIT, createRegistry, main, type Deps } from "../src/main.ts";
import { registry } from "../src/steps/index.ts";
import { SYNC_BARRIER_ID_PATTERN, createSyncBarrierStep, syncBarrier } from "../src/steps/sync-barrier.ts";
import type { CheckStep, CommandDocument, CommandReply, DatabaseName, OpsDb, RegisteredStep, Step, StepContext } from "../src/types.ts";

const ledgerCheck = (await import(new URL("../../../scripts/check-migration-ledger.mjs", import.meta.url).href)) as {
  validateEntry(text: string): string[];
};

const NOW = new Date("2026-10-04T10:15:00.123Z");
const DAY = 24 * 60 * 60 * 1000;
/** The _id the fixed step below writes: the UTC second of NOW and its random part. */
const ID = "barrier-20261004T101500Z-3f9a0c12";
const OP_TIME = { t: 1_791_108_901, i: 7 };
/** Stands in for the $clusterTime signature key id of a real reply; it must never be printed. */
const KEY_ID_CANARY = 7_349_221_904;
const SECRET = "s3cr3t-barrier";
const URI = `mongodb://ops_barrier_user:${SECRET}@mongo-a.internal:27017/gogocash?replicaSet=rs0&authSource=admin`;

// Spelled out here rather than read from commands.ts, so a widened guard
// cannot quietly widen what these tests accept as a write.
const WRITES = new Set(["insert", "update", "delete", "collMod", "replSetResizeOplog", "setClusterParameter"]);

const APPLY = ["--apply", "--operator", "kunanon", "--environment", "preview"];
const DRY = ["--environment", "preview"];

interface Sent {
  database: DatabaseName;
  name: string;
  doc: CommandDocument;
}

interface FakeOptions {
  /** Whether sync_barrier exists; true by default. */
  exists?: boolean;
  /** Whether hello names a replica set; true by default. */
  replicaSet?: boolean;
  /** Replaces listCollections' firstBatch. */
  listed?: Array<Record<string, unknown>>;
  /** Replaces the insert reply. */
  insertReply?: () => CommandReply;
}

/**
 * A fake server that answers the three commands the step may send. Sent
 * commands are recorded after the guard main() builds, so they are the wire
 * copies the guard classified.
 */
function barrierMongo(options: FakeOptions = {}) {
  const sent: Sent[] = [];
  const inserted: Array<Record<string, unknown>> = [];
  let exists = options.exists ?? true;
  const inner: OpsDb = {
    async command(database, doc) {
      const name = Object.keys(doc)[0] ?? "";
      sent.push({ database, name, doc });
      switch (name) {
        case "hello":
          return { ok: 1, isWritablePrimary: true, ...(options.replicaSet === false ? {} : { setName: "rs0" }) };
        case "listCollections":
          return {
            ok: 1,
            cursor: {
              id: 0,
              ns: "gogocash.$cmd.listCollections",
              firstBatch: options.listed ?? (exists ? [{ name: "sync_barrier", type: "collection" }] : []),
            },
          };
        case "insert": {
          inserted.push(...(doc.documents as Array<Record<string, unknown>>));
          exists = true;
          const operationTime = new Timestamp(OP_TIME);
          return (
            options.insertReply?.() ?? {
              n: 1,
              ok: 1,
              operationTime,
              $clusterTime: { clusterTime: operationTime, signature: { keyId: KEY_ID_CANARY } },
            }
          );
        }
        default:
          throw new Error(`fake has no handler for ${name}`);
      }
    },
  };
  return {
    inner,
    sent,
    inserted,
    writes: () => sent.filter((entry) => WRITES.has(entry.name)),
    setExists(value: boolean) {
      exists = value;
    },
  };
}

type BarrierMongo = ReturnType<typeof barrierMongo>;

/** The step with a fixed clock and random part, so its _id is ID. */
const fixedStep = () => createSyncBarrierStep({ now: () => NOW, randomHex: () => "3f9a0c12" });

const PASS_TWO_DAYS_AGO: DrillEvidenceSource = {
  newestScheduledPass: async () => ({ runId: "drill-run-41", finishedAt: new Date(NOW.getTime() - 2 * DAY) }),
};

async function run(argv: string[], mongo: BarrierMongo, options: { g4?: DrillEvidenceSource; steps?: RegisteredStep[] } = {}) {
  let stdout = "";
  let stderr = "";
  const deps: Deps = {
    connect: async () => ({ command: (database, doc) => mongo.inner.command(database, doc), close: async () => undefined }),
    g4: options.g4 ?? PASS_TWO_DAYS_AGO,
    now: () => NOW,
    env: { OPS_RUN_MONGO_URI: URI },
    steps: createRegistry(options.steps ?? [fixedStep()]),
    stdout: { write: (chunk: string) => (stdout += chunk) },
    stderr: { write: (chunk: string) => (stderr += chunk) },
    stdin: Readable.from([]),
  };
  const code = await main(argv, deps);
  return { code, stdout, stderr };
}

function digestOf(stdout: string): string {
  const match = /^plan_digest: ([0-9a-f]{16})$/m.exec(stdout);
  assert.ok(match, `no plan_digest line in:\n${stdout}`);
  return match[1]!;
}

function assertValueFree(output: string) {
  assert.ok(!output.includes(SECRET), "output must never contain the password");
  assert.doesNotMatch(output, /mongodb:\/\/|ops_barrier_user|authSource/, "output must never contain the connection string");
  assert.ok(!output.includes(String(KEY_ID_CANARY)), "output must never contain the $clusterTime signature");
}

/** The insert the step sends, as the guard must allow it. */
function barrierInsert(overrides: Record<string, unknown> = {}): CommandDocument {
  return { insert: "sync_barrier", documents: [{ _id: ID, at: NOW }], ordered: true, writeConcern: { w: "majority" }, ...overrides };
}

// ---------------------------------------------------------------- the guard

test("sync-barrier guard: insert is a write only into the target's sync_barrier, one {_id, at} document", () => {
  assert.equal(classifyCommand("target", barrierInsert()).kind, "write");
  assert.equal(classifyCommand("target", { insert: "sync_barrier", documents: [{ _id: ID, at: NOW }] }).kind, "write");

  const refused: Array<[string, DatabaseName, CommandDocument]> = [
    ["another collection", "target", barrierInsert({ insert: "users" })],
    ["a system collection", "target", barrierInsert({ insert: "system.sync_barrier" })],
    ["the admin database", "admin", barrierInsert()],
    ["no document", "target", barrierInsert({ documents: [] })],
    ["two documents", "target", barrierInsert({ documents: [{ _id: ID, at: NOW }, { _id: "barrier-20261004T101500Z-00000000", at: NOW }] })],
    ["documents that are not an array", "target", barrierInsert({ documents: { _id: ID, at: NOW } })],
    ["an extra field", "target", barrierInsert({ documents: [{ _id: ID, at: NOW, note: "x" }] })],
    ["no at", "target", barrierInsert({ documents: [{ _id: ID }] })],
    ["an at that is not a date", "target", barrierInsert({ documents: [{ _id: ID, at: "2026-10-04" }] })],
    ["a numeric _id", "target", barrierInsert({ documents: [{ _id: 42, at: NOW }] })],
    ["a 24-hex _id", "target", barrierInsert({ documents: [{ _id: "0123456789abcdef01234567", at: NOW }] })],
    ["an _id of another shape", "target", barrierInsert({ documents: [{ _id: "barrier-x", at: NOW }] })],
    ["another option", "target", barrierInsert({ bypassDocumentValidation: true })],
  ];
  for (const [what, database, doc] of refused) {
    assert.equal(classifyCommand(database, doc).kind, "forbidden", what);
  }
});

test("sync-barrier guard: the insert is refused outside the apply phase, sent in it, and a refusal never echoes the document", async () => {
  const mongo = barrierMongo();
  const guard = createCommandGuard(mongo.inner);
  await assert.rejects(guard.db.command("target", barrierInsert()), CommandRefusedError);
  assert.deepEqual(mongo.sent, []);

  guard.setPhase("apply");
  await guard.db.command("target", barrierInsert());
  assert.deepEqual(guard.sent, { reads: 0, writes: 1 });
  await assert.rejects(
    guard.db.command("target", barrierInsert({ insert: "users" })),
    (error: unknown) => error instanceof CommandRefusedError && error.command === "insert" && !error.message.includes(ID),
  );
  assert.equal(mongo.sent.length, 1);
});

// ---------------------------------------------------------------- the step

test("sync-barrier: plan sends hello and one authorized-only listCollections for sync_barrier, and nothing else", async () => {
  const mongo = barrierMongo();
  const guard = createCommandGuard(mongo.inner);
  const ctx: StepContext = { db: guard.db, database: "gogocash", mode: "dry-run" };
  const plan = await fixedStep().plan(ctx);
  assert.deepEqual(plan, {
    ns: "gogocash.sync_barrier",
    collection_exists: true,
    replica_set: true,
    barrier_insert: { documents: 1, fields: ["_id", "at"], write_concern: "majority" },
  });
  assert.deepEqual(
    mongo.sent.map(({ database, name }) => [database, name]),
    [
      ["target", "hello"],
      ["target", "listCollections"],
    ],
  );
  // ops_barrier holds insert on sync_barrier and nothing else: these two
  // commands are the only reads it may send (authorizedCollections lists the
  // collections it holds a privilege on; hello needs none).
  const listing = { listCollections: 1, filter: { name: "sync_barrier" }, nameOnly: true, authorizedCollections: true };
  assert.equal(Buffer.compare(BSON.serialize(mongo.sent[1]!.doc), BSON.serialize(listing)), 0);
  assert.deepEqual(guard.sent, { reads: 2, writes: 0 });

  const missing = await fixedStep().plan({ ...ctx, db: createCommandGuard(barrierMongo({ exists: false }).inner).db });
  assert.equal(missing.collection_exists, false);
  const standalone = await fixedStep().plan({ ...ctx, db: createCommandGuard(barrierMongo({ replicaSet: false }).inner).db });
  assert.equal(standalone.replica_set, false);
  // A view named sync_barrier is not the collection: an insert into it fails,
  // and the bridge mirrors no view. Apply refuses it as CollectionMissing.
  const view = await fixedStep().plan({
    ...ctx,
    db: createCommandGuard(barrierMongo({ listed: [{ name: "sync_barrier", type: "view" }] }).inner).db,
  });
  assert.equal(view.collection_exists, false);
});

test("sync-barrier: the step is in the real registry, is not flagged irreversible and takes no dump", () => {
  const step = registry.get("sync-barrier") as Step | undefined;
  assert.equal(step, syncBarrier);
  assert.equal(step?.version, 1);
  assert.equal(step?.requiresPreApplyDump, undefined);
  assert.equal(step?.preApplyDump, undefined);
  assert.deepEqual(step?.counts({} as never), {});
});

test("sync-barrier: the _id is barrier-<UTC second>-<8 hex>, matches the guard's shape, and differs per apply", async () => {
  assert.match(ID, SYNC_BARRIER_ID_PATTERN);
  assert.doesNotMatch("0123456789abcdef01234567", SYNC_BARRIER_ID_PATTERN);

  const mongo = barrierMongo();
  const guard = createCommandGuard(mongo.inner);
  const ctx: StepContext = { db: guard.db, database: "gogocash", mode: "apply" };
  const ids: unknown[] = [];
  for (let n = 0; n < 2; n += 1) {
    const plan = await syncBarrier.plan(ctx);
    guard.setPhase("apply");
    await syncBarrier.apply(ctx, plan);
    guard.setPhase("read");
    ids.push(mongo.inserted.at(-1)?._id);
  }
  for (const id of ids) assert.match(String(id), SYNC_BARRIER_ID_PATTERN);
  assert.notEqual(ids[0], ids[1]);

  // A random part of the wrong shape halts before the insert is sent.
  const bad = createSyncBarrierStep({ now: () => NOW, randomHex: () => "XYZ" });
  const before = mongo.writes().length;
  const plan = await bad.plan(ctx);
  guard.setPhase("apply");
  await assert.rejects(bad.apply(ctx, plan));
  guard.setPhase("read");
  assert.equal(mongo.writes().length, before);
});

// ---------------------------------------------------------------- through main()

test("main: a sync-barrier dry-run prints the plan, counts none and a digest, and sends no write", async () => {
  const mongo = barrierMongo();
  const { code, stdout, stderr } = await run(["sync-barrier", ...DRY], mongo);
  assert.equal(code, EXIT.OK, stderr);
  assert.match(stdout, /^ops-run sync-barrier v1 \(dry-run\)$/m);
  assert.match(stdout, /^target: mongo-a\.internal:27017\/gogocash$/m);
  assert.match(stdout, /"ns": "gogocash\.sync_barrier"/);
  assert.match(stdout, /"collection_exists": true/);
  assert.match(stdout, /^counts: none$/m);
  assert.match(stdout, /^dry-run: no write command was sent \(2 read commands\)\.$/m);
  assert.doesNotMatch(stdout, /^applied: /m);
  assert.deepEqual(mongo.writes(), []);
  assertValueFree(stdout + stderr);
});

test("main: a confirmed sync-barrier apply inserts one {_id, at} with majority write concern, prints the _id and operationTime, and drafts an accepted ledger entry", async () => {
  const mongo = barrierMongo();
  const digest = digestOf((await run(["sync-barrier", ...DRY], mongo)).stdout);
  const { code, stdout, stderr } = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digest], mongo);
  assert.equal(code, EXIT.OK, stderr);

  assert.deepEqual(
    mongo.writes().map(({ database, name }) => [database, name]),
    [["target", "insert"]],
  );
  assert.deepEqual(mongo.writes()[0]!.doc, barrierInsert());
  assert.deepEqual(mongo.inserted, [{ _id: ID, at: NOW }]);
  assert.match(stdout, /^apply: sent 1 write commands\.$/m);

  // The facts follow verify, so a barrier that failed verify is never handed on.
  const lines = stdout.split("\n");
  const verify = lines.indexOf("verify: PASS");
  const id = lines.indexOf(`applied: barrier_id ${ID}`);
  const time = lines.indexOf(`applied: operation_time Timestamp(${OP_TIME.t}, ${OP_TIME.i})`);
  assert.ok(verify >= 0 && id > verify && time > id, stdout);

  const draft = stdout.slice(stdout.indexOf("---\n"));
  assert.match(draft, /^step_id: sync-barrier$/m);
  assert.match(draft, /^pre_counts: none$/m);
  assert.match(draft, /^post_counts: \{"barrier_documents_inserted":1\}$/m);
  assert.match(draft, /^applied_at: 2026-10-04T10:15:01Z$/m);
  assert.deepEqual(ledgerCheck.validateEntry(draft), []);
  assertValueFree(stdout + stderr);
});

test("main: a stale sync-barrier digest exits 3, and an apply without a fresh G4 PASS exits 4, all with zero writes", async () => {
  const mongo = barrierMongo({ exists: false });
  const stale = digestOf((await run(["sync-barrier", ...DRY], mongo)).stdout);
  mongo.setExists(true);
  const mismatch = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", stale], mongo);
  assert.equal(mismatch.code, EXIT.DIGEST_MISMATCH, mismatch.stderr);
  assert.notEqual(digestOf(mismatch.stdout), stale);

  const none: DrillEvidenceSource = { newestScheduledPass: async () => null };
  const old: DrillEvidenceSource = {
    newestScheduledPass: async () => ({ runId: "drill-run-40", finishedAt: new Date(NOW.getTime() - 8 * DAY) }),
  };
  for (const g4 of [none, old]) {
    // The G4 run id is a digest input, so the dry-run reads the same evidence.
    const digest = digestOf((await run(["sync-barrier", ...DRY], mongo, { g4 })).stdout);
    const refused = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digest], mongo, { g4 });
    assert.equal(refused.code, EXIT.G4_REFUSED, refused.stderr);
    assert.match(refused.stderr, /Refusing to apply: G4 needs a scheduled restore-drill PASS no older than 7 days/);
  }
  assert.deepEqual(mongo.writes(), []);
  assert.deepEqual(mongo.inserted, []);
});

test("main: sync-barrier refuses before any write when sync_barrier does not exist or the target is not a replica set", async () => {
  const cases: Array<[FakeOptions, RegExp]> = [
    [{ exists: false }, /apply failed after 0 write commands: SyncBarrierRefusal \(CollectionMissing\)/],
    [{ replicaSet: false }, /apply failed after 0 write commands: SyncBarrierRefusal \(NotReplicaSet\)/],
  ];
  for (const [options, reason] of cases) {
    const mongo = barrierMongo(options);
    const digest = digestOf((await run(["sync-barrier", ...DRY], mongo)).stdout);
    const result = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digest], mongo);
    assert.equal(result.code, EXIT.UNEXPECTED, result.stderr);
    assert.match(result.stderr, reason);
    // Nothing was written, so there is no apply time to record, and the run
    // is not told the target may be partly changed or to file a FAIL entry.
    assert.doesNotMatch(result.stderr, /applied_at/);
    assert.match(result.stderr, /\. Nothing was written, so the target is unchanged\.$/m);
    assert.doesNotMatch(result.stderr, /partly changed|ledger as FAIL/);
    assert.deepEqual(mongo.writes(), []);
    assert.deepEqual(mongo.inserted, []);
  }
});

test("main: a barrier insert with a write error or a write concern error halts after the write, with codes only", async () => {
  const cases: Array<[CommandReply, RegExp]> = [
    [
      { n: 0, ok: 1, writeErrors: [{ index: 0, code: 11000, errmsg: `E11000 duplicate key error dup key: { _id: "${ID}" }` }] },
      /apply failed after 1 write commands: SyncBarrierWriteError \(Code11000\)/,
    ],
    [
      { n: 1, ok: 1, writeConcernError: { code: 64, codeName: "WriteConcernFailed", errmsg: `waiting for replication timed out for ${ID}` } },
      /apply failed after 1 write commands: SyncBarrierWriteConcernError \(WriteConcernFailed\)/,
    ],
  ];
  for (const [reply, reason] of cases) {
    const mongo = barrierMongo({ insertReply: () => reply });
    const digest = digestOf((await run(["sync-barrier", ...DRY], mongo)).stdout);
    const { code, stdout, stderr } = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digest], mongo);
    assert.equal(code, EXIT.UNEXPECTED, stderr);
    assert.match(stderr, reason);
    assert.match(stderr, /^ops-run: applied_at: 2026-10-04T10:15:01Z \(record it in this run's FAIL ledger entry/m);
    assert.ok(!(stdout + stderr).includes(ID), "neither the _id nor the server's message is printed");
    assert.doesNotMatch(stdout, /^applied: /m);
  }
});

test("main: a barrier insert that inserted nothing or carries no operationTime fails verify (exit 5) and prints no barrier", async () => {
  const cases: Array<[CommandReply, RegExp]> = [
    [{ n: 0, ok: 1, operationTime: new Timestamp(OP_TIME) }, /the barrier insert reported 0 documents inserted, not 1/],
    [{ n: 1, ok: 1 }, /the barrier insert reply carried no operationTime/],
  ];
  for (const [reply, reason] of cases) {
    const mongo = barrierMongo({ insertReply: () => reply });
    const digest = digestOf((await run(["sync-barrier", ...DRY], mongo)).stdout);
    const { code, stdout, stderr } = await run(["sync-barrier", ...APPLY, "--confirm-plan-digest", digest], mongo);
    assert.equal(code, EXIT.VERIFY_FAILED, stderr);
    assert.match(stderr, reason);
    assert.match(stderr, /record this run in the ledger as FAIL/);
    assert.doesNotMatch(stdout, /^applied: /m);
  }
});

// ---------------------------------------------------------------- appliedFacts in main()

/** A step whose only write is one update, with `facts` as its appliedFacts. */
function factStep(facts: Record<string, string>): Step<{ n: number }> {
  return {
    id: "fact-step",
    version: 1,
    summary: "Reports facts after apply (test double)",
    plan: async () => ({ n: 1 }),
    apply: async (ctx) => {
      await ctx.db.command("target", { update: "widgets", updates: [{ q: {}, u: { $set: { touched: true } } }] });
    },
    verify: async () => ({ ok: true, reasons: [] }),
    counts: () => ({}),
    appliedFacts: () => facts,
  };
}

/** A fake that also answers update, for factStep. */
function updateMongo(): BarrierMongo {
  const mongo = barrierMongo();
  const inner = mongo.inner;
  return {
    ...mongo,
    inner: {
      command: async (database, doc) => {
        if (Object.keys(doc)[0] === "update") {
          mongo.sent.push({ database, name: "update", doc });
          return { ok: 1, n: 0 };
        }
        return inner.command(database, doc);
      },
    },
  };
}

test("main: appliedFacts print after verify, and a fact whose key or value could carry a value is refused, never printed", async () => {
  const ok = await (async () => {
    const mongo = updateMongo();
    const steps = [factStep({ barrier_id: ID, operation_time: "Timestamp(1, 2)" })];
    const digest = digestOf((await run(["fact-step", ...DRY], mongo, { steps })).stdout);
    return run(["fact-step", ...APPLY, "--confirm-plan-digest", digest], mongo, { steps });
  })();
  assert.equal(ok.code, EXIT.OK, ok.stderr);
  assert.match(ok.stdout, new RegExp(`^applied: barrier_id ${ID}\\napplied: operation_time Timestamp\\(1, 2\\)$`, "m"));

  const refused: Array<[string, Record<string, string>, string]> = [
    ["an email", { contact: "someone@example.com" }, "someone@example.com"],
    ["a URI", { source: "mongodb://host/db" }, "mongodb://host/db"],
    ["a 24-hex id", { document: "0123456789abcdef01234567" }, "0123456789abcdef01234567"],
    ["an internal hostname", { host: "mongo.railway.internal" }, "mongo.railway.internal"],
    ["a key that is not lower snake case", { "Barrier-Id": "x" }, "Barrier-Id"],
    ["an empty value", { barrier_id: "" }, "barrier_id"],
    ["a multi-line value", { barrier_id: "a\nb" }, "barrier_id"],
  ];
  for (const [what, facts, leaked] of refused) {
    const mongo = updateMongo();
    const steps = [factStep(facts)];
    const digest = digestOf((await run(["fact-step", ...DRY], mongo, { steps })).stdout);
    const { code, stdout, stderr } = await run(["fact-step", ...APPLY, "--confirm-plan-digest", digest], mongo, { steps });
    assert.equal(code, EXIT.UNEXPECTED, `${what}: ${stderr}`);
    assert.match(stderr, /applied facts failed after 1 write commands: AppliedFactsError/, what);
    assert.match(stderr, /^ops-run: applied_at: /m, what);
    assert.ok(!(stdout + stderr).includes(leaked), `${what} was printed`);
    assert.doesNotMatch(stdout, /^applied: /m, what);
  }
});

test("registry: appliedFacts must be a function, and a read-only check may not define it", () => {
  assert.throws(() => createRegistry([{ ...factStep({}), appliedFacts: 5 } as unknown as Step]), /appliedFacts must be a function/);
  const check: CheckStep = {
    kind: "check",
    id: "fact-check",
    version: 1,
    summary: "A check (test double)",
    plan: async () => ({}),
    evaluate: () => ({ ok: true, reasons: [], notes: [] }),
    counts: () => ({}),
  };
  assert.throws(() => createRegistry([{ ...check, appliedFacts: () => ({}) } as unknown as CheckStep]), /must not define appliedFacts/);
});
