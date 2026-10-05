// The flip planner and executor (#3016 V6b; plan sections 8 and 8.1), written
// once and run on two engines: PGlite in `npm test` (test/flip-plan.test.ts)
// and a real postgres:17 in the pg tier (test/pg/flip.pg.test.ts). Each test
// gets its own database and role names from `makeSql`, and closes them.
//
// A correct install is the forward store with one committed group that
// applied the barrier (so B1 reads lag 0), the reverse schema (RUNNING),
// V4's and V5's sync tables, the forward pause table, and capture for two
// synthetic namespaces: app.accounts with its child table, and app.notes. The
// grants start as the install's (every group Mongo-owned). No case switches
// roles: privileges are read with has_*_privilege. Every value is synthetic.

import assert from "node:assert/strict";
import { test } from "node:test";

import { BSON } from "mongodb";

import { validateEntry } from "../../../../scripts/check-migration-ledger.mjs";

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { createApplier } from "../../src/apply/applier.ts";
import { applyForwardPauseSchema, pauseForward } from "../../src/apply/ownership.ts";
import type { BridgeFoldResult } from "../../src/capture/fold.ts";
import { runFlip, type FlipInput, type FlipResult } from "../../src/flip/flip.ts";
import { applyFlipGrants, type GrantRoles } from "../../src/flip/grants.ts";
import { formatSteps } from "../../src/flip/plan.ts";
import { applyMirrorWritesSchema } from "../../src/reverse/echo/ledger.ts";
import { installEnqueueTriggers, type MirrorSpec } from "../../src/reverse/enqueue-trigger.ts";
import { applyReverseSchema } from "../../src/reverse/schema.ts";
import { applyStrayWritesSchema } from "../../src/reverse/stray/schema.ts";
import type { SqlClient, SqlQueryable } from "../../src/sql/client.ts";
import { applySyncSchema, createCheckpointStore } from "../../src/state/store.ts";
import { ct, groupOf, START, T0, testRegistry, tokenOf } from "./applier-suite.ts";
import { ACCOUNTS_DDL, ACCOUNTS_NS, ACCOUNTS_SPEC } from "./reverse-enqueue-suite.ts";

export interface FlipHarness {
  readonly sql: SqlClient;
  /**
   * Roles are cluster-wide, so the pg tier makes the names unique and drops
   * them in `close`. app is the app role; grants are the reverse path's
   * three roles.
   */
  readonly app: string;
  readonly grants: GrantRoles;
  close(): Promise<void>;
}
export type MakeFlipSql = () => Promise<FlipHarness>;

export const NOTES_NS = "gogocash.notes";
const NOTES_DDL = `CREATE TABLE app.notes (
  id text COLLATE "C" PRIMARY KEY,
  body text,
  _src_ts bigint
)`;
export const NOTES_SPEC: MirrorSpec = {
  ns: NOTES_NS,
  schema: "app",
  table: "notes",
  groups: [{ name: "all", columns: ["id", "body"] }],
};

const DB = "gogocash";
export const BARRIER_ID = "barrier-20261005T101500Z-3f9a0c12";
export const BARRIER_AT = ct(20, 3);
const ID_A = "65b0000000000000000000a1";
/** A digest of the right shape that no plan has. */
const WRONG_DIGEST = "0000000000000000";

/** The barrier's insert as the stream folds it: raw.docs is keyed by the BSON of {_id: <id>}. */
function barrierUpsert(): BridgeFoldResult {
  return {
    kind: "upsert",
    ns: `${DB}.sync_barrier`,
    documentKey: BSON.serialize({ _id: BARRIER_ID }),
    postImage: BSON.serialize({ _id: BARRIER_ID, at: new Date("2026-10-05T10:15:00.123Z") }),
  };
}

