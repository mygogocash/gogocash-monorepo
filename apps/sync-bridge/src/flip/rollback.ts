// The rollback planner and executor (#3016 V6c; plan section 8 rollback steps
// 1 to 9, the inverse of the section 8.1 flip order; ADR-0002's
// reconciliation; docs/migration/cutover-runbook.md section 12): one scope
// moved back from Postgres to Mongo ownership, digest-gated. Steps executed
// in Postgres:
//
//   1. Fence Postgres: REVOKE the fence roles' INSERT, UPDATE, DELETE and
//      TRUNCATE on every table of the scope's namespaces, checked effective
//      (a grant through PUBLIC, a group or another grantor fails the step and
//      rolls the REVOKE back), then pg_terminate_backend on their sessions,
//      waiting up to 5 s for each to exit.
//   2. Drain the outbox with the consumer's drain (../reverse/consumer.ts),
//      to a batch that reads no row, then re-run the preflight.
//   3. Record T_rb after the last mirror write and stop the consumer, and
//   5. move the ownership rows back to mongo with since_token = T_rb and
//      since_lsn, and restore bridge_rw's column grants (V6d), in ONE
//      transaction: it takes the consumer's lock (LOCK TABLE
//      sync.mirror_consumer IN EXCLUSIVE MODE, so no batch runs from T_rb to
//      the commit) and the sync.checkpoint row lock (so T_rb is exactly the
//      bridge's last committed group, the token forward ownership can place:
//      ../apply/ownership.ts withholds the scope until that group and applies
//      every later event). The triggers stay enabled (ADR-0002, "Rollback
//      step 3"): an outbox row for the scope still queued here was written
//      after the fence, and it is kept as evidence and reported, never
//      dropped. A consumer that later meets it fails closed and halts, which
//      pages; removing it is a ledgered decision, not the planner's. The
//      scope's forward pause rows, if any, are removed in the same
//      transaction: with Mongo the owner again a pause would withhold the
//      groups for good.
//
// Printed with their owner and what they wait on (PENDING): 4, the Postgres
// TTL purges off, before the apply (none is built yet); 6, the Mongo unfence
// and its canary (ops-run, #3042 S6); 7, routes and jobs back by the freeze
// manifest (plan section 9.3); 8, forward CDC resuming at T_rb, which forward
// ownership does by itself while the bridge streams inside both G5 windows,
// and otherwise the per-group re-seed (src/reseed/, plan §7.3);
// 9, the erasure-ledger replay (I9), owned by #3390 (src/erasure/replay.ts).
//
// Dry-run is the default and writes nothing. The plan's facts and digest come
// from live state (./plan.ts): the scope, the stage, the fence roles and
// whether they are already fenced, the preflight verdict, the digest of the
// grant statements under the restored ownership, the forward pause rows and
// the applying role. The outbox count is printed but kept out of the digest
// and out of the refusals, since step 2 drains it. Production needs the
// digest confirmed, and a stale one is refused. A re-apply after the commit
// writes nothing (already-applied). A run killed after step 1 or 2 leaves
// ownership with Postgres and the fence in place: the next plan shows the
// fence (a new digest) and repeats both steps, which are idempotent. A kill
// inside the step 3 and 5 transaction rolls both back.
//
// T_rb is the forward checkpoint when that transaction commits. The bridge
// may not yet have applied the echoes of the drained writes then; it applies
// them after T_rb in stream order, and each carries what Postgres holds, so
// the scope converges on the drained state (the same writes, again).
//
// Where rollbacks run and their privileged credential is founder item
// 3016-FD-EXEC. Besides the flip's privileges (./flip.ts), the role needs
// pg_signal_backend (or membership in the fence roles) to terminate their
// sessions, and UPDATE on sync.mirror_consumer for its lock. Nothing here
// prints a value, a document id, a resume token or a connection string.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import { formatAppliedAt } from "../ledger-draft.ts";
import type { ReverseConsumer } from "../reverse/consumer.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";
import { applyFlipGrants, GrantSpecError, MANIFEST_ROLES, type GrantRoles } from "./grants.ts";
import {
  checkBase,
  checkConfirmation,
  checkRole,
  CODE_SHAPE,
  confirmationRefusal,
  findingLine,
  formatPoint,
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
  ROLLBACK_STEP_ID,
  scopeArrays,
  shaped,
  StepStop,
  tablesOf,
  withOwners,
  writableTable,
  type CheckedScope,
  type ForwardPoint,
  type PlanBase,
  type PlanFacts,
  type PlanStep,
} from "./plan.ts";
import { flipPreflight, type FlipPreflightFinding } from "./preflight.ts";

