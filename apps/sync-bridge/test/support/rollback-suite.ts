// The rollback planner and executor (#3016 V6c; plan section 8 rollback steps
// 1 to 9), written once and run on two engines: PGlite in `npm test`
// (test/flip-rollback.test.ts) and a real postgres:18 in the pg tier
// (test/pg/rollback.pg.test.ts). Each case starts from the flip suite's
// install (./flip-suite.ts) with accounts' profile group flipped to Postgres
// by the flip planner, and drains through the real consumer into the
// in-memory Mongo double (./reverse-consumer-suite.ts). No case switches
// roles: privileges are read with has_*_privilege. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { validateEntry } from "../../../../scripts/check-migration-ledger.mjs";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { runFlip } from "../../src/flip/flip.ts";
import { formatSteps } from "../../src/flip/plan.ts";
import { runRollback, type RollbackInput, type RollbackResult } from "../../src/flip/rollback.ts";
import { createReverseConsumer, type ReverseConsumer } from "../../src/reverse/consumer.ts";
import { markReverseHalted } from "../../src/reverse/state.ts";
import type { SqlQueryable } from "../../src/sql/client.ts";
import { checkpointOf } from "./applier-suite.ts";
import { commitGroup, flipInput, prepareFlip, snapshot, type FlipHarness, type MakeFlipSql } from "./flip-suite.ts";
import { accountsNamespace, memoryTarget, oid, type MemoryTarget } from "./reverse-consumer-suite.ts";
import { ACCOUNTS_NS } from "./reverse-enqueue-suite.ts";

const ID_A = "65b0000000000000000000a1";
const WRONG_DIGEST = "0000000000000000";

export interface Flipped {
  readonly h: FlipHarness;
  readonly target: MemoryTarget;
  readonly consumer: ReverseConsumer;
}

/** The rollback of accounts' profile group (wave w4) on production. */
export function rollbackInput(f: Flipped, overrides: Partial<RollbackInput> = {}): RollbackInput {
  return {
    environment: "production",
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A",
    scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    specs: flipInput(f.h).specs,
    appRoles: [f.h.app],
    fenceRoles: [f.h.app],
    consumer: f.consumer,
    maxBatches: 100,
    grantRoles: f.h.grants,
    ...overrides,
  };
}

export async function withFlipped(makeSql: MakeFlipSql, fn: (f: Flipped) => Promise<void>): Promise<void> {
  const h = await makeSql();
  try {
    await prepareFlip(h);
    const dry = await runFlip(h.sql, flipInput(h));
    const flipped = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.equal(flipped.result, "applied", `the flip stopped: ${flipped.code}`);
    // The bridge moves on after the flip.
    await commitGroup(h.sql, 2);
    const target = memoryTarget();
    target.seed(ACCOUNTS_NS, { _id: oid(ID_A), tier: "gold", email: "a@example.invalid" });
    const consumer = createReverseConsumer({ sql: h.sql, target, namespaces: [accountsNamespace()] });
    await fn({ h, target, consumer });
  } finally {
    await h.close();
  }
}

/** Each scoped ownership row as `group owner token-or-null lsn-set`. */
async function ownersOf(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ line: string }>(
    `SELECT field_group || ' ' || owner || ' ' || coalesce(encode(since_token, 'hex'), 'null') || ' ' || (since_lsn IS NOT NULL)::text AS line
       FROM sync.ownership ORDER BY ns, field_group`,
  );
  return rows.map((row) => row.line);
}

async function outboxGroups(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ g: string }>("SELECT doc_id || '/' || field_group AS g FROM sync.mirror_outbox ORDER BY seq");
  return rows.map((row) => row.g);
}

async function writes(sql: SqlQueryable, role: string, table: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(
    "SELECT has_table_privilege($1::text::name, $2::text::regclass, 'INSERT, UPDATE, DELETE, TRUNCATE') AS ok",
    [role, table],
  );
  return rows[0]!.ok;
}

async function emailUpdatable(sql: SqlQueryable, role: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(
    "SELECT has_column_privilege($1::text::name, 'app.accounts'::regclass, 'email', 'UPDATE') AS ok",
    [role],
  );
  return rows[0]!.ok;
}

const statuses = (result: RollbackResult) => result.steps.map((step) => `${step.id} ${step.status}`);
const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

