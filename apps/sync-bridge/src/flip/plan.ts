// What the flip planner (./flip.ts, #3016 V6b) and the rollback planner
// (./rollback.ts, V6c) share: the scope and the input they refuse before any
// query, the plan digest the founder approves, the step list each prints,
// and the ledger draft each renders after an apply.
//
// - Scope. A Route A wave (`w1` to `w7`, any set of field groups) or the
//   Route B cutover (`all`, which must be every group of every mirrored
//   namespace: a one-shot cutover cannot leave a group behind). The label is
//   the ledger entry's `scope` (docs/migration/cutover-runbook.md, "Ledger
//   steps").
// - Plan digest. sha256 over the plan's canonical JSON (keys sorted), sliced
//   to 16 hex, as `sync-bridge clear-halt` and apps/ops-run compute theirs:
//   it proves the operator applies the plan the founder read, so a stale or
//   mistyped approval refuses. The threat is a stale terminal or a typo, not
//   an adversary searching for a collision. A plan holds names, codes,
//   counts, clusterTimes, LSNs and statement digests, never a value, a
//   document id or a resume token (whose bytes carry an event's document
//   key).
// - Confirmation. A dry-run is the default. An apply on production needs the
//   digest confirmed; on preview a confirmed digest is checked when given.
// - Ledger draft. The front matter of docs/migration/ledger/TEMPLATE.md in
//   its order, plus `applied_at` after `run_id` (as ../ledger-draft.ts and
//   apps/ops-run draft theirs) and `scope`. The step ids are the runbook's
//   pinned `cutover-switch` and `cutover-rollback`
//   (scripts/migration/test/cutover-runbook.test.mjs), never a per-scope id:
//   the scope is its own field. The rendered text must pass the ledger
//   checker's validateEntry, imported, never copied. The founder fills the
//   approval fields and the run id, saves the file and signs it; a draft is
//   never evidence on its own.

import { createHash } from "node:crypto";

import { validateEntry } from "../../../../scripts/check-migration-ledger.mjs";

import type { OplogTs } from "../../../../packages/data-model/src/archive/oplog.ts";
import { quoteIdent } from "../../../../packages/db/src/index.ts";
import type { Environment } from "../config.ts";
import { MirrorSpecError, readTableColumns, type MirrorSpec } from "../reverse/enqueue-trigger.ts";
import type { SqlQueryable } from "../sql/client.ts";
import { int64ToTs } from "../state/store.ts";
import { flipGrantStatements, GrantSpecError, type GrantNamespace, type GrantRoles, type OwnershipRow } from "./grants.ts";
import type { FlipPreflightFinding, FlipScopeGroup } from "./preflight.ts";

export type Route = "A" | "B";

/** The scope a flip or a rollback moves: its ledger label and its field groups. */
export interface PlanScope {
  /** `all` for the Route B cutover, `w1` to `w7` for a Route A wave. */
  readonly label: string;
  readonly groups: readonly FlipScopeGroup[];
}

/** What every flip and rollback input carries. */
export interface PlanBase {
  readonly environment: Environment;
  /** The Postgres target's fingerprint (src/config.ts, 16 hex), never its URL. */
  readonly pgFingerprint: string;
  /** Who runs it: a per-person name, as the ledger's operator field takes it. */
  readonly operator: string;
  readonly route: Route;
  readonly scope: PlanScope;
  /** Every mirrored namespace's spec, not only the ones in scope. */
  readonly specs: readonly MirrorSpec[];
}

/** The part of the input refused, before any query. */
export type PlanErrorCode =
  | "environment"
  | "pg-fingerprint"
  | "operator"
  | "route"
  | "scope"
  | "specs"
  | "roles"
  | "constraints"
  | "barrier"
  | "consumer"
  | "confirm-plan-digest";

/** An input the planners refuse before any query. The message is the code and identifiers only. */
export class PlanError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: PlanErrorCode;

  constructor(code: PlanErrorCode, detail = "") {
    super(detail === "" ? code : `${code} ${detail}`);
    this.name = "PlanError";
    this.code = code;
  }
}

const ENVIRONMENTS: readonly string[] = ["preview", "production"];
const FINGERPRINT = /^[0-9a-f]{16}$/;
/** The ledger's operator shape (../ledger-draft.ts). */
const OPERATOR = /^[a-z0-9._-]{1,64}$/;
const SCOPE_LABEL = /^(all|w[1-7])$/;
const PLAN_DIGEST = /^[0-9a-f]{16}$/;
/** The generator's shapes for a namespace and a group name (../reverse/enqueue-trigger.ts). */
const NS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const GROUP_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** A role name as packages/db/roles/roles.sql writes them. */
const ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

