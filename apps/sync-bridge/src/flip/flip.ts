// The flip planner and executor (#3016 V6b; plan section 8 step 3 and the
// section 8.1 "Order at a flip", docs/migration/cutover-runbook.md T+45 and
// the Route A switch): one Route A wave, or every namespace for the Route B
// cutover, moved to Postgres ownership in the plan's order, digest-gated.
//
//   0. The Mongo G6 fence on the scope's collections: ops-run's step (#3042
//      S6), printed PENDING. A field-group flip cannot be role-fenced and
//      relies on the stray-write detector (plan section 8.2).
//   1. Barrier lag 0 (B1, ./barrier.ts): the barrier ops-run wrote is applied.
//   2. Record T_switch, the forward token and the LSN, and
//   3. pause forward apply for the scope's groups (F1, sync.forward_pause),
//      in one transaction holding the sync.checkpoint row lock, so T_switch is
//      exactly the last group that wrote the scope's groups: every later group
//      reads the pause. T_switch goes into sync.flip_journal, so a run killed
//      before step 5 resumes with it.
//   4. The preflight (V6a, ./preflight.ts), after the pause: capture installed
//      and ENABLE ALWAYS, no outbox row for a scoped namespace, ownership not
//      half-flipped, the forward store STREAMING and the consumer RUNNING, no
//      app role owning a capture object.
//   5. One transaction, under the checkpoint row lock again: the ownership
//      rows to pg with since_token and since_lsn (T_switch), bridge_rw's
//      column grants for the new ownership (V6d, ./grants.ts), for Route B the
//      app role's DML on every mirrored table after its fence canary (the role
//      must hold no write there before), the scope's plan section 4.1
//      flip-time constraints when #3026 supplies them (otherwise step 5b is
//      SKIPPED), and the pause and journal rows removed. A forward group then
//      withholds the groups by ownership alone.
//   6. Deploy, and 7. start the consumer (`reverse-run`): the founder's,
//      printed PENDING.
//
// Dry-run is the default and writes nothing: the state read, the barrier wait
// and the preflight are read-only. The plan's facts and digest come from live
// state (see ./plan.ts): the scope, the stage, the barrier, T_switch once
// recorded, the preflight verdict, the digest of the grant statements under
// the target ownership, the Route B grant and its canary, the constraint
// statements' digest, and the role that will apply it (current_user). An
// apply recomputes the plan, needs its digest confirmed on production, and
// refuses one that is not the live plan's. A confirmed plan then re-checks
// what it relies on inside step 5 (checkpoint STREAMING, the journal, the
// outbox, ownership still Mongo, the grant digest unchanged) and stops,
// rolling step 5 back, when any moved.
//
// A kill mid-plan leaves one of three states, which the next run reads:
// nothing written (stage fresh); T_switch journaled and the groups paused
// (stage paused: the run resumes at step 4 with the journaled T_switch, under
// a new digest, since the founder approved a fresh plan); or the flip
// committed (stage applied: a re-apply writes nothing). Anything else, such
// as a pause with no journal row, a journal for another scope, or some
// groups flipped, is refused. The re-apply of a committed flip is a no-op.
//
// Where flips run and their privileged Postgres credential is founder item
// 3016-FD-EXEC: this module takes a SqlClient and never reads an environment
// variable or a credential; the CLI wiring is a follow-up (README). The role
// needs ownership of the mirrored tables (GRANT and REVOKE), SELECT and the
// row lock on sync.checkpoint, SELECT on sync.checkpoint_history, raw.docs
// and sync.mirror_outbox, INSERT and UPDATE on sync.ownership, INSERT and
// DELETE on sync.forward_pause, and sync.flip_journal (created on the first
// apply, which needs CREATE on sync). Nothing here prints a value, a document
// id, a resume token or a connection string.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { formatAppliedAt } from "../ledger-draft.ts";
import { SqlError, type SqlClient, type SqlQueryable } from "../sql/client.ts";
import { int64ToTs } from "../state/store.ts";
import { BarrierError, waitForBarrier, type Barrier, type BarrierWaitOptions } from "./barrier.ts";
import { applyFlipGrants, GrantSpecError, MANIFEST_ROLES, type GrantRoles } from "./grants.ts";
import {
  checkBase,
  checkConfirmation,
  checkRole,
  CODE_SHAPE,
  confirmationRefusal,
  findingLine,
  formatPoint,
  formatTs,
  grantsDigestOf,
  groupNames,
  IN_SCOPE,
  knownRoles,
  lockForwardPoint,
  PlanError,
  planDigestOf,
  readOwnership,
  relationExists,
  renderLedgerDraft,
  scopeArrays,
  shaped,
  statementsDigest,
  StepStop,
  SWITCH_STEP_ID,
  tablesOf,
  withOwners,
  writableTable,
  type CheckedScope,
  type ForwardPoint,
  type PlanBase,
  type PlanFacts,
  type PlanStep,
} from "./plan.ts";
import { flipPreflight, type BarrierVerdict, type FlipPreflightFinding } from "./preflight.ts";