export async function dryThenApply(f: Flipped, overrides: Partial<RollbackInput> = {}, hooks?: Parameters<typeof runRollback>[2]): Promise<RollbackResult> {
  const dry = await runRollback(f.h.sql, rollbackInput(f, overrides));
  assert.equal(dry.result, "dry-run", `dry-run refused: ${dry.code}`);
  return runRollback(f.h.sql, rollbackInput(f, overrides), { ...hooks, apply: true, confirmPlanDigest: dry.plan.digest });
}

// ------------------------------------------------------------------ suite

export function rollbackSuite(makeSql: MakeFlipSql, engine: string): void {
  // Generous timeouts: the machine running a tier may be heavily loaded.
  const it = (name: string, fn: (f: Flipped) => Promise<void>) =>
    test(`${engine}: ${name}`, { timeout: 150_000 }, () => withFlipped(makeSql, fn));

  it("a dry-run writes nothing, prints a stable digest that queued outbox rows do not change, and lists the external steps as PENDING with their owners", async (f) => {
    const before = await snapshot(f.h.sql);
    const first = await runRollback(f.h.sql, rollbackInput(f));
    assert.equal(first.result, "dry-run");
    assert.equal(first.plan.stage, "fresh");
    assert.deepEqual(statuses(first), ["1 TODO", "2 TODO", "3 TODO", "4 PENDING", "5 TODO", "6 PENDING", "7 PENDING", "8 PENDING", "9 PENDING"]);
    const owners = Object.fromEntries(first.steps.map((step) => [step.id, step.owner]));
    assert.deepEqual([owners["4"], owners["6"], owners["7"], owners["8"], owners["9"]], [
      "founder (Gate 2)",
      "founder via ops-run (Gate 2)",
      "founder (Gate 2)",
      "sync-bridge run (automatic)",
      "founder via sync-bridge erasure-replay (Gate 2)",
    ]);
    assert.match(
      formatSteps(first.steps)[8]!,
      /^step 9 PENDING \(founder via sync-bridge erasure-replay \(Gate 2\)\): replay the erasure ledger \(I9\); #3390/,
    );
    assert.match(formatSteps(first.steps)[5]!, /#3042 S6/);
    assert.equal(await snapshot(f.h.sql), before);

    // A Postgres write queues an outbox row: step 2 drains it, so the plan neither refuses nor changes.
    await f.h.sql.query("UPDATE app.accounts SET email = 'q@example.invalid' WHERE id = $1::text", [ID_A]);
    const second = await runRollback(f.h.sql, rollbackInput(f));
    assert.equal(second.result, "dry-run");
    assert.equal(second.plan.queued, 1);
    assert.equal(second.plan.digest, first.plan.digest);
  });

  it("an apply needs the live plan's digest on production; a stale or missing one is refused and writes nothing", async (f) => {
    const dry = await runRollback(f.h.sql, rollbackInput(f));
    const before = await snapshot(f.h.sql);
    const unconfirmed = await runRollback(f.h.sql, rollbackInput(f), { apply: true });
    assert.deepEqual([unconfirmed.result, unconfirmed.code], ["refused", "confirmation-required"]);
    const wrong = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: WRONG_DIGEST });
    assert.deepEqual([wrong.result, wrong.code], ["refused", "plan-digest-mismatch"]);
    assert.equal(await snapshot(f.h.sql), before);
    // The fence changes after the dry-run: the plan the founder read is stale.
    await f.h.sql.query(`REVOKE INSERT, UPDATE, DELETE ON app.accounts, app.accounts__links FROM ${quoteIdent(f.h.app)}`);
    const stale = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.deepEqual([stale.result, stale.code], ["refused", "plan-digest-mismatch"]);
    assert.equal(stale.plan.facts.fenced, true);
    assert.deepEqual((await ownersOf(f.h.sql)).map((line) => line.split(" ").slice(0, 2).join(" ")), ["profile pg"]);
  });

  it("an apply with writes queued fences Postgres, drains the outbox, records T_rb under the consumer lock, and moves ownership and grants back in one transaction", async (f) => {
    await f.h.sql.query("UPDATE app.accounts SET email = 'b@example.invalid' WHERE id = $1::text", [ID_A]);
    await f.h.sql.query("UPDATE app.accounts SET \"displayName\" = 'Synthetic' WHERE id = $1::text", [ID_A]);
    assert.deepEqual(await outboxGroups(f.h.sql), [`${ID_A}/profile`, `${ID_A}/profile`]);
    assert.equal(await emailUpdatable(f.h.sql, f.h.grants.forward), false);

    const result = await dryThenApply(f);
    assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
    assert.deepEqual(statuses(result), ["1 DONE", "2 DONE", "3 DONE", "4 PENDING", "5 DONE", "6 PENDING", "7 PENDING", "8 PENDING", "9 PENDING"]);
    // Step 1: the app role writes none of the scope's tables.
    assert.equal(await writes(f.h.sql, f.h.app, "app.accounts"), false);
    assert.equal(await writes(f.h.sql, f.h.app, "app.accounts__links"), false);
    assert.equal(result.terminated, 0);
    // Step 2: Mongo took Postgres's values, and the outbox is empty.
    assert.deepEqual(result.drained, { rows: 2, documents: 1, batches: 2 });
    assert.deepEqual(await outboxGroups(f.h.sql), []);
    const mongo = f.target.get(ACCOUNTS_NS, oid(ID_A));
    assert.deepEqual({ email: mongo?.email, displayName: mongo?.displayName }, { email: "b@example.invalid", displayName: "Synthetic" });
    // Steps 3 and 5: T_rb is the bridge's last committed group, now the group's since_token.
    const checkpoint = await checkpointOf(f.h.sql);
    assert.equal(result.tRb?.seq, String(checkpoint.last_seq));
    assert.deepEqual(await ownersOf(f.h.sql), [`profile mongo ${hex(checkpoint.resume_token!)} true`]);
    assert.equal(await emailUpdatable(f.h.sql, f.h.grants.forward), true, "bridge_rw writes the group again");
    assert.deepEqual(result.postFence, []);
    // The draft is the runbook's cutover-rollback entry, value-free and accepted by the ledger checker.
    const draft = result.ledgerDraft ?? "";
    assert.deepEqual(validateEntry(draft), []);
    assert.match(draft, /^step_id: cutover-rollback$/m);
    assert.match(draft, /^scope: w4$/m);
    assert.match(draft, /^pre_counts: scope_pg_owned=1\/1, drained_rows=2, sessions_terminated=0$/m);
    assert.match(draft, /^post_counts: scope_pg_owned=0\/1, post_fence_rows=0$/m);
    assert.ok(!draft.includes("example.invalid") && !draft.includes(ID_A) && !draft.includes(hex(checkpoint.resume_token!)));
  });

  it("a row that appears after the fence and the drain is kept in the outbox and reported", async (f) => {
    const result = await dryThenApply(f, {}, {
      hooks: {
        // The table owner is not fenced: its write is captured after the drain.
        afterDrain: async () => {
          await f.h.sql.query("UPDATE app.accounts SET email = 'late@example.invalid' WHERE id = $1::text", [ID_A]);
        },
      },
    });
    assert.equal(result.result, "applied", `stopped: ${result.code}`);
    assert.deepEqual(result.postFence, [{ ns: ACCOUNTS_NS, group: "profile", rows: 1 }]);
    assert.deepEqual(await outboxGroups(f.h.sql), [`${ID_A}/profile`], "kept as evidence, never dropped");
    assert.equal(f.target.get(ACCOUNTS_NS, oid(ID_A))?.email, "a@example.invalid", "and never mirrored");
    assert.match(result.ledgerDraft ?? "", /^post_counts: scope_pg_owned=0\/1, post_fence_rows=1$/m);
    assert.equal(result.steps.find((step) => step.id === "5")?.note, "1 post-fence outbox rows kept");
  });

  it("a re-apply after the commit is a no-op", async (f) => {
    assert.equal((await dryThenApply(f)).result, "applied");
    const before = await snapshot(f.h.sql);
    const again = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: WRONG_DIGEST });
    assert.equal(again.result, "already-applied");
    assert.deepEqual(statuses(again).filter((s) => !s.endsWith("PENDING")), ["1 DONE", "2 DONE", "3 DONE", "5 DONE"]);
    assert.equal(await snapshot(f.h.sql), before);
  });

  it("a kill after the fence leaves ownership with Postgres; the next plan shows the fence under a new digest and completes", async (f) => {
    const dry = await runRollback(f.h.sql, rollbackInput(f));
    assert.equal(dry.plan.facts.fenced, false);
    await assert.rejects(
      runRollback(f.h.sql, rollbackInput(f), {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        hooks: {
          afterFence: () => {
            throw new Error("killed after the fence");
          },
        },
      }),
      /killed after the fence/,
    );
    assert.equal(await writes(f.h.sql, f.h.app, "app.accounts"), false);
    assert.deepEqual((await ownersOf(f.h.sql)).map((line) => line.split(" ").slice(0, 2).join(" ")), ["profile pg"]);
    const again = await runRollback(f.h.sql, rollbackInput(f));
    assert.equal(again.plan.facts.fenced, true);
    assert.notEqual(again.plan.digest, dry.plan.digest);
    const stale = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.deepEqual([stale.result, stale.code], ["refused", "plan-digest-mismatch"]);
    const applied = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: again.plan.digest });
    assert.equal(applied.result, "applied");
  });

  it("a kill inside the step 3 and 5 transaction rolls ownership, T_rb and grants back together", async (f) => {
    const dry = await runRollback(f.h.sql, rollbackInput(f));
    await assert.rejects(
      runRollback(f.h.sql, rollbackInput(f), {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        hooks: {
          beforeCommit: () => {
            throw new Error("killed before COMMIT");
          },
        },
      }),
      /killed before COMMIT/,
    );
    assert.deepEqual((await ownersOf(f.h.sql)).map((line) => line.split(" ").slice(0, 2).join(" ")), ["profile pg"]);
    assert.equal(await emailUpdatable(f.h.sql, f.h.grants.forward), false);
    const again = await runRollback(f.h.sql, rollbackInput(f));
    const applied = await runRollback(f.h.sql, rollbackInput(f), { apply: true, confirmPlanDigest: again.plan.digest });
    assert.equal(applied.result, "applied");
  });

  it("a drain that fails or does not finish stops before T_rb, with ownership still Postgres's", async (f) => {
    const failing = { drain: () => Promise.reject(Object.assign(new Error("busy"), { code: "consumer-busy" })) };
    const failed = await dryThenApply(f, { consumer: failing });
    assert.deepEqual([failed.result, failed.code, failed.detail], ["stopped", "drain-failed", "consumer-busy"]);
    assert.deepEqual(statuses(failed).slice(0, 3), ["1 DONE", "2 TODO", "3 TODO"]);
    const unfinished = {
      drain: async () => ({ rows: 100, documents: 100, updated: 100, replaced: 0, upserted: 0, deleted: 0, deletedAbsent: 0, batches: 1, drained: false }),
    };
    const stopped = await dryThenApply(f, { consumer: unfinished });
    assert.deepEqual([stopped.result, stopped.code], ["stopped", "drain-incomplete"]);
    assert.deepEqual((await ownersOf(f.h.sql)).map((line) => line.split(" ").slice(0, 2).join(" ")), ["profile pg"]);
  });

  it("a fence a grant it does not control defeats is not effective: the REVOKE rolls back and nothing else runs", async (f) => {
    await f.h.sql.query("GRANT INSERT ON app.accounts TO PUBLIC");
    const result = await dryThenApply(f);
    assert.deepEqual([result.result, result.code, result.detail], ["stopped", "fence-not-effective", "app.accounts"]);
    assert.equal(result.terminated, null);
    assert.equal(await writes(f.h.sql, f.h.app, "app.accounts__links"), true, "the REVOKE rolled back");
  });

  it("states the planner cannot roll back are refused before any write", async (f) => {
    // A HALTED reverse mirror cannot drain.
    await markReverseHalted(f.h.sql, { code: "consumer-rejected", kind: "rejection", ns: ACCOUNTS_NS, detail: null });
    let result = await runRollback(f.h.sql, rollbackInput(f));
    assert.deepEqual([result.result, result.code], ["refused", "preflight"]);
    assert.deepEqual(result.findings.map((finding) => finding.code), ["consumer-halted"]);
    // A fence role that does not exist: a typo would leave the real one writing.
    result = await runRollback(f.h.sql, rollbackInput(f, { fenceRoles: [f.h.app, "ghost_rw"] }), { apply: true });
    assert.deepEqual([result.result, result.code], ["refused", "fence-role-unknown"]);
    // A group that was never flipped.
    const core = { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "core" }] };
    result = await runRollback(f.h.sql, rollbackInput(f, { scope: core }));
    assert.deepEqual([result.result, result.code], ["refused", "not-flipped"]);
    // Some of the scope's groups only.
    const both = { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }, { ns: ACCOUNTS_NS, group: "core" }] };
    result = await runRollback(f.h.sql, rollbackInput(f, { scope: both }), { apply: true });
    assert.deepEqual([result.result, result.code], ["refused", "ownership-half-flipped"]);
  });
}