export const shaped = (text: unknown, shape: RegExp): string | null =>
  typeof text === "string" && shape.test(text) ? text : null;

/** A role name the planners may quote into a statement; refused otherwise. */
export function checkRole(role: unknown, what: string): string {
  if (typeof role !== "string" || !ROLE_NAME.test(role) || role.startsWith("pg_") || role === "public") {
    throw new PlanError("roles", what);
  }
  return role;
}

/** The scope after its checks: groups sorted and unique, with the specs of the namespaces it touches. */
export interface CheckedScope {
  readonly label: string;
  /** Sorted by namespace, then group. */
  readonly groups: readonly FlipScopeGroup[];
  /** The scope's namespaces, sorted. */
  readonly namespaces: readonly string[];
  /** Every spec by namespace. */
  readonly specs: ReadonlyMap<string, MirrorSpec>;
}

const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Refuses an input whose plan would be ambiguous, before any query. */
export function checkBase(input: PlanBase): CheckedScope {
  if (!ENVIRONMENTS.includes(input.environment)) throw new PlanError("environment");
  if (shaped(input.pgFingerprint, FINGERPRINT) === null) throw new PlanError("pg-fingerprint");
  if (shaped(input.operator, OPERATOR) === null) throw new PlanError("operator");
  if (input.route !== "A" && input.route !== "B") throw new PlanError("route");

  if (!Array.isArray(input.specs) || input.specs.length === 0) throw new PlanError("specs", "none");
  const specs = new Map<string, MirrorSpec>();
  for (const spec of input.specs) {
    if (specs.has(spec.ns)) throw new PlanError("specs", `duplicate ${shaped(spec.ns, NS_SHAPE) ?? "-"}`);
    specs.set(spec.ns, spec);
  }

  const { scope } = input;
  const label = shaped(scope?.label, SCOPE_LABEL);
  if (label === null) throw new PlanError("scope", "label");
  if ((input.route === "B") !== (label === "all")) throw new PlanError("scope", `label ${label} on route ${input.route}`);
  if (!Array.isArray(scope.groups) || scope.groups.length === 0) throw new PlanError("scope", "none");
  const seen = new Set<string>();
  for (const { ns, group } of scope.groups) {
    const name = `${shaped(ns, NS_SHAPE) ?? "-"} ${shaped(group, GROUP_NAME) ?? "-"}`;
    if (!(specs.get(ns)?.groups.some((g) => g.name === group) ?? false)) throw new PlanError("scope", `unknown ${name}`);
    if (seen.has(`${ns}\u0000${group}`)) throw new PlanError("scope", `duplicate ${name}`);
    seen.add(`${ns}\u0000${group}`);
  }
  if (input.route === "B") {
    // The cutover moves the whole store.
    for (const spec of specs.values()) {
      for (const group of spec.groups) {
        if (!seen.has(`${spec.ns}\u0000${group.name}`)) {
          throw new PlanError("scope", `route B leaves out ${shaped(spec.ns, NS_SHAPE) ?? "-"} ${group.name}`);
        }
      }
    }
  }
  const groups = [...scope.groups]
    .map(({ ns, group }) => ({ ns, group }))
    .sort((a, b) => byName(a.ns, b.ns) || byName(a.group, b.group));
  return { label, groups, namespaces: [...new Set(groups.map((g) => g.ns))], specs };
}

/** Each scoped group as `ns group`, the form plans and findings print. */
export const groupNames = (scope: CheckedScope): string[] => scope.groups.map(({ ns, group }) => `${ns} ${group}`);

/** A plan's facts: the canonical record its digest covers. */
export type PlanFacts = Readonly<Record<string, string | boolean | null | readonly string[]>>;

/** sha256 over the facts' canonical JSON (keys sorted), sliced to 16 hex. */
export function planDigestOf(facts: PlanFacts): string {
  const canonical = JSON.stringify(Object.fromEntries(Object.keys(facts).sort().map((key) => [key, facts[key]])));
  return createHash("sha256").update(canonical).digest("hex").slice(0, 16);
}