export interface RollbackInput extends PlanBase {
  /** The roles the preflight checks own no capture object (./preflight.ts). */
  readonly appRoles: readonly string[];
  /** Step 1: the app roles whose DML on the scope's tables is revoked and whose sessions are terminated. */
  readonly fenceRoles: readonly string[];
  /** Step 2: a consumer built as bridge_reverse; only its drain is used. */
  readonly consumer: Pick<ReverseConsumer, "drain">;
  /** The drain's bound in batches. */
  readonly maxBatches: number;
  /** The reverse path's roles; packages/db/roles/roles.sql's names by default. */
  readonly grantRoles?: GrantRoles;
}

/** Test seams. A hook's throw stops the run where it is, as a kill would. */
export interface RollbackHooks {
  /** After step 1: the REVOKE committed and the sessions terminated. */
  readonly afterFence?: () => Promise<void> | void;
  /** After the drain read an empty batch, before the preflight and step 3. */
  readonly afterDrain?: () => Promise<void> | void;
  /** Inside the step 3 and 5 transaction, after its last statement, before COMMIT. */
  readonly beforeCommit?: (tx: SqlQueryable) => Promise<void> | void;
}

export interface RollbackRunOptions {
  /** False (the default) is a dry-run: nothing is written. */
  readonly apply?: boolean;
  /** The plan_digest the founder approved; production needs it to apply. */
  readonly confirmPlanDigest?: string;
  readonly hooks?: RollbackHooks;
  /** The clock for the ledger draft's applied_at; real time by default. */
  readonly now?: () => Date;
}

/** fresh: every scoped group Postgres-owned. applied: every one back with Mongo since a T_rb. */
export type RollbackStage = "fresh" | "applied";

export interface RollbackPlan {
  readonly digest: string;
  readonly facts: PlanFacts;
  /** null when the state is one the planner refuses. */
  readonly stage: RollbackStage | null;
  readonly refusal: string | null;
  /** The preflight's findings, outbox-not-empty left out (step 2 drains it). */
  readonly findings: readonly FlipPreflightFinding[];
  readonly steps: readonly PlanStep[];
  /** Outbox rows queued for the scope's groups when the plan was read; not in the digest. */
  readonly queued: number;
}

/** Outbox rows of one scoped group still queued in step 5: writes after the fence, kept. */
export interface PostFenceRows {
  readonly ns: string;
  readonly group: string;
  readonly rows: number;
}

export interface RollbackResult {
  readonly plan: RollbackPlan;
  readonly result: "dry-run" | "applied" | "already-applied" | "refused" | "stopped";
  readonly code: string | null;
  readonly detail: string | null;
  readonly findings: readonly FlipPreflightFinding[];
  readonly steps: readonly PlanStep[];
  /** Sessions step 1 terminated; null before step 1 ran. */
  readonly terminated: number | null;
  /** What step 2 drained; null before it finished. */
  readonly drained: { readonly rows: number; readonly documents: number; readonly batches: number } | null;
  readonly tRb: ForwardPoint | null;
  readonly postFence: readonly PostFenceRows[];
  /** After an apply: the cutover-rollback draft to save and sign. */
  readonly ledgerDraft: string | null;
}

const MAX_BATCHES = 1_000_000;
/** How long pg_terminate_backend waits for each session to exit, in ms. */
const TERMINATE_WAIT_MS = 5_000;

interface CheckedRollback {
  readonly scope: CheckedScope;
  readonly roles: GrantRoles;
  readonly fenceRoles: readonly string[];
  /** Every table of the scope's namespaces. */
  readonly tables: readonly { readonly relation: string; readonly name: string }[];
}