/** Another collection's write, so the checkpoint can move on. */
function widgetUpsert(n: number): BridgeFoldResult {
  return {
    kind: "upsert",
    ns: `${DB}.widgets`,
    documentKey: BSON.serialize({ _id: `w-${n}` }),
    postImage: BSON.serialize({ _id: `w-${n}`, n }),
  };
}

/** Commits forward group `n` (token n) at ct(20 + n): the barrier's for n = 1, a widget's after. */
export async function commitGroup(sql: SqlClient, n: number): Promise<void> {
  const applier = createApplier({ sql, registry: testRegistry() });
  await applier.apply(groupOf(n === 1 ? BARRIER_AT : ct(20 + n), n, [n === 1 ? barrierUpsert() : widgetUpsert(n)]));
}

// ---------------------------------------------------------------- helpers

async function withDb(makeSql: MakeFlipSql, fn: (h: FlipHarness) => Promise<void>): Promise<void> {
  const h = await makeSql();
  try {
    await fn(h);
  } finally {
    await h.close();
  }
}

/** The correct install: see the file comment. */
export async function prepareFlip(h: FlipHarness): Promise<void> {
  const { sql, grants } = h;
  await applySyncSchema(sql);
  await createCheckpointStore(sql).init({ startAt: START, t0: T0 });
  await commitGroup(sql, 1);
  await applyReverseSchema(sql);
  await applyMirrorWritesSchema(sql);
  await applyStrayWritesSchema(sql);
  await applyForwardPauseSchema(sql);
  for (const statement of ACCOUNTS_DDL) await sql.query(statement);
  await sql.query(NOTES_DDL);
  await installEnqueueTriggers(sql, ACCOUNTS_SPEC);
  await installEnqueueTriggers(sql, NOTES_SPEC);
  for (const role of [h.app, grants.forward, grants.reverse, grants.functionOwner]) {
    await sql.query(`CREATE ROLE ${quoteIdent(role)} NOLOGIN`);
  }
  await sql.query(`GRANT USAGE ON SCHEMA app TO ${quoteIdent(h.app)}`);
  await sql.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON app.accounts, app.accounts__links, app.notes TO ${quoteIdent(h.app)}`);
  await sql.transaction((tx) => applyFlipGrants(tx, [ACCOUNTS_SPEC, NOTES_SPEC], grants));
  await sql.query("INSERT INTO app.accounts (id, tier, email) VALUES ($1::text, 'gold', 'a@example.invalid')", [ID_A]);
}

/** A Route A flip of accounts' profile group (wave w4) on production. */
export function flipInput(h: FlipHarness, overrides: Partial<FlipInput> = {}): FlipInput {
  return {
    environment: "production",
    pgFingerprint: "0123456789abcdef",
    operator: "ops.synthetic",
    route: "A",
    scope: { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }] },
    specs: [ACCOUNTS_SPEC, NOTES_SPEC],
    appRoles: [h.app],
    dmlRole: null,
    barrier: { database: DB, id: BARRIER_ID, clusterTime: BARRIER_AT },
    barrierWait: { timeoutMs: 20_000, intervalMs: 50 },
    constraints: null,
    grantRoles: h.grants,
    ...overrides,
  };
}

/** Everything a flip may write, as one comparable text. */
export async function snapshot(sql: SqlQueryable): Promise<string> {
  const read = async (text: string) => (await sql.query<Record<string, unknown>>(text)).rows;
  const journal = (await read("SELECT to_regclass('sync.flip_journal') IS NOT NULL AS present"))[0]!.present === true;
  const parts = {
    ownership: await read(
      "SELECT ns, field_group, owner, encode(since_token, 'hex') AS token, since_lsn::text AS lsn FROM sync.ownership ORDER BY 1, 2",
    ),
    pause: await read("SELECT ns, field_group FROM sync.forward_pause ORDER BY 1, 2"),
    journal: journal ? await read("SELECT ns, field_group, scope FROM sync.flip_journal ORDER BY 1, 2") : "absent",
    tables: await read(
      `SELECT c.relname::text AS name, c.relacl::text AS acl FROM pg_catalog.pg_class c
        WHERE c.oid IN ('app.accounts'::regclass, 'app.accounts__links'::regclass, 'app.notes'::regclass) ORDER BY 1`,
    ),
    columns: await read(
      `SELECT a.attrelid::regclass::text AS rel, a.attname::text AS name, a.attacl::text AS acl FROM pg_catalog.pg_attribute a
        WHERE a.attrelid IN ('app.accounts'::regclass, 'app.accounts__links'::regclass, 'app.notes'::regclass)
          AND a.attacl IS NOT NULL ORDER BY 1, 2`,
    ),
    constraints: await read(
      "SELECT conname::text AS name FROM pg_catalog.pg_constraint WHERE conrelid = 'app.accounts'::regclass ORDER BY 1",
    ),
    outbox: await read("SELECT ns, doc_id, field_group FROM sync.mirror_outbox ORDER BY seq"),
  };
  return JSON.stringify(parts);
}

/** Each sync.ownership row as `ns group owner token-or-null`. */
async function ownersOf(sql: SqlQueryable): Promise<string[]> {
  const { rows } = await sql.query<{ line: string }>(
    `SELECT ns || ' ' || field_group || ' ' || owner || ' ' || coalesce(encode(since_token, 'hex'), 'null')
              || ' ' || (since_lsn IS NOT NULL)::text AS line
       FROM sync.ownership ORDER BY ns, field_group`,
  );
  return rows.map((row) => row.line);
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

async function columnPrivilege(sql: SqlQueryable, role: string, column: string, privilege: string): Promise<boolean> {
  const { rows } = await sql.query<{ ok: boolean }>(
    "SELECT has_column_privilege($1::text::name, 'app.accounts'::regclass, $2::text, $3::text) AS ok",
    [role, column, privilege],
  );
  return rows[0]!.ok;
}

/** The step statuses as `id STATUS`. */
const statuses = (result: FlipResult) => result.steps.map((step) => `${step.id} ${step.status}`);

/** A dry-run, then an apply confirming its digest. */
async function dryThenApply(h: FlipHarness, overrides: Partial<FlipInput> = {}): Promise<FlipResult> {
  const dry = await runFlip(h.sql, flipInput(h, overrides));
  assert.equal(dry.result, "dry-run", `dry-run refused: ${dry.code}`);
  return runFlip(h.sql, flipInput(h, overrides), { apply: true, confirmPlanDigest: dry.plan.digest });
}

// ------------------------------------------------------------------ suite

export function flipSuite(makeSql: MakeFlipSql, engine: string): void {
  // Generous timeouts: the machine running a tier may be heavily loaded.
  const it = (name: string, fn: (h: FlipHarness) => Promise<void>) =>
    test(`${engine}: ${name}`, { timeout: 150_000 }, () =>
      withDb(makeSql, async (h) => {
        await prepareFlip(h);
        await fn(h);
      }),
    );

  it("a dry-run writes nothing and prints a stable digest", async (h) => {
    const before = await snapshot(h.sql);
    const first = await runFlip(h.sql, flipInput(h));
    const second = await runFlip(h.sql, flipInput(h));
    assert.equal(first.result, "dry-run");
    assert.equal(first.code, null);
    assert.match(first.plan.digest, /^[0-9a-f]{16}$/);
    assert.equal(second.plan.digest, first.plan.digest);
    assert.equal(first.plan.stage, "fresh");
    assert.deepEqual(first.findings, []);
    assert.deepEqual(statuses(first), ["0 PENDING", "1 DONE", "2 TODO", "3 TODO", "4 TODO", "5 TODO", "5b SKIPPED", "6 PENDING", "7 PENDING"]);
    assert.equal(first.plan.facts.preflight, "ok");
    assert.equal(first.plan.facts.barrier_verdict, "lag-0");
    assert.equal(first.plan.facts.constraints, "skipped");
    assert.equal(first.ledgerDraft, null);
    const lines = formatSteps(first.steps);
    assert.equal(lines[1], "step 1 DONE (planner): barrier lag 0 (B1)");
    assert.match(lines[6]!, /^step 5b SKIPPED \(planner\): .*; #3026 provides no flip-time constraint DDL for this scope yet$/);
    assert.match(lines[0]!, /^step 0 PENDING \(founder via ops-run \(Gate 2\)\): .*#3042 S6/);
    assert.equal(await snapshot(h.sql), before, "nothing changed, and sync.flip_journal was not created");
    // A dry-run on preview has its own digest.
    const preview = await runFlip(h.sql, flipInput(h, { environment: "preview" }));
    assert.notEqual(preview.plan.digest, first.plan.digest);
  });

  it("an apply needs the live plan's digest on production; a stale or missing one is refused and writes nothing", async (h) => {
    const dry = await runFlip(h.sql, flipInput(h));
    const before = await snapshot(h.sql);
    const unconfirmed = await runFlip(h.sql, flipInput(h), { apply: true });
    assert.deepEqual([unconfirmed.result, unconfirmed.code], ["refused", "confirmation-required"]);
    const wrong = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: WRONG_DIGEST });
    assert.deepEqual([wrong.result, wrong.code], ["refused", "plan-digest-mismatch"]);
    // Live state moves after the dry-run: an earlier wave flips accounts' core group.
    await h.sql.query("INSERT INTO sync.ownership (ns, field_group, owner) VALUES ($1::text, 'core', 'pg')", [ACCOUNTS_NS]);
    const moved = await snapshot(h.sql);
    const stale = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.deepEqual([stale.result, stale.code], ["refused", "plan-digest-mismatch"]);
    assert.notEqual(stale.plan.digest, dry.plan.digest);
    assert.equal(await snapshot(h.sql), moved);
    assert.notEqual(moved, before);
    // Preview applies without a confirmation, but checks one when given.
    const previewWrong = await runFlip(h.sql, flipInput(h, { environment: "preview" }), {
      apply: true,
      confirmPlanDigest: WRONG_DIGEST,
    });
    assert.deepEqual([previewWrong.result, previewWrong.code], ["refused", "plan-digest-mismatch"]);
    assert.equal(await snapshot(h.sql), moved);
  });

  it("an apply flips ownership with T_switch, switches bridge_rw's grants and lifts the pause in one transaction", async (h) => {
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "email", "UPDATE"), true);
    const result = await dryThenApply(h);
    assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
    assert.deepEqual(statuses(result), ["0 PENDING", "1 DONE", "2 DONE", "3 DONE", "4 DONE", "5 DONE", "5b SKIPPED", "6 PENDING", "7 PENDING"]);
    // T_switch is the barrier's group, the last one committed before the pause.
    assert.equal(result.tSwitch?.seq, "1");
    assert.deepEqual(result.tSwitch?.clusterTime, BARRIER_AT);
    assert.match(result.tSwitch?.lsn ?? "", /^[0-9A-F]+\/[0-9A-F]+$/);
    assert.deepEqual(await ownersOf(h.sql), [`${ACCOUNTS_NS} profile pg ${hex(tokenOf(1))} true`]);
    const after = JSON.parse(await snapshot(h.sql));
    assert.deepEqual(after.pause, []);
    assert.deepEqual(after.journal, []);
    // bridge_rw no longer writes the profile group; it still writes core.
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "email", "UPDATE"), false);
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "tier", "UPDATE"), true);
    // A Postgres write to the group is now captured.
    await h.sql.query("UPDATE app.accounts SET email = 'b@example.invalid' WHERE id = $1::text", [ID_A]);
    assert.deepEqual(after.outbox, []);
    const { rows } = await h.sql.query<{ g: string }>("SELECT field_group AS g FROM sync.mirror_outbox");
    assert.deepEqual(rows.map((row) => row.g), ["profile"]);
    // The draft is the runbook's cutover-switch entry, value-free and accepted by the ledger checker.
    const draft = result.ledgerDraft ?? "";
    assert.deepEqual(validateEntry(draft), []);
    assert.match(draft, /^step_id: cutover-switch$/m);
    assert.match(draft, /^scope: w4$/m);
    assert.match(draft, new RegExp(`^plan_digest: ${result.plan.digest}$`, "m"));
    assert.match(draft, /^pre_counts: scope_pg_owned=0\/1, outbox=0$/m);
    assert.match(draft, /^post_counts: scope_pg_owned=1\/1, outbox=0$/m);
    assert.ok(!draft.includes("example.invalid") && !draft.includes(ID_A) && !draft.includes(hex(tokenOf(1))));
  });

  it("a re-apply of a committed flip is a no-op", async (h) => {
    assert.equal((await dryThenApply(h)).result, "applied");
    const before = await snapshot(h.sql);
    const again = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: WRONG_DIGEST });
    assert.equal(again.result, "already-applied");
    assert.equal(again.plan.stage, "applied");
    assert.deepEqual(statuses(again).slice(1, 6), ["1 DONE", "2 DONE", "3 DONE", "4 DONE", "5 DONE"]);
    assert.equal(again.ledgerDraft, null);
    assert.equal(await snapshot(h.sql), before);
  });

  it("a kill after the pause leaves T_switch journaled and the groups paused; the next run resumes with that T_switch under a new digest", async (h) => {
    const dry = await runFlip(h.sql, flipInput(h));
    await assert.rejects(
      runFlip(h.sql, flipInput(h), {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        hooks: {
          afterPause: () => {
            throw new Error("killed after the pause");
          },
        },
      }),
      /killed after the pause/,
    );
    const paused = JSON.parse(await snapshot(h.sql));
    assert.deepEqual(paused.pause, [{ ns: ACCOUNTS_NS, field_group: "profile" }]);
    assert.deepEqual(paused.journal, [{ ns: ACCOUNTS_NS, field_group: "profile", scope: "w4" }]);
    assert.deepEqual(paused.ownership, []);

    // The bridge commits another group meanwhile: the checkpoint moves past T_switch.
    await commitGroup(h.sql, 2);
    const resumed = await runFlip(h.sql, flipInput(h));
    assert.equal(resumed.plan.stage, "paused");
    assert.notEqual(resumed.plan.digest, dry.plan.digest);
    assert.match(String(resumed.plan.facts.t_switch), /^Timestamp\(\d+, 3\), checkpoint seq 1, LSN /);
    assert.deepEqual(statuses(resumed).slice(1, 6), ["1 DONE", "2 DONE", "3 DONE", "4 TODO", "5 TODO"]);
    const stale = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: dry.plan.digest });
    assert.deepEqual([stale.result, stale.code], ["refused", "plan-digest-mismatch"]);

    const applied = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: resumed.plan.digest });
    assert.equal(applied.result, "applied", `stopped: ${applied.code}`);
    assert.equal(applied.tSwitch?.seq, "1");
    assert.deepEqual(await ownersOf(h.sql), [`${ACCOUNTS_NS} profile pg ${hex(tokenOf(1))} true`], "the journaled T_switch, not the later checkpoint");
  });

  it("a kill inside step 5 before COMMIT rolls back ownership and grants together; the next run resumes from the pause", async (h) => {
    const dry = await runFlip(h.sql, flipInput(h));
    await assert.rejects(
      runFlip(h.sql, flipInput(h), {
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
    assert.deepEqual(await ownersOf(h.sql), []);
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "email", "UPDATE"), true, "the grant switch rolled back with ownership");
    const resumed = await runFlip(h.sql, flipInput(h));
    assert.equal(resumed.plan.stage, "paused");
    const applied = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: resumed.plan.digest });
    assert.equal(applied.result, "applied");
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "email", "UPDATE"), false);
  });

  it("a grant step 5 does not control stops it: ownership stays Mongo's and the run can resume once it is removed", async (h) => {
    // A column grant to PUBLIC that REVOKE ALL from the three roles cannot take back.
    await h.sql.query("GRANT UPDATE (email) ON app.accounts TO PUBLIC");
    const stopped = await dryThenApply(h);
    assert.deepEqual([stopped.result, stopped.code, stopped.detail], ["stopped", "grant-not-effective", "app.accounts"]);
    assert.deepEqual(statuses(stopped).slice(1, 6), ["1 DONE", "2 DONE", "3 DONE", "4 DONE", "5 TODO"]);
    assert.deepEqual(await ownersOf(h.sql), []);
    await h.sql.query("REVOKE UPDATE (email) ON app.accounts FROM PUBLIC");
    const resumed = await runFlip(h.sql, flipInput(h));
    assert.equal(resumed.plan.stage, "paused");
    const applied = await runFlip(h.sql, flipInput(h), { apply: true, confirmPlanDigest: resumed.plan.digest });
    assert.equal(applied.result, "applied");
  });

  it("states the planner did not leave are refused before any write", async (h) => {
    // A pause no flip journaled: its start is unknown.
    await pauseForward(h.sql, ACCOUNTS_NS, ["profile"]);
    let result = await runFlip(h.sql, flipInput(h));
    assert.deepEqual([result.result, result.code, result.plan.stage], ["refused", "paused-without-switch", null]);
    await h.sql.query("DELETE FROM sync.forward_pause");

    // Some of the scope's groups already flipped.
    await h.sql.query("INSERT INTO sync.ownership (ns, field_group, owner) VALUES ($1::text, 'profile', 'pg')", [ACCOUNTS_NS]);
    const two = { label: "w4", groups: [{ ns: ACCOUNTS_NS, group: "profile" }, { ns: ACCOUNTS_NS, group: "links" }] };
    result = await runFlip(h.sql, flipInput(h, { scope: two }), { apply: true });
    assert.deepEqual([result.result, result.code], ["refused", "ownership-half-flipped"]);
    await h.sql.query("DELETE FROM sync.ownership");

    // Another scope's flip is between its pause and its step 5.
    const notes = { label: "w2", groups: [{ ns: NOTES_NS, group: "all" }] };
    const dry = await runFlip(h.sql, flipInput(h, { scope: notes }));
    await assert.rejects(
      runFlip(h.sql, flipInput(h, { scope: notes }), {
        apply: true,
        confirmPlanDigest: dry.plan.digest,
        hooks: {
          afterPause: () => {
            throw new Error("killed");
          },
        },
      }),
    );
    const before = await snapshot(h.sql);
    result = await runFlip(h.sql, flipInput(h), { apply: true });
    assert.deepEqual([result.result, result.code], ["refused", "flip-in-flight-elsewhere"]);
    assert.equal(await snapshot(h.sql), before);
  });

  it("a barrier not at lag 0 refuses the plan with the preflight's finding", async (h) => {
    const result = await runFlip(h.sql, flipInput(h, { barrier: { database: DB, id: BARRIER_ID, clusterTime: ct(90) }, barrierWait: { timeoutMs: 300, intervalMs: 50 } }));
    assert.deepEqual([result.result, result.code], ["refused", "preflight"]);
    assert.deepEqual(
      result.findings.map((f) => [f.code, f.detail]),
      [["barrier-not-lag-0", "barrier-timeout"]],
    );
    assert.equal(result.plan.facts.barrier_verdict, "barrier-timeout");
  });

  it("route B grants the app role DML on every mirrored table in step 5, only after its fence canary", async (h) => {
    const all = {
      label: "all",
      groups: [
        ...ACCOUNTS_SPEC.groups.map((g) => ({ ns: ACCOUNTS_NS, group: g.name })),
        { ns: NOTES_NS, group: "all" },
      ],
    };
    const routeB = { route: "B" as const, scope: all, dmlRole: h.app };
    // The app role can already write: the canary fails and nothing is written.
    const before = await snapshot(h.sql);
    const open = await runFlip(h.sql, flipInput(h, routeB));
    assert.deepEqual([open.result, open.code], ["refused", "app-role-not-fenced"]);
    assert.match(String(open.plan.facts.dml), / open$/);
    assert.equal(await snapshot(h.sql), before);

    // A DML role that does not exist is the preflight's finding, not a failed read.
    const ghost = await runFlip(h.sql, flipInput(h, { ...routeB, dmlRole: "ghost_rw", appRoles: [h.app, "ghost_rw"] }));
    assert.deepEqual([ghost.result, ghost.code], ["refused", "preflight"]);
    assert.deepEqual(ghost.findings.map((f) => `${f.code} ${f.detail}`), ["app-role-unknown ghost_rw"]);

    await h.sql.query(`REVOKE ALL ON app.accounts, app.accounts__links, app.notes FROM ${quoteIdent(h.app)}`);
    const result = await dryThenApply(h, routeB);
    assert.equal(result.result, "applied", `stopped: ${result.code} ${result.detail}`);
    for (const table of ["app.accounts", "app.accounts__links", "app.notes"]) {
      const { rows } = await h.sql.query<{ ok: boolean; truncate: boolean }>(
        `SELECT has_table_privilege($1::text::name, $2::text::regclass, 'SELECT, INSERT, UPDATE, DELETE') AS ok,
                has_table_privilege($1::text::name, $2::text::regclass, 'TRUNCATE') AS truncate`,
        [h.app, table],
      );
      assert.deepEqual(rows[0], { ok: true, truncate: false }, table);
    }
    assert.equal((await ownersOf(h.sql)).length, 4);
    // Every group Postgres-owned: bridge_rw writes no column of accounts.
    assert.equal(await columnPrivilege(h.sql, h.grants.forward, "tier", "UPDATE"), false);
  });

  it("the flip-time constraints run inside step 5: a failing one stops the flip and rolls it back, and the fixed run adds them", async (h) => {
    const constraints = {
      statements: [
        "ALTER TABLE app.accounts ADD CONSTRAINT accounts_email_present CHECK (email IS NOT NULL) NOT VALID",
        "ALTER TABLE app.accounts VALIDATE CONSTRAINT accounts_email_present",
      ],
    };
    await h.sql.query("INSERT INTO app.accounts (id, tier) VALUES ('65b0000000000000000000b2', 'gold')");
    const stopped = await dryThenApply(h, { constraints });
    assert.deepEqual([stopped.result, stopped.code, stopped.detail], ["stopped", "constraint-failed", "23514"]);
    assert.deepEqual(await ownersOf(h.sql), []);
    assert.deepEqual(JSON.parse(await snapshot(h.sql)).constraints.map((c: { name: string }) => c.name).includes("accounts_email_present"), false);

    await h.sql.query("UPDATE app.accounts SET email = 'c@example.invalid' WHERE email IS NULL");
    const resumed = await runFlip(h.sql, flipInput(h, { constraints }));
    assert.equal(resumed.plan.stage, "paused");
    assert.equal(resumed.steps.find((s) => s.id === "5b")?.status, "TODO");
    const applied = await runFlip(h.sql, flipInput(h, { constraints }), { apply: true, confirmPlanDigest: resumed.plan.digest });
    assert.equal(applied.result, "applied");
    assert.equal(applied.steps.find((s) => s.id === "5b")?.status, "DONE");
    assert.ok(JSON.parse(await snapshot(h.sql)).constraints.some((c: { name: string }) => c.name === "accounts_email_present"));
    assert.match(applied.ledgerDraft ?? "", /2 flip-time constraint statements/);
  });
}