/** sha256 over statements, one per line, sliced to 16 hex: what a plan says about SQL it will run. */
export function statementsDigest(statements: readonly string[]): string {
  return createHash("sha256").update(statements.join("\n")).digest("hex").slice(0, 16);
}

/** Refuses a confirmation that is not a plan digest's shape, before any query. */
export function checkConfirmation(confirm: string | undefined): void {
  if (confirm !== undefined && shaped(confirm, PLAN_DIGEST) === null) throw new PlanError("confirm-plan-digest");
}

/**
 * Why an apply of the plan with `digest` may not go on, or null: production
 * needs the digest confirmed, and a confirmed digest must be the live plan's.
 */
export function confirmationRefusal(
  environment: Environment,
  digest: string,
  confirm: string | undefined,
): "confirmation-required" | "plan-digest-mismatch" | null {
  if (confirm === undefined) return environment === "production" ? "confirmation-required" : null;
  return confirm === digest ? null : "plan-digest-mismatch";
}

export function formatTs(ts: OplogTs): string {
  return `Timestamp(${ts.t}, ${ts.i})`;
}

/**
 * A forward stream position the planners record (T_switch, T_rb): the
 * checkpoint_history row of the bridge's last committed group and the WAL
 * position when it was read. The resume token itself stays in the database
 * (sync.ownership.since_token): its bytes carry an event's document key.
 */
export interface ForwardPoint {
  /** The checkpoint_history seq of the group whose token was recorded. */
  readonly seq: string;
  /** That group's clusterTime. */
  readonly clusterTime: OplogTs;
  /** pg_current_wal_lsn() when it was read. */
  readonly lsn: string;
}

export const formatPoint = (point: ForwardPoint): string =>
  `${formatTs(point.clusterTime)}, checkpoint seq ${point.seq}, LSN ${point.lsn}`;

export type StepStatus = "DONE" | "TODO" | "PENDING" | "SKIPPED";

/** One step of a plan, in its order. PENDING is a step outside the planner, with its owner and what it waits on. */
export interface PlanStep {
  /** The plan's step number (5b: the flip-time constraints inside step 5). */
  readonly id: string;
  readonly what: string;
  readonly owner: string;
  readonly status: StepStatus;
  /** Why SKIPPED, what a PENDING step waits on, or what a DONE step recorded; value-free. */
  readonly note: string | null;
}

/** The step lines a plan prints: `step <id> <STATUS> (<owner>): <what>[; <note>]`. */
export function formatSteps(steps: readonly PlanStep[]): string[] {
  return steps.map(
    (step) => `step ${step.id} ${step.status} (${step.owner}): ${step.what}${step.note === null ? "" : `; ${step.note}`}`,
  );
}

export const SWITCH_STEP_ID = "cutover-switch";
export const ROLLBACK_STEP_ID = "cutover-rollback";

export interface LedgerDraftInput {
  readonly stepId: typeof SWITCH_STEP_ID | typeof ROLLBACK_STEP_ID;
  readonly environment: Environment;
  readonly scope: string;
  /** The approved plan digest; on preview without one, the live plan's digest. */
  readonly planDigest: string;
  readonly operator: string;
  /** Value-free counts before and after, one line each. */
  readonly preCounts: string;
  readonly postCounts: string;
  /** When the step's transaction committed, from ../ledger-draft.ts formatAppliedAt. */
  readonly appliedAt: string;
  /** One or two plain sentences: names, counts, clusterTimes and LSNs only. */
  readonly summary: string;
}

const COUNTS = /^[a-z0-9_]+=[0-9]+(\/[0-9]+)?(, [a-z0-9_]+=[0-9]+(\/[0-9]+)?)*$/;
const APPLIED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;