/** Refuses an input whose plan would be ambiguous or unsafe, before any query. */
function checkRollbackInput(input: RollbackInput): CheckedRollback {
  const scope = checkBase(input);
  if (!Array.isArray(input.appRoles) || input.appRoles.length === 0) throw new PlanError("roles", "app roles");
  for (const role of input.appRoles) checkRole(role, "app role");
  if (!Array.isArray(input.fenceRoles) || input.fenceRoles.length === 0) throw new PlanError("roles", "fence roles");
  const roles = input.grantRoles ?? MANIFEST_ROLES;
  const bridge = new Set([roles.forward, roles.reverse, roles.functionOwner]);
  for (const role of input.fenceRoles) {
    checkRole(role, "fence role");
    // Fencing the forward bridge would stop the stream that must resume at T_rb.
    if (bridge.has(role)) throw new PlanError("roles", "fence role is a bridge role");
  }
  if (typeof input.consumer?.drain !== "function") throw new PlanError("consumer");
  if (!Number.isSafeInteger(input.maxBatches) || input.maxBatches < 1 || input.maxBatches > MAX_BATCHES) {
    throw new PlanError("consumer", "max batches");
  }
  return {
    scope,
    roles,
    fenceRoles: [...new Set(input.fenceRoles)].sort(),
    tables: scope.namespaces.flatMap((ns) => tablesOf(scope.specs.get(ns)!)),
  };
}

interface RollbackState {
  readonly executor: string;
  readonly stage: RollbackStage | null;
  readonly refusal: string | null;
  readonly grants: string;
  readonly fenced: boolean;
  readonly paused: number;
  readonly queued: number;
}

/** Reads, in one REPEATABLE READ, READ ONLY transaction, where the scope's rollback stands. */
async function readState(sql: SqlClient, input: RollbackInput, checked: CheckedRollback): Promise<RollbackState> {
  const { scope } = checked;
  const arrays = scopeArrays(scope);
  return sql.transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await tx.query("SET LOCAL lock_timeout = '5s'");
    const executor = (await tx.query<{ name: string }>("SELECT current_user::text AS name")).rows[0]!.name;
    const present = await relationExists(tx, "sync.ownership");
    const ownership = present ? await readOwnership(tx) : [];
    const grants = await grantsDigestOf(tx, input.specs, withOwners(ownership, scope, "mongo"), checked.roles);
    const known = await knownRoles(tx, checked.fenceRoles);
    let fenced = known.size === checked.fenceRoles.length;
    for (const role of known) {
      if ((await writableTable(tx, role, checked.tables)) !== null) fenced = false;
    }
    const count = async (table: string) =>
      (await relationExists(tx, table))
        ? Number((await tx.query<{ n: bigint }>(`SELECT count(*) AS n FROM ${table} t WHERE ${IN_SCOPE("t")}`, arrays)).rows[0]!.n)
        : 0;
    const paused = await count("sync.forward_pause");
    const queued = await count("sync.mirror_outbox");
    const journaled = await count("sync.flip_journal");
    const base = { executor, grants, fenced, paused, queued };
    // A typo in a fence role would leave the real one writing.
    if (known.size < checked.fenceRoles.length) return { ...base, stage: null, refusal: "fence-role-unknown" };
    if (!present) return { ...base, stage: null, refusal: "reverse-schema-missing" };
    if (journaled > 0) return { ...base, stage: null, refusal: "flip-in-flight" };

    const { rows } = await tx.query<{ owner: string; since: boolean }>(
      `SELECT o.owner, o.since_token IS NOT NULL AS since FROM sync.ownership o WHERE ${IN_SCOPE("o")}`,
      arrays,
    );
    const pg = rows.filter((row) => row.owner === "pg").length;
    if (pg === scope.groups.length) return { ...base, stage: "fresh", refusal: null };
    if (pg > 0) return { ...base, stage: null, refusal: "ownership-half-flipped" };
    // Every group Mongo's: rolled back when each row carries its T_rb, never flipped otherwise.
    const back = rows.length === scope.groups.length && rows.every((row) => row.since);
    return back ? { ...base, stage: "applied", refusal: null } : { ...base, stage: null, refusal: "not-flipped" };
  });
}

/** The preflight of a move back to Mongo; outbox-not-empty is step 2's to clear. */
async function preflightOf(sql: SqlClient, input: RollbackInput, scope: CheckedScope): Promise<FlipPreflightFinding[]> {
  const result = await flipPreflight(sql, {
    specs: input.specs,
    scope: { to: "mongo", groups: scope.groups },
    appRoles: input.appRoles,
    // The rollback order has no barrier step.
    barrier: { ok: true },
  });
  return result.findings.filter((finding) => finding.code !== "outbox-not-empty");
}