/** The scope's plan section 4.1 flip-time constraint DDL, as #3026 supplies it per wave. */
export interface FlipConstraints {
  /** One ALTER TABLE statement per entry, run in order inside step 5. */
  readonly statements: readonly string[];
}

export interface FlipInput extends PlanBase {
  /** The roles the preflight checks own no capture object (./preflight.ts); Route B's DML role among them. */
  readonly appRoles: readonly string[];
  /** Route B: the app role granted DML on every mirrored table in step 5; null on Route A. */
  readonly dmlRole: string | null;
  /** The barrier ops-run's sync-barrier step wrote and printed (B1). */
  readonly barrier: Barrier;
  readonly barrierWait: BarrierWaitOptions;
  /** #3026's flip-time constraints for the scope, or null (step 5b SKIPPED). */
  readonly constraints: FlipConstraints | null;
  /** The reverse path's roles; packages/db/roles/roles.sql's names by default. */
  readonly grantRoles?: GrantRoles;
}

/** Test seams. A hook's throw stops the run where it is, as a kill would. */
export interface FlipHooks {
  /** After the T_switch and pause transaction committed. */
  readonly afterPause?: () => Promise<void> | void;
  /** Inside step 5's transaction, after its last statement, before COMMIT. */
  readonly beforeCommit?: (tx: SqlQueryable) => Promise<void> | void;
}

export interface FlipRunOptions {
  /** False (the default) is a dry-run: nothing is written. */
  readonly apply?: boolean;
  /** The plan_digest the founder approved; production needs it to apply. */
  readonly confirmPlanDigest?: string;
  readonly hooks?: FlipHooks;
  /** The clock for the ledger draft's applied_at; real time by default. */
  readonly now?: () => Date;
}

/** fresh: nothing written. paused: T_switch journaled and the groups paused. applied: the flip committed. */
export type FlipStage = "fresh" | "paused" | "applied";

export interface FlipPlan {
  readonly digest: string;
  readonly facts: PlanFacts;
  /** null when the state is one the planner refuses. */
  readonly stage: FlipStage | null;
  /** Why the plan cannot be applied (a value-free code), or null. */
  readonly refusal: string | null;
  readonly findings: readonly FlipPreflightFinding[];
  readonly steps: readonly PlanStep[];
  /** T_switch once journaled (stage paused). */
  readonly tSwitch: ForwardPoint | null;
}

export interface FlipResult {
  readonly plan: FlipPlan;
  readonly result: "dry-run" | "applied" | "already-applied" | "refused" | "stopped";
  /** The refusal or stop code; null otherwise. */
  readonly code: string | null;
  readonly detail: string | null;
  /** The plan's findings, or step 4's when the run stopped there. */
  readonly findings: readonly FlipPreflightFinding[];
  readonly steps: readonly PlanStep[];
  readonly tSwitch: ForwardPoint | null;
  /** After an apply: the cutover-switch draft to save and sign. */
  readonly ledgerDraft: string | null;
}