/** The rendered draft, or a TypeError naming the wrong fields or the ledger rules it breaks, never a value. */
export function renderLedgerDraft(input: LedgerDraftInput): string {
  const checks: Array<[string, boolean]> = [
    ["step_id", input.stepId === SWITCH_STEP_ID || input.stepId === ROLLBACK_STEP_ID],
    ["environment", ENVIRONMENTS.includes(input.environment)],
    ["scope", shaped(input.scope, SCOPE_LABEL) !== null],
    ["plan_digest", shaped(input.planDigest, PLAN_DIGEST) !== null],
    ["operator", shaped(input.operator, OPERATOR) !== null],
    ["pre_counts", shaped(input.preCounts, COUNTS) !== null],
    ["post_counts", shaped(input.postCounts, COUNTS) !== null],
    ["applied_at", shaped(input.appliedAt, APPLIED_AT) !== null],
    ["summary", typeof input.summary === "string" && input.summary !== "" && !input.summary.includes("\n")],
  ];
  const wrong = checks.filter(([, ok]) => !ok).map(([field]) => field);
  if (wrong.length > 0) throw new TypeError(`ledger draft: ${wrong.map((field) => `${field}: wrong shape`).join("; ")}`);
  const text = `---
step_id: ${input.stepId}
environment: ${input.environment}
plan_digest: ${input.planDigest}
operator: ${input.operator}
approver: <founder fills: who approved>
approval_quote: "<founder fills: the approval, quoted exactly>"
approved_at: <founder fills: ISO 8601 UTC timestamp of the approval>
pre_counts: ${input.preCounts}
post_counts: ${input.postCounts}
run_id: <founder fills: the run id of the planner's run>
applied_at: ${input.appliedAt}
scope: ${input.scope}
result: PASS
---

${input.summary}
`;
  const rules = validateEntry(text).map(String);
  if (rules.length > 0) throw new TypeError(`ledger draft: scripts/check-migration-ledger.mjs: ${rules.join(", ")}`);
  return text;
}

// ------------------------------------------------- shared database reads

/**
 * A planner's stop after it started writing: thrown inside a step's
 * transaction so that it rolls back, and turned into a `stopped` result. The
 * detail is a value-free code, state or identifier.
 */
export class StepStop extends Error {
  readonly code: string;
  readonly detail: string | null;

  constructor(code: string, detail: string | null = null) {
    super(detail === null ? code : `${code} ${detail}`);
    this.name = "StepStop";
    this.code = code;
    this.detail = detail;
  }
}

/** A value-free code (the pager's shape). */
export const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** The scope as the two arrays an `unnest($1::text[], $2::text[]) AS u(ns, g)` takes. */
export function scopeArrays(scope: CheckedScope): [string[], string[]] {
  return [scope.groups.map((g) => g.ns), scope.groups.map((g) => g.group)];
}

/** `(ns, field_group)` of `alias` is one of the scope's groups, given as $1 and $2. */
export const IN_SCOPE = (alias: string) =>
  `(${alias}.ns, ${alias}.field_group) IN (SELECT u.ns, u.g FROM unnest($1::text[], $2::text[]) AS u(ns, g))`;

/** Every table of `spec`, parent first: quoted for SQL, and as `schema.table` for findings. */
export function tablesOf(spec: MirrorSpec): { readonly relation: string; readonly name: string }[] {
  return [spec.table, ...(spec.children ?? []).map((child) => child.table)].map((table) => ({
    relation: `${quoteIdent(spec.schema)}.${quoteIdent(table)}`,
    name: `${spec.schema}.${table}`,
  }));
}

/** Every sync.ownership row. */
export async function readOwnership(q: SqlQueryable): Promise<OwnershipRow[]> {
  const { rows } = await q.query<{ ns: string; field_group: string; owner: OwnershipRow["owner"] }>(
    "SELECT ns, field_group, owner FROM sync.ownership ORDER BY ns, field_group",
  );
  return rows.map((row) => ({ ns: row.ns, fieldGroup: row.field_group, owner: row.owner }));
}

/** `rows` with every scoped group set to `owner` (a missing row added). */
export function withOwners(rows: readonly OwnershipRow[], scope: CheckedScope, owner: OwnershipRow["owner"]): OwnershipRow[] {
  const inScope = (ns: string, group: string) => scope.groups.some((g) => g.ns === ns && g.group === group);
  return [
    ...rows.filter((row) => !inScope(row.ns, row.fieldGroup)),
    ...scope.groups.map(({ ns, group }) => ({ ns, fieldGroup: group, owner })),
  ];
}

/**
 * The digest of the column grants ./grants.ts would apply under `ownership`
 * with each table's live columns, or `refused <code>` when the generator
 * refuses the specs, the columns or the ownership.
 */
export async function grantsDigestOf(
  q: SqlQueryable,
  specs: readonly MirrorSpec[],
  ownership: readonly OwnershipRow[],
  roles: GrantRoles,
): Promise<string> {
  const namespaces: GrantNamespace[] = [];
  for (const spec of specs) {
    const tables = [spec.table, ...(spec.children ?? []).map((child) => child.table)];
    namespaces.push({ spec, columns: await readTableColumns(q, spec.schema, tables) });
  }
  try {
    return statementsDigest(flipGrantStatements(namespaces, ownership, roles));
  } catch (error) {
    if (error instanceof GrantSpecError || error instanceof MirrorSpecError) return `refused ${error.code}`;
    throw error;
  }
}