function rollbackSteps(done: ReadonlySet<string>, notes: Readonly<Record<string, string>> = {}): PlanStep[] {
  const step = (id: string, what: string): PlanStep => ({
    id,
    what,
    owner: "planner",
    status: done.has(id) ? "DONE" : "TODO",
    note: notes[id] ?? null,
  });
  const pending = (id: string, what: string, owner: string, note: string): PlanStep => ({ id, what, owner, status: "PENDING", note });
  return [
    step("1", "fence Postgres: REVOKE the fence roles' DML on the scope's tables, then terminate their sessions"),
    step("2", "drain the outbox to 0 with the consumer's drain, and verify it"),
    step("3", "record T_rb after the last mirror write and stop the consumer, in the step 5 transaction; the triggers stay enabled (ADR-0002)"),
    pending(
      "4",
      "the scope's Postgres TTL purges off",
      "founder (Gate 2)",
      "before the apply; no Postgres TTL purge job is built yet, so there is none to turn off today",
    ),
    step(
      "5",
      "one transaction: ownership to mongo with since_token = T_rb and since_lsn, and bridge_rw's column grants restored (V6d); outbox rows still queued for the scope were written after the fence and are kept and reported",
    ),
    pending(
      "6",
      "unfence Mongo, only after step 1, and check that a canary write succeeds",
      "founder via ops-run (Gate 2)",
      "the ops-run unfence step is not built (#3042 S6)",
    ),
    pending(
      "7",
      "switch routes, side-effect jobs and R2-deleting jobs back (plan section 9.3 freeze manifest)",
      "founder (Gate 2)",
      "cutover runbook section 12",
    ),
    pending(
      "8",
      "forward CDC takes the scope back from T_rb",
      "sync-bridge run (automatic)",
      "forward ownership applies every event after T_rb while the bridge streams inside both G5 windows; outside them, the per-group re-seed (src/reseed/, plan section 7.3)",
    ),
    pending(
      "9",
      "replay the erasure ledger (I9)",
      "founder via sync-bridge erasure-replay (Gate 2)",
      "#3390: runErasureReplay after step 8; dry-run default, digest-gated --apply",
    ),
  ];
}

/** Builds the plan from live state: the state read, then, before a rollback runs, the preflight. */
async function planRollback(sql: SqlClient, input: RollbackInput, checked: CheckedRollback): Promise<RollbackPlan> {
  const { scope } = checked;
  const state = await readState(sql, input, checked);
  let findings: FlipPreflightFinding[] = [];
  let refusal = state.refusal;
  let preflight: string | readonly string[] = "not-run";
  if (state.stage === "fresh") {
    findings = await preflightOf(sql, input, scope);
    preflight = findings.length === 0 ? "ok" : findings.map(findingLine);
    if (refusal === null && findings.length > 0) refusal = "preflight";
    if (refusal === null && state.grants.startsWith("refused ")) refusal = "grants-refused";
  }
  const facts: PlanFacts = {
    step: ROLLBACK_STEP_ID,
    version: "1",
    environment: input.environment,
    pg: input.pgFingerprint,
    executor: state.executor,
    route: input.route,
    scope: scope.label,
    groups: groupNames(scope),
    to: "mongo",
    stage: state.stage ?? "refused",
    fence_roles: checked.fenceRoles,
    fenced: state.fenced,
    preflight,
    grants: state.grants,
    pause_rows: String(state.paused),
    refusal,
  };
  const done = new Set<string>();
  if (state.stage === "applied") for (const id of ["1", "2", "3", "5"]) done.add(id);
  const notes: Record<string, string> = {};
  if (state.stage === "fresh") {
    notes["1"] = state.fenced ? "the fence roles already write none of the scope's tables; repeated anyway" : "";
    notes["2"] = `${state.queued} outbox rows queued for the scope now`;
  }
  return {
    digest: planDigestOf(facts),
    facts,
    stage: state.stage,
    refusal,
    findings,
    steps: rollbackSteps(done, Object.fromEntries(Object.entries(notes).filter(([, note]) => note !== ""))),
    queued: state.queued,
  };
}