/** The planner's own table: T_switch per scoped group while a flip is between steps 3 and 5. */
const JOURNAL_STATEMENTS: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS sync.flip_journal (
  ns text COLLATE "C" NOT NULL,
  field_group text COLLATE "C" NOT NULL,
  scope text NOT NULL CHECK (scope ~ '^(all|w[1-7])$'),
  switch_token bytea NOT NULL,
  switch_lsn pg_lsn NOT NULL,
  switch_seq bigint NOT NULL,
  switch_ct bigint NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (ns, field_group)
)`,
  "REVOKE ALL ON sync.flip_journal FROM PUBLIC",
];

/** A constraint statement as plan section 4.1 writes them: ALTER TABLE, never a cascading or nulling FK. */
const CONSTRAINT_STATEMENT = /^ALTER TABLE \S/;
const CASCADE = /\bON\s+(DELETE|UPDATE)\s+(CASCADE|SET\s+NULL|SET\s+DEFAULT)\b/i;

const key = (ns: string, group: string) => `${ns}\u0000${group}`;

interface CheckedFlip {
  readonly scope: CheckedScope;
  readonly roles: GrantRoles;
  readonly dmlRole: string | null;
  /** Route B: every mirrored table, the DML grant's targets. */
  readonly dmlTables: readonly { readonly relation: string; readonly name: string }[];
}

/** Refuses an input whose plan would be ambiguous or unsafe, before any query. */
function checkFlipInput(input: FlipInput): CheckedFlip {
  const scope = checkBase(input);
  if (!Array.isArray(input.appRoles) || input.appRoles.length === 0) throw new PlanError("roles", "app roles");
  for (const role of input.appRoles) checkRole(role, "app role");
  let dmlRole: string | null = null;
  if (input.route === "B") {
    dmlRole = checkRole(input.dmlRole, "dml role");
    if (!input.appRoles.includes(dmlRole)) throw new PlanError("roles", "dml role not among the app roles");
  } else if (input.dmlRole !== null) {
    throw new PlanError("roles", "dml role on route A");
  }
  if (typeof input.barrier !== "object" || input.barrier === null) throw new PlanError("barrier");
  if (typeof input.barrierWait !== "object" || input.barrierWait === null) throw new PlanError("barrier", "wait");
  const { constraints } = input;
  if (constraints !== null) {
    const statements = constraints?.statements;
    if (!Array.isArray(statements) || statements.length === 0) throw new PlanError("constraints", "none");
    for (const statement of statements) {
      if (
        typeof statement !== "string" ||
        !CONSTRAINT_STATEMENT.test(statement) ||
        CASCADE.test(statement) ||
        statement.includes(";")
      ) {
        throw new PlanError("constraints", "statement shape");
      }
    }
  }
  return {
    scope,
    roles: input.grantRoles ?? MANIFEST_ROLES,
    dmlRole,
    dmlTables: dmlRole === null ? [] : [...scope.specs.values()].flatMap(tablesOf),
  };
}

/** The DML statement Route B's step 5 runs. */
const dmlStatement = (checked: CheckedFlip): string =>
  `GRANT SELECT, INSERT, UPDATE, DELETE ON ${checked.dmlTables.map((t) => t.relation).join(", ")} TO ${quoteIdent(checked.dmlRole!)}`;

interface FlipState {
  readonly executor: string;
  readonly stage: FlipStage | null;
  readonly refusal: string | null;
  readonly tSwitch: ForwardPoint | null;
  readonly grants: string;
  /** Route B: the first mirrored table the DML role may already write, or null. */
  readonly dmlOpen: string | null;
}

/** Reads, in one REPEATABLE READ, READ ONLY transaction, where the scope's flip stands. */
async function readState(sql: SqlClient, input: FlipInput, checked: CheckedFlip): Promise<FlipState> {
  const { scope } = checked;
  return sql.transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await tx.query("SET LOCAL lock_timeout = '5s'");
    const executor = (await tx.query<{ name: string }>("SELECT current_user::text AS name")).rows[0]!.name;
    const ownership = (await relationExists(tx, "sync.ownership")) ? await readOwnership(tx) : [];
    const grants = await grantsDigestOf(tx, input.specs, withOwners(ownership, scope, "pg"), checked.roles);
    // An unknown DML role is the preflight's app-role-unknown, not a failed read.
    const dmlOpen =
      checked.dmlRole === null || !(await knownRoles(tx, [checked.dmlRole])).has(checked.dmlRole)
        ? null
        : await writableTable(tx, checked.dmlRole, checked.dmlTables);
    const inScope = new Set(scope.groups.map((g) => key(g.ns, g.group)));
    const base = { executor, grants, dmlOpen, tSwitch: null };

    const pgOwned = scope.groups.filter(
      (g) => ownership.find((row) => row.ns === g.ns && row.fieldGroup === g.group)?.owner === "pg",
    ).length;
    let journal: readonly { ns: string; field_group: string; scope: string; seq: string; ct: bigint; lsn: string }[] = [];
    if (await relationExists(tx, "sync.flip_journal")) {
      journal = (
        await tx.query<{ ns: string; field_group: string; scope: string; seq: string; ct: bigint; lsn: string }>(
          `SELECT ns, field_group, scope, switch_seq::text AS seq, switch_ct AS ct, switch_lsn::text AS lsn
             FROM sync.flip_journal ORDER BY ns, field_group`,
        )
      ).rows;
    }
    const journaled = journal.filter((row) => inScope.has(key(row.ns, row.field_group)));
    if (journaled.length < journal.length) return { ...base, stage: null, refusal: "flip-in-flight-elsewhere" };
    if (pgOwned === scope.groups.length) {
      return journaled.length === 0
        ? { ...base, stage: "applied", refusal: null }
        : { ...base, stage: null, refusal: "flip-state-inconsistent" };
    }
    if (pgOwned > 0) return { ...base, stage: null, refusal: "ownership-half-flipped" };

    if (!(await relationExists(tx, "sync.forward_pause"))) return { ...base, stage: null, refusal: "forward-pause-missing" };
    const { rows: pausedRows } = await tx.query<{ ns: string; field_group: string }>(
      `SELECT p.ns, p.field_group FROM sync.forward_pause p WHERE ${IN_SCOPE("p")}`,
      scopeArrays(scope),
    );
    if (journaled.length === 0) {
      return pausedRows.length === 0
        ? { ...base, stage: "fresh", refusal: null }
        : { ...base, stage: null, refusal: "paused-without-switch" };
    }
    const first = journaled[0]!;
    const whole =
      journaled.length === scope.groups.length &&
      pausedRows.length === scope.groups.length &&
      journaled.every((row) => row.scope === scope.label && row.seq === first.seq && row.lsn === first.lsn);
    if (!whole) return { ...base, stage: null, refusal: "flip-state-inconsistent" };
    const tSwitch = { seq: first.seq, clusterTime: int64ToTs(BigInt(first.ct)), lsn: first.lsn };
    return { ...base, stage: "paused", refusal: null, tSwitch };
  });
}

/** The barrier's verdict: lag 0, or its code. Read-only and bounded (./barrier.ts). */
async function barrierVerdict(sql: SqlClient, input: FlipInput): Promise<BarrierVerdict> {
  try {
    await waitForBarrier(sql, input.barrier, input.barrierWait);
    return { ok: true };
  } catch (error) {
    if (error instanceof BarrierError) return { ok: false, code: error.code };
    throw error;
  }
}

function flipSteps(input: FlipInput, done: ReadonlySet<string>, notes: Readonly<Record<string, string>> = {}): PlanStep[] {
  const step = (id: string, what: string): PlanStep => ({
    id,
    what,
    owner: "planner",
    status: done.has(id) ? "DONE" : "TODO",
    note: notes[id] ?? null,
  });
  const routeB = input.route === "B";
  const constraints = input.constraints;
  return [
    {
      id: "0",
      what: "the Mongo G6 fence on the scope's collections, checked by negative probes, before step 1",
      owner: "founder via ops-run (Gate 2)",
      status: "PENDING",
      note: "the ops-run fence step is not built (#3042 S6); a field-group flip cannot be role-fenced and relies on the stray-write detector (plan section 8.2)",
    },
    step("1", "barrier lag 0 (B1)"),
    step("2", "record T_switch, the forward token and the LSN"),
    step("3", "pause forward apply for the scope's groups (F1), in the T_switch transaction"),
    step("4", "the preflight (V6a): capture installed and ENABLE ALWAYS, the outbox empty for the scope"),
    step(
      "5",
      routeB
        ? "one transaction: ownership to pg with since_token and since_lsn, bridge_rw's column grants (V6d), and the app role's DML after its fence canary"
        : "one transaction: ownership to pg with since_token and since_lsn, and bridge_rw's column grants (V6d)",
    ),
    constraints === null
      ? {
          id: "5b",
          what: "the scope's plan section 4.1 flip-time constraints, in the step 5 transaction",
          owner: "planner",
          status: "SKIPPED",
          note: "#3026 provides no flip-time constraint DDL for this scope yet",
        }
      : {
          ...step("5b", "the scope's plan section 4.1 flip-time constraints, in the step 5 transaction"),
          status: done.has("5") ? "DONE" : "TODO",
          note: `${constraints.statements.length} statements`,
        },
    {
      id: "6",
      what: "deploy",
      owner: "founder (Gate 2)",
      status: "PENDING",
      note: routeB
        ? "cutover-postgres-deploy: stage DB_BACKEND=postgres and deploy the api with maintenance on"
        : "the wave's routes, its side-effect and R2-deleting jobs (plan section 9.3), and its Postgres TTL purges with a canary",
    },
    {
      id: "7",
      what: "start the reverse-mirror consumer",
      owner: "founder (Gate 2)",
      status: "PENDING",
      note: "reverse-run, command lands in #3016 W1",
    },
  ];
}

/** Builds the plan from live state: the state read, then, unless the flip is committed, the barrier and the preflight. */
async function planFlip(sql: SqlClient, input: FlipInput, checked: CheckedFlip): Promise<FlipPlan> {
  const { scope } = checked;
  const state = await readState(sql, input, checked);
  let verdict: BarrierVerdict | null = null;
  let findings: readonly FlipPreflightFinding[] = [];
  let refusal = state.refusal;
  if (state.stage === "fresh" || state.stage === "paused") {
    verdict = await barrierVerdict(sql, input);
    const preflight = await flipPreflight(sql, {
      specs: input.specs,
      scope: { to: "pg", groups: scope.groups },
      appRoles: input.appRoles,
      barrier: verdict,
    });
    findings = preflight.findings;
    if (refusal === null && !preflight.ok) refusal = "preflight";
    if (refusal === null && state.grants.startsWith("refused ")) refusal = "grants-refused";
    if (refusal === null && state.dmlOpen !== null) refusal = "app-role-not-fenced";
  }
  const { barrier } = input;
  const barrierText =
    shaped(barrier.database, /^[A-Za-z0-9_-]{1,63}$/) !== null && shaped(barrier.id, /^barrier-\d{8}T\d{6}Z-[0-9a-f]{8}$/) !== null
      ? `${barrier.database} ${barrier.id} ${formatTs(barrier.clusterTime)}`
      : "invalid";
  const facts: PlanFacts = {
    step: SWITCH_STEP_ID,
    version: "1",
    environment: input.environment,
    pg: input.pgFingerprint,
    executor: state.executor,
    route: input.route,
    scope: scope.label,
    groups: groupNames(scope),
    to: "pg",
    stage: state.stage ?? "refused",
    barrier: barrierText,
    barrier_verdict: verdict === null ? "not-run" : verdict.ok ? "lag-0" : (shaped(verdict.code, CODE_SHAPE) ?? "failed"),
    t_switch: state.tSwitch === null ? null : formatPoint(state.tSwitch),
    preflight: verdict === null ? "not-run" : findings.length === 0 ? "ok" : findings.map(findingLine),
    grants: state.grants,
    dml:
      checked.dmlRole === null
        ? "none"
        : `${checked.dmlRole} ${statementsDigest([dmlStatement(checked)])} ${state.dmlOpen === null ? "fenced" : "open"}`,
    constraints: input.constraints === null ? "skipped" : statementsDigest(input.constraints.statements),
    refusal,
  };
  const done = new Set<string>();
  if (verdict?.ok === true) done.add("1");
  if (state.stage === "paused") done.add("2").add("3");
  if (state.stage === "applied") for (const id of ["1", "2", "3", "4", "5"]) done.add(id);
  const notes: Record<string, string> = {};
  if (state.tSwitch !== null) notes["2"] = `T_switch ${formatPoint(state.tSwitch)}`;
  if (verdict !== null && !verdict.ok) notes["1"] = `not lag 0 (${shaped(verdict.code, CODE_SHAPE) ?? "failed"})`;
  return {
    digest: planDigestOf(facts),
    facts,
    stage: state.stage,
    refusal,
    findings,
    steps: flipSteps(input, done, notes),
    tSwitch: state.tSwitch,
  };
}

/** Creates sync.flip_journal when it is missing, so a role without CREATE on sync runs once it exists. */
async function ensureJournal(sql: SqlClient): Promise<void> {
  if (await relationExists(sql, "sync.flip_journal")) return;
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    for (const statement of JOURNAL_STATEMENTS) await tx.query(statement);
  });
}

/** Steps 2 and 3: T_switch journaled and the scope's groups paused, under the checkpoint row lock. */
async function recordAndPause(sql: SqlClient, scope: CheckedScope): Promise<ForwardPoint> {
  return sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    const locked = await lockForwardPoint(tx);
    const [nsList, groupList] = scopeArrays(scope);
    await tx.query(
      `INSERT INTO sync.flip_journal (ns, field_group, scope, switch_token, switch_lsn, switch_seq, switch_ct)
       SELECT u.ns, u.g, $3::text, $4::bytea, $5::text::pg_lsn, $6::bigint, $7::bigint
         FROM unnest($1::text[], $2::text[]) AS u(ns, g)`,
      [nsList, groupList, scope.label, locked.token, locked.point.lsn, BigInt(locked.point.seq), locked.clusterTime],
    );
    await tx.query(
      `INSERT INTO sync.forward_pause (ns, field_group)
       SELECT u.ns, u.g FROM unnest($1::text[], $2::text[]) AS u(ns, g) ON CONFLICT DO NOTHING`,
      [nsList, groupList],
    );
    return locked.point;
  });
}

/** Step 5, in one transaction; a StepStop rolls it back. */
async function flipTransaction(
  sql: SqlClient,
  input: FlipInput,
  checked: CheckedFlip,
  plan: FlipPlan,
  hooks: FlipHooks | undefined,
): Promise<void> {
  const { scope, roles } = checked;
  const arrays = scopeArrays(scope);
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    const checkpoint = (await tx.query<{ state: string }>("SELECT state FROM sync.checkpoint WHERE id = 1 FOR UPDATE")).rows[0];
    if (checkpoint === undefined) throw new StepStop("checkpoint-missing");
    if (checkpoint.state !== "STREAMING") throw new StepStop("checkpoint-not-streaming", shaped(checkpoint.state, CODE_SHAPE));
    const journal = await tx.query<{ n: bigint }>(
      `SELECT count(*) AS n FROM sync.flip_journal j WHERE j.scope = $3::text AND ${IN_SCOPE("j")}`,
      [...arrays, scope.label],
    );
    if (Number(journal.rows[0]?.n ?? 0) !== scope.groups.length) throw new StepStop("journal-mismatch");
    const queued = await tx.query<{ queued: boolean }>(
      "SELECT EXISTS (SELECT 1 FROM sync.mirror_outbox WHERE ns = ANY ($1::text[])) AS queued",
      [scope.namespaces],
    );
    if (queued.rows[0]?.queued === true) throw new StepStop("outbox-not-empty");

    const flipped = await tx.query<{ ns: string }>(
      `INSERT INTO sync.ownership (ns, field_group, owner, since_token, since_lsn)
       SELECT j.ns, j.field_group, 'pg', j.switch_token, j.switch_lsn FROM sync.flip_journal j WHERE ${IN_SCOPE("j")}
       ON CONFLICT (ns, field_group) DO UPDATE
         SET owner = 'pg', since_token = EXCLUDED.since_token, since_lsn = EXCLUDED.since_lsn
         WHERE sync.ownership.owner = 'mongo'
       RETURNING ns`,
      arrays,
    );
    if (flipped.rows.length !== scope.groups.length) throw new StepStop("ownership-changed");

    if ((await grantsDigestOf(tx, input.specs, await readOwnership(tx), roles)) !== plan.facts.grants) {
      throw new StepStop("plan-changed", "grants");
    }
    try {
      await applyFlipGrants(tx, input.specs, roles);
    } catch (error) {
      if (error instanceof GrantSpecError) throw new StepStop(error.code, error.message.slice(error.code.length + 1) || null);
      throw error;
    }

    if (checked.dmlRole !== null) {
      // The fence canary: before its grant the app role writes none of them.
      const open = await writableTable(tx, checked.dmlRole, checked.dmlTables);
      if (open !== null) throw new StepStop("app-role-not-fenced", open);
      await tx.query(dmlStatement(checked));
    }

    for (const statement of input.constraints?.statements ?? []) {
      try {
        await tx.query(statement);
      } catch (error) {
        if (error instanceof SqlError) throw new StepStop("constraint-failed", error.sqlState);
        throw error;
      }
    }

    await tx.query(`DELETE FROM sync.forward_pause p WHERE ${IN_SCOPE("p")}`, arrays);
    await tx.query(`DELETE FROM sync.flip_journal j WHERE ${IN_SCOPE("j")}`, arrays);
    await hooks?.beforeCommit?.(tx);
  });
}

function draftOf(input: FlipInput, checked: CheckedFlip, digest: string, tSwitch: ForwardPoint, appliedAt: string): string {
  const { scope } = checked;
  const n = scope.groups.length;
  const extras = [
    checked.dmlRole === null ? null : "the app role's DML grant after its fence canary",
    input.constraints === null ? null : `${input.constraints.statements.length} flip-time constraint statements`,
  ].filter((part) => part !== null);
  const also = extras.length === 0 ? "" : ` and ${extras.join(" and ")}`;
  const skipped = input.constraints === null ? " The flip-time constraints were SKIPPED: #3026 provides none for this scope yet." : "";
  return renderLedgerDraft({
    stepId: SWITCH_STEP_ID,
    environment: input.environment,
    scope: scope.label,
    planDigest: digest,
    operator: input.operator,
    preCounts: `scope_pg_owned=0/${n}, outbox=0`,
    postCounts: `scope_pg_owned=${n}/${n}, outbox=0`,
    appliedAt,
    summary:
      `sync-bridge flip on ${input.environment} moved scope ${scope.label} (${n} field groups in ${scope.namespaces.length} namespaces) ` +
      `to Postgres ownership in one transaction with bridge_rw's column grants${also}, after the preflight passed with forward apply paused. ` +
      `T_switch was ${formatPoint(tSwitch)}.${skipped} The deploy (step 6) and the consumer start (step 7) are the founder's.`,
  });
}