/** Which of `roles` exist: a privilege function raises 42704 on any other. */
export async function knownRoles(q: SqlQueryable, roles: readonly string[]): Promise<Set<string>> {
  const { rows } = await q.query<{ name: string }>(
    "SELECT rolname::text AS name FROM pg_catalog.pg_roles WHERE rolname = ANY ($1::text[])",
    [roles],
  );
  return new Set(rows.map((row) => row.name));
}

/**
 * The first of `tables` on which `role` may write (INSERT, UPDATE, DELETE or
 * TRUNCATE, on the table or any column, held directly, inherited or through
 * PUBLIC), as `schema.table`; null when it may write none.
 */
export async function writableTable(
  q: SqlQueryable,
  role: string,
  tables: readonly { readonly relation: string; readonly name: string }[],
): Promise<string | null> {
  const { rows } = await q.query<{ name: string }>(
    `SELECT t.name FROM unnest($2::text[], $3::text[]) WITH ORDINALITY AS t(relation, name, n)
      WHERE pg_catalog.has_table_privilege($1::text::name, t.relation::regclass, 'INSERT, UPDATE, DELETE, TRUNCATE')
         OR pg_catalog.has_any_column_privilege($1::text::name, t.relation::regclass, 'INSERT, UPDATE')
      ORDER BY t.n LIMIT 1`,
    [role, tables.map((t) => t.relation), tables.map((t) => t.name)],
  );
  return rows[0]?.name ?? null;
}

/** The forward stream position at a row lock on sync.checkpoint, with the token it names. */
export interface LockedPoint {
  readonly token: Uint8Array;
  readonly clusterTime: bigint;
  readonly point: ForwardPoint;
}

/**
 * Locks the sync.checkpoint row FOR UPDATE, so a forward group in flight
 * (which holds it) commits first and every later group waits for this
 * transaction, then reads the bridge's last committed group: its token, its
 * checkpoint_history seq and clusterTime, and the WAL position. Stops unless
 * the store is STREAMING and its token is the token of that history row,
 * since forward ownership (../apply/ownership.ts) can only place a token the
 * bridge committed.
 */
export async function lockForwardPoint(tx: SqlQueryable): Promise<LockedPoint> {
  const { rows } = await tx.query<{
    state: string;
    token: Uint8Array | null;
    seq: string | null;
    ct: bigint | null;
    committed: boolean | null;
    lsn: string;
  }>(
    `SELECT c.state, c.resume_token AS token, c.last_seq::text AS seq, h.group_max_cluster_time AS ct,
            h.resume_token = c.resume_token AS committed, pg_catalog.pg_current_wal_lsn()::text AS lsn
       FROM sync.checkpoint c
       LEFT JOIN sync.checkpoint_history h ON h.seq = c.last_seq
      WHERE c.id = 1
        FOR UPDATE OF c`,
  );
  const row = rows[0];
  if (row === undefined) throw new StepStop("checkpoint-missing");
  if (row.state !== "STREAMING") throw new StepStop("checkpoint-not-streaming", shaped(row.state, CODE_SHAPE));
  if (row.token === null || row.seq === null || row.ct === null || row.committed !== true) {
    throw new StepStop("checkpoint-not-committed");
  }
  const clusterTime = BigInt(row.ct);
  return {
    token: new Uint8Array(row.token),
    clusterTime,
    point: { seq: row.seq, clusterTime: int64ToTs(clusterTime), lsn: row.lsn },
  };
}

/** A finding as `code ns subject detail`, with `-` for a null field. */
export const findingLine = (finding: FlipPreflightFinding): string =>
  [finding.code, finding.ns, finding.subject, finding.detail].map((field) => field ?? "-").join(" ");

/** Whether `name` names a relation, read without failing on a missing one. */
export async function relationExists(q: SqlQueryable, name: string): Promise<boolean> {
  const { rows } = await q.query<{ present: boolean }>(
    "SELECT pg_catalog.to_regclass($1::text) IS NOT NULL AS present",
    [name],
  );
  return rows[0]?.present === true;
}