/** Step 1: the REVOKE, checked effective in its transaction, then the sessions terminated. */
async function fencePostgres(sql: SqlClient, checked: CheckedRollback): Promise<number> {
  const roles = checked.fenceRoles;
  await sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    await tx.query(
      `REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ${checked.tables.map((t) => t.relation).join(", ")} FROM ${roles.map(quoteIdent).join(", ")}`,
    );
    for (const role of roles) {
      const open = await writableTable(tx, role, checked.tables);
      if (open !== null) throw new StepStop("fence-not-effective", open);
    }
  });
  // Materialized first, so pg_terminate_backend only ever sees the fence roles' sessions.
  const { rows } = await sql.query<{ n: bigint }>(
    `WITH targets AS MATERIALIZED (
       SELECT a.pid FROM pg_catalog.pg_stat_activity a
        WHERE a.usename = ANY ($1::text[]) AND a.pid <> pg_catalog.pg_backend_pid()
     )
     SELECT count(*) FILTER (WHERE pg_catalog.pg_terminate_backend(t.pid, $2::bigint)) AS n FROM targets t`,
    [roles, BigInt(TERMINATE_WAIT_MS)],
  );
  return Number(rows[0]?.n ?? 0);
}

/** A thrown drain error's value-free code, or null. */
function codeOf(error: unknown): string | null {
  const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined;
  return shaped(code, CODE_SHAPE);
}

interface Moved {
  readonly tRb: ForwardPoint;
  readonly postFence: readonly PostFenceRows[];
  readonly pauseRows: number;
}

/** Steps 3 and 5 in one transaction; a StepStop rolls both back. */
async function rollbackTransaction(
  sql: SqlClient,
  input: RollbackInput,
  checked: CheckedRollback,
  plan: RollbackPlan,
  hooks: RollbackHooks | undefined,
): Promise<Moved> {
  const { scope, roles } = checked;
  const arrays = scopeArrays(scope);
  return sql.transaction(async (tx) => {
    await tx.query("SET LOCAL lock_timeout = '5s'");
    // Step 3: the consumer stops here; a batch in flight finishes first.
    await tx.query("LOCK TABLE sync.mirror_consumer IN EXCLUSIVE MODE");
    const locked = await lockForwardPoint(tx);
    const queued = await tx.query<{ ns: string; field_group: string; n: bigint }>(
      `SELECT o.ns, o.field_group, count(*) AS n FROM sync.mirror_outbox o WHERE ${IN_SCOPE("o")}
        GROUP BY o.ns, o.field_group ORDER BY o.ns, o.field_group`,
      arrays,
    );
    const back = await tx.query<{ ns: string }>(
      `UPDATE sync.ownership o SET owner = 'mongo', since_token = $3::bytea, since_lsn = $4::text::pg_lsn
        WHERE ${IN_SCOPE("o")} AND o.owner = 'pg'
       RETURNING o.ns`,
      [...arrays, locked.token, locked.point.lsn],
    );
    if (back.rows.length !== scope.groups.length) throw new StepStop("ownership-changed");
    if ((await grantsDigestOf(tx, input.specs, await readOwnership(tx), roles)) !== plan.facts.grants) {
      throw new StepStop("plan-changed", "grants");
    }
    try {
      await applyFlipGrants(tx, input.specs, roles);
    } catch (error) {
      if (error instanceof GrantSpecError) throw new StepStop(error.code, error.message.slice(error.code.length + 1) || null);
      throw error;
    }
    const pause = await tx.query<{ ns: string }>(`DELETE FROM sync.forward_pause p WHERE ${IN_SCOPE("p")} RETURNING p.ns`, arrays);
    await hooks?.beforeCommit?.(tx);
    return {
      tRb: locked.point,
      postFence: queued.rows.map((row) => ({ ns: row.ns, group: row.field_group, rows: Number(row.n) })),
      pauseRows: pause.rows.length,
    };
  });
}

function draftOf(
  input: RollbackInput,
  checked: CheckedRollback,
  digest: string,
  outcome: { terminated: number; drained: NonNullable<RollbackResult["drained"]>; moved: Moved },
  appliedAt: string,
): string {
  const { scope } = checked;
  const n = scope.groups.length;
  const kept = outcome.moved.postFence.reduce((sum, entry) => sum + entry.rows, 0);
  return renderLedgerDraft({
    stepId: ROLLBACK_STEP_ID,
    environment: input.environment,
    scope: scope.label,
    planDigest: digest,
    operator: input.operator,
    preCounts: `scope_pg_owned=${n}/${n}, drained_rows=${outcome.drained.rows}, sessions_terminated=${outcome.terminated}`,
    postCounts: `scope_pg_owned=0/${n}, post_fence_rows=${kept}`,
    appliedAt,
    summary:
      `sync-bridge rollback on ${input.environment} moved scope ${scope.label} (${n} field groups in ${scope.namespaces.length} namespaces) back to Mongo ownership. ` +
      `Postgres was fenced (DML revoked from ${checked.fenceRoles.length} roles, ${outcome.terminated} sessions terminated), ` +
      `the outbox drained (${outcome.drained.rows} rows, ${outcome.drained.documents} documents), and T_rb was recorded as ${formatPoint(outcome.moved.tRb)} ` +
      `under the consumer lock, with bridge_rw's column grants restored in the same transaction; ${kept} post-fence outbox rows were kept as evidence. ` +
      "Steps 4, 6, 7, 8 and 9 are outside the planner: the Postgres TTL purges, the Mongo unfence and canary, routes and jobs, the forward resume at T_rb, and the erasure-ledger replay (#3390 runErasureReplay).",
  });
}