/**
 * Plans the flip of `input.scope` from live state and, with `apply`, carries
 * it out (see the file comment). Returns the plan and what happened: a
 * dry-run, an apply with its ledger draft, a committed flip found again
 * (already-applied, nothing written), a refusal before any write, or a stop
 * after a write (the state the next run resumes from). Throws PlanError for
 * an input refused before any query, and a SqlError or a hook's throw as is.
 */
export async function runFlip(sql: SqlClient, input: FlipInput, options: FlipRunOptions = {}): Promise<FlipResult> {
  const checked = checkFlipInput(input);
  checkConfirmation(options.confirmPlanDigest);
  const plan = await planFlip(sql, input, checked);
  const result = (
    kind: FlipResult["result"],
    rest: Partial<Omit<FlipResult, "plan" | "result">> = {},
  ): FlipResult => ({
    plan,
    result: kind,
    code: null,
    detail: null,
    findings: plan.findings,
    steps: plan.steps,
    tSwitch: plan.tSwitch,
    ledgerDraft: null,
    ...rest,
  });
  if (plan.refusal !== null) return result("refused", { code: plan.refusal });
  if (plan.stage === "applied") return result("already-applied");
  if (options.apply !== true) return result("dry-run");
  const refusal = confirmationRefusal(input.environment, plan.digest, options.confirmPlanDigest);
  if (refusal !== null) return result("refused", { code: refusal });

  const done = new Set(["1"]);
  let tSwitch = plan.tSwitch;
  if (tSwitch !== null) done.add("2").add("3");
  const notes = (): Record<string, string> => (tSwitch === null ? {} : { "2": `T_switch ${formatPoint(tSwitch)}` });
  try {
    if (plan.stage === "fresh") {
      await ensureJournal(sql);
      tSwitch = await recordAndPause(sql, checked.scope);
      done.add("2").add("3");
      await options.hooks?.afterPause?.();
    }
    const preflight = await flipPreflight(sql, {
      specs: input.specs,
      scope: { to: "pg", groups: checked.scope.groups },
      appRoles: input.appRoles,
      barrier: { ok: true },
    });
    if (!preflight.ok) {
      return result("stopped", { code: "preflight", findings: preflight.findings, steps: flipSteps(input, done, notes()), tSwitch });
    }
    done.add("4");
    await flipTransaction(sql, input, checked, plan, options.hooks);
    done.add("5");
  } catch (error) {
    if (!(error instanceof StepStop)) throw error;
    return result("stopped", { code: error.code, detail: error.detail, steps: flipSteps(input, done, notes()), tSwitch });
  }
  const appliedAt = formatAppliedAt((options.now ?? (() => new Date()))());
  const point = tSwitch!;
  return result("applied", {
    steps: flipSteps(input, done, notes()),
    tSwitch: point,
    ledgerDraft: draftOf(input, checked, options.confirmPlanDigest ?? plan.digest, point, appliedAt),
  });
}