/**
 * Plans the rollback of `input.scope` from live state and, with `apply`,
 * carries out steps 1, 2, 3 and 5 (see the file comment). Returns the plan
 * and what happened: a dry-run, an apply with its ledger draft and the
 * post-fence rows it kept, a rollback found committed (already-applied,
 * nothing written), a refusal before any write, or a stop after one. Throws
 * PlanError for an input refused before any query, and a SqlError or a
 * hook's throw as is.
 */
export async function runRollback(
  sql: SqlClient,
  input: RollbackInput,
  options: RollbackRunOptions = {},
): Promise<RollbackResult> {
  const checked = checkRollbackInput(input);
  checkConfirmation(options.confirmPlanDigest);
  const plan = await planRollback(sql, input, checked);
  const result = (
    kind: RollbackResult["result"],
    rest: Partial<Omit<RollbackResult, "plan" | "result">> = {},
  ): RollbackResult => ({
    plan,
    result: kind,
    code: null,
    detail: null,
    findings: plan.findings,
    steps: plan.steps,
    terminated: null,
    drained: null,
    tRb: null,
    postFence: [],
    ledgerDraft: null,
    ...rest,
  });
  if (plan.refusal !== null) return result("refused", { code: plan.refusal });
  if (plan.stage === "applied") return result("already-applied");
  if (options.apply !== true) return result("dry-run");
  const refusal = confirmationRefusal(input.environment, plan.digest, options.confirmPlanDigest);
  if (refusal !== null) return result("refused", { code: refusal });

  const done = new Set<string>();
  let terminated: number | null = null;
  let drained: RollbackResult["drained"] = null;
  const progress = () => ({ steps: rollbackSteps(done), terminated, drained });
  let moved: Moved;
  try {
    terminated = await fencePostgres(sql, checked);
    done.add("1");
    await options.hooks?.afterFence?.();

    let drain;
    try {
      drain = await input.consumer.drain({ maxBatches: input.maxBatches });
    } catch (error) {
      return result("stopped", { code: "drain-failed", detail: codeOf(error), ...progress() });
    }
    if (!drain.drained) return result("stopped", { code: "drain-incomplete", ...progress() });
    drained = { rows: drain.rows, documents: drain.documents, batches: drain.batches };
    done.add("2");
    await options.hooks?.afterDrain?.();

    const findings = await preflightOf(sql, input, checked.scope);
    if (findings.length > 0) return result("stopped", { code: "preflight", findings, ...progress() });

    moved = await rollbackTransaction(sql, input, checked, plan, options.hooks);
    done.add("3").add("5");
  } catch (error) {
    if (!(error instanceof StepStop)) throw error;
    return result("stopped", { code: error.code, detail: error.detail, ...progress() });
  }
  const appliedAt = formatAppliedAt((options.now ?? (() => new Date()))());
  const notes: Record<string, string> = { "3": `T_rb ${formatPoint(moved.tRb)}` };
  const kept = moved.postFence.reduce((sum, entry) => sum + entry.rows, 0);
  notes["5"] = `${kept} post-fence outbox rows kept${moved.pauseRows > 0 ? `; ${moved.pauseRows} forward pause rows removed` : ""}`;
  return result("applied", {
    steps: rollbackSteps(done, notes),
    terminated,
    drained,
    tRb: moved.tRb,
    postFence: moved.postFence,
    ledgerDraft: draftOf(
      input,
      checked,
      options.confirmPlanDigest ?? plan.digest,
      { terminated: terminated!, drained: drained!, moved },
      appliedAt,
    ),
  });
}
