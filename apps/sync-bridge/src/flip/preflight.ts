// The flip and rollback preflight (#3016 V6a; plan section 8 rollback steps
// 2 and 5, section 8.1 "Order at a flip" step 4, and the limits ADR-0002
// leaves to V6): read-only checks run before the ownership rows change, each
// failure a value-free code. It covers:
//
// - Capture is installed and cannot be skipped. Every mirrored parent and
//   child table has its enqueue trigger (AFTER INSERT OR UPDATE OR DELETE,
//   per row, running the function the generator names for that table) and
//   its TRUNCATE guard (BEFORE TRUNCATE, per statement, with the namespace as
//   its argument), both ENABLE ALWAYS (tgenabled 'A'): a disabled trigger
//   captures nothing, and an origin or replica one is skipped under some
//   session_replication_role. Each enqueue function's body is the one the
//   generator writes for the spec and the live columns now, SECURITY DEFINER
//   with the pinned search_path, so a dropped or renamed metadata column the
//   function still assigns (every write would fail with 42703 once a group
//   is PG-owned) or a hand edit is caught too. The TRUNCATE guard function
//   is checked for presence and pinning only: its body lives unexported in
//   ../reverse/schema.ts, so a hand edit to it by its owner or a superuser
//   is not caught here (a follow-up exports it for the same comparison).
// - The live columns, read with readTableColumns, pass the generator's own
//   spec check (enqueueTriggerStatements): no column added since the install
//   outside every group (column-unassigned), and no group column dropped or
//   renamed (column-unknown). A column added to a child table needs no
//   re-install: a child row's diff covers every column but its metadata.
// - Every sync.ownership row names a group some spec defines; the triggers
//   ignore any other row.
// - No namespace in scope is half-flipped: the scoped groups of a namespace
//   all still have the owner the step moves them from (a missing row is
//   Mongo-owned). Some at the target is a step that stopped partway; all at
//   the target is a step that already ran, so these checks would come after
//   it rather than before (§8.1 step 4 before step 5).
// - The outbox holds no row for a namespace in scope (§8.1 step 4; rollback
//   step 2 drains it to 0). Another namespace's backlog is the consumer's
//   normal state.
// - The forward checkpoint is STREAMING, and sync.mirror_consumer's state is
//   RUNNING. The state is read through to_jsonb, so a pre-V3 table with no
//   state column (it could not halt) reads as RUNNING; this module does not
//   import ../reverse/state.ts.
// - No app role owns, or can come to act as the owner of, a mirrored table,
//   the capture tables, a capture function or the schemas holding them: an
//   owner can disable or drop a trigger, replace a function or delete outbox
//   rows (ADR-0002 assumes app roles own none of them). Acting as the owner
//   covers inheriting its privileges, SET ROLE to it, and ADMIN OPTION on it
//   (the app role can grant itself the owner in one statement), directly or
//   through a chain of other roles. A superuser holds every role's
//   privileges, so an app role that is one is reported on every object.
// - The lag-0 barrier (B1, ./barrier.ts) is an input: its verdict comes in
//   from the caller, which waited for it.
// - A flip to Postgres refuses while sync.unmapped_events holds a
//   createIndexes, dropIndexes or modify row. Nothing resolves those rows,
//   so each one is an open index-drift alert (plan §7.1). A create row does
//   not, and a rollback (the step's target is mongo) is not refused for
//   them. The finding carries the namespace, when it is one, and the
//   operation type: counts, names and operation types only.
//
// Every statement runs in one REPEATABLE READ, READ ONLY transaction, so the
// checks cannot write and their table reads, the catalogs they scan
// (pg_trigger, pg_proc, pg_attribute, pg_auth_members, ...) included, see one
// snapshot; name lookups (to_regclass, to_regprocedure, to_regnamespace) and
// pg_has_role see the latest committed catalog, which only differs under a
// concurrent DDL or GRANT that a gated flip does not run. A lock wait is
// bounded to 5 s.
// Nothing here changes ownership, grants or triggers: the planners that act
// on the result come later. Findings carry codes, namespaces, table,
// function, schema, trigger and role names, and states only: an identifier
// read from sync.ownership, or a code from the barrier, is dropped when it is
// not of its expected shape.

import { quoteIdent } from "../../../../packages/db/src/index.ts";
import {
  enqueueTriggerStatements,
  MirrorSpecError,
  readTableColumns,
  type MirrorSpec,
  type MirrorSpecErrorCode,
} from "../reverse/enqueue-trigger.ts";
import type { SqlClient, SqlQueryable } from "../sql/client.ts";

/**
 * The lag-0 barrier wait's verdict (B1): lag 0 reached, or its value-free
 * code (a timeout, a stopped bridge).
 */
export type BarrierVerdict = { readonly ok: true } | { readonly ok: false; readonly code: string };

/** One field group the step moves. */
export interface FlipScopeGroup {
  readonly ns: string;
  readonly group: string;
}

export interface FlipScope {
  /**
   * The owner the step sets: pg for a flip (§8 step 3, §8.1 step 5), mongo
   * for a rollback (§8 rollback step 5).
   */
  readonly to: "pg" | "mongo";
  readonly groups: readonly FlipScopeGroup[];
}

export interface FlipPreflightInput {
  /** Every mirrored namespace's spec, not only the ones in scope. */
  readonly specs: readonly MirrorSpec[];
  readonly scope: FlipScope;
  /**
   * The roles that must never own, or be able to act as the owner of, a
   * capture object. Not every service role qualifies: the role that installs
   * the triggers owns the capture functions (ADR-0002 "Function owner"), so
   * listing it here reports every capture function on every run.
   */
  readonly appRoles: readonly string[];
  readonly barrier: BarrierVerdict;
}

export type FlipPreflightCode =
  /** The generator refuses the spec against the live columns (detail: its identifiers). */
  | MirrorSpecErrorCode
  /** B1 did not report lag 0 (detail: its code). */
  | "barrier-not-lag-0"
  /** A mirrored table lacks its enqueue trigger or TRUNCATE guard (detail: the trigger). */
  | "trigger-missing"
  /** DISABLE TRIGGER: tgenabled 'D'. */
  | "trigger-disabled"
  /** ENABLE or ENABLE REPLICA instead of ENABLE ALWAYS: tgenabled 'O' or 'R'. */
  | "trigger-not-always"
  /** Other events, timing or level, a WHEN or column list, other arguments, or another function. */
  | "trigger-shape"
  /** A capture function is missing, not the generator's body, or unpinned (detail: missing, body or unpinned). */
  | "function-stale"
  /** sync.ownership or sync.mirror_outbox does not exist (subject: the table). */
  | "reverse-schema-missing"
  /** An ownership row for a group no spec defines (detail: the group). */
  | "ownership-orphan"
  /** Some scoped groups of the namespace already have the target owner, others do not. */
  | "ownership-half-flipped"
  /** Every scoped group of the namespace already has the target owner. */
  | "ownership-at-target"
  | "outbox-not-empty"
  /** sync.checkpoint or its row does not exist. */
  | "checkpoint-missing"
  /** detail: the state (HALTED or RESEED_REQUIRED). */
  | "checkpoint-not-streaming"
  /** sync.mirror_consumer or its row does not exist. */
  | "consumer-state-missing"
  /** Any state but RUNNING (ns: the halt's namespace; detail: its code). */
  | "consumer-halted"
  /** An app role that does not exist (detail: the role): a typo would leave the real one unchecked. */
  | "app-role-unknown"
  /** subject: the table, function or schema; detail: the app role. */
  | "owner-app-role"
  /**
   * An unresolved index-drift row (createIndexes, dropIndexes or modify).
   * ns is the namespace, or null when it is not one; detail is the operation
   * type. A flip to Postgres refuses while any such row exists.
   */
  | "index-drift";

export interface FlipPreflightFinding {
  readonly code: FlipPreflightCode;
  readonly ns: string | null;
  /** The table (schema.table), the function (schema.name()), the schema or the sync table concerned. */
  readonly subject: string | null;
  /** A trigger, group, role, state or code, or the generator's identifiers. */
  readonly detail: string | null;
}

export interface FlipPreflightResult {
  /** True when there is no finding. */
  readonly ok: boolean;
  readonly findings: readonly FlipPreflightFinding[];
}

/** The part of the input refused, before any query. */
export type FlipPreflightErrorCode = "specs" | "scope" | "app-roles" | "barrier";

export class FlipPreflightError extends Error {
  // A plain field, not a parameter property, so Node's type stripping can run
  // this file directly.
  readonly code: FlipPreflightErrorCode;

  constructor(code: FlipPreflightErrorCode, detail = "") {
    super(detail === "" ? code : `${code} ${detail}`);
    this.name = "FlipPreflightError";
    this.code = code;
  }
}

/** The generator's trigger names (../reverse/enqueue-trigger.ts). */
const ENQUEUE_TRIGGER = "mirror_enqueue";
const TRUNCATE_TRIGGER = "mirror_truncate_guard";
const TRUNCATE_GUARD = "sync.mirror_truncate_guard()";
/** pg_proc.proconfig of a capture function: SET search_path = pg_catalog, pg_temp. */
const PINNED_CONFIG: readonly string[] = ["search_path=pg_catalog, pg_temp"];

// pg_trigger.tgtype bits (catalog/pg_trigger.h); AFTER is no BEFORE bit.
const TYPE_ROW = 1;
const TYPE_BEFORE = 2;
const TYPE_INSERT = 4;
const TYPE_DELETE = 8;
const TYPE_UPDATE = 16;
const TYPE_TRUNCATE = 32;
const ENQUEUE_TYPE = TYPE_ROW | TYPE_INSERT | TYPE_DELETE | TYPE_UPDATE;
const GUARD_TYPE = TYPE_BEFORE | TYPE_TRUNCATE;

/** The sync tables whose owner could change ownership, drop outbox rows or clear a halt. */
const CAPTURE_TABLES: readonly string[] = ["sync.ownership", "sync.mirror_outbox", "sync.mirror_consumer"];

/** The generator's shapes for a namespace and a group name. */
const NS_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_.-]+$/;
const GROUP_NAME = /^[a-z][a-z0-9_]{0,62}$/;
/** A value-free code (the pager's shape). */
const CODE_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const shaped = (text: unknown, shape: RegExp): string | null =>
  typeof text === "string" && shape.test(text) ? text : null;

/** The generator's enqueue trigger statement: its target relation and its function. */
const ENQUEUE_STATEMENT =
  /^CREATE OR REPLACE TRIGGER mirror_enqueue AFTER INSERT OR UPDATE OR DELETE ON (.+) FOR EACH ROW EXECUTE FUNCTION (.+\(\))$/s;

interface GeneratedFunction {
  /** The function as the generator names it, with its empty argument list. */
  readonly fn: string;
  /** The body between its dollar quotes: what pg_proc.prosrc holds after the install. */
  readonly body: string;
}

/**
 * Per target relation (as the generator quotes it), the enqueue function the
 * generator's statements create and its body. Throws when a statement is not
 * in the shape this reads, so a generator change cannot turn the function
 * checks off silently.
 */
function generatedFunctions(statements: readonly string[]): Map<string, GeneratedFunction> {
  const functions = new Map<string, GeneratedFunction>();
  for (const statement of statements) {
    const trigger = ENQUEUE_STATEMENT.exec(statement);
    if (trigger === null) continue;
    const target = trigger[1]!;
    const fn = trigger[2]!;
    const definition = statements.find((s) => s.startsWith(`CREATE OR REPLACE FUNCTION ${fn} `));
    const at = definition?.indexOf(" AS $") ?? -1;
    const quoted = definition === undefined || at < 0 ? "" : definition.slice(at + 4);
    const tag = /^\$[A-Za-z0-9_]*\$/.exec(quoted)?.[0];
    if (tag === undefined || quoted.length < 2 * tag.length || !quoted.endsWith(tag)) {
      throw new Error("flip-preflight: unrecognised generator output");
    }
    functions.set(target, { fn, body: quoted.slice(tag.length, quoted.length - tag.length) });
  }
  return functions;
}

/** Refuses an input that would make a check vacuous or ambiguous, before any query. */
function checkInput(input: FlipPreflightInput): Map<string, MirrorSpec> {
  const specs = new Map<string, MirrorSpec>();
  if (!Array.isArray(input.specs) || input.specs.length === 0) throw new FlipPreflightError("specs", "none");
  for (const spec of input.specs) {
    if (specs.has(spec.ns)) throw new FlipPreflightError("specs", `duplicate ${shaped(spec.ns, NS_SHAPE) ?? "-"}`);
    specs.set(spec.ns, spec);
  }

  const { scope } = input;
  if (scope?.to !== "pg" && scope?.to !== "mongo") throw new FlipPreflightError("scope", "owner");
  if (!Array.isArray(scope.groups) || scope.groups.length === 0) throw new FlipPreflightError("scope", "none");
  for (const { ns, group } of scope.groups) {
    if (!(specs.get(ns)?.groups.some((g) => g.name === group) ?? false)) {
      const name = `${shaped(ns, NS_SHAPE) ?? "-"} ${shaped(group, GROUP_NAME) ?? "-"}`;
      throw new FlipPreflightError("scope", `unknown ${name}`);
    }
  }

  const roles = input.appRoles;
  if (!Array.isArray(roles) || roles.length === 0 || roles.some((role) => typeof role !== "string" || role === "")) {
    throw new FlipPreflightError("app-roles");
  }

  const { barrier } = input;
  if (typeof barrier !== "object" || barrier === null || typeof barrier.ok !== "boolean") {
    throw new FlipPreflightError("barrier");
  }
  return specs;
}

// A type, not an interface: a query's row type must be a Record.
type TriggerRow = {
  readonly name: string;
  readonly enabled: string;
  readonly type: number;
  readonly unconditional: boolean;
  readonly nargs: number;
  /** The guard's argument is exactly the namespace. */
  readonly args_ns: boolean;
  /** tgfoid is the expected function; false when that function is missing or unknown. */
  readonly function_ok: boolean;
  /** schema.name() of the function the trigger runs. */
  readonly fn: string;
};

/** The capture triggers of one table, against the expected functions. */
async function triggersOf(
  tx: SqlQueryable,
  schema: string,
  table: string,
  ns: string,
  enqueueFn: string | null,
): Promise<readonly TriggerRow[]> {
  const { rows } = await tx.query<TriggerRow>(
    `SELECT t.tgname::text AS name, t.tgenabled::text AS enabled, t.tgtype::int4 AS type,
            (t.tgqual IS NULL AND pg_catalog.cardinality(t.tgattr::int2[]) = 0) AS unconditional,
            t.tgnargs::int4 AS nargs,
            coalesce(t.tgargs = pg_catalog.convert_to($3::text, 'UTF8') || pg_catalog.decode('00', 'hex'), false) AS args_ns,
            coalesce(t.tgfoid = pg_catalog.to_regprocedure(
              CASE t.tgname WHEN '${ENQUEUE_TRIGGER}' THEN $4::text ELSE '${TRUNCATE_GUARD}' END), false) AS function_ok,
            pg_catalog.format('%I.%I()', n.nspname, p.proname) AS fn
       FROM pg_catalog.pg_trigger t
       JOIN pg_catalog.pg_proc p ON p.oid = t.tgfoid
       JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
      WHERE t.tgrelid = pg_catalog.to_regclass(pg_catalog.format('%I.%I', $1::text, $2::text))
        AND t.tgname IN ('${ENQUEUE_TRIGGER}', '${TRUNCATE_TRIGGER}')`,
    [schema, table, ns, enqueueFn],
  );
  return rows;
}

/** Why a capture function is not what the install writes, or null when it is. */
async function staleness(
  tx: SqlQueryable,
  fn: string,
  body: string | null,
): Promise<"missing" | "body" | "unpinned" | null> {
  const { rows } = await tx.query<{ body_ok: boolean; pinned: boolean }>(
    `SELECT ($2::text IS NULL OR p.prosrc = $2::text) AS body_ok,
            coalesce(p.prosecdef AND p.proconfig = $3::text[], false) AS pinned
       FROM pg_catalog.pg_proc p WHERE p.oid = pg_catalog.to_regprocedure($1::text)`,
    [fn, body, PINNED_CONFIG],
  );
  const row = rows[0];
  if (row === undefined) return "missing";
  if (!row.body_ok) return "body";
  return row.pinned ? null : "unpinned";
}

async function exists(tx: SqlQueryable, relation: string): Promise<boolean> {
  const { rows } = await tx.query<{ present: boolean }>(
    "SELECT pg_catalog.to_regclass($1::text) IS NOT NULL AS present",
    [relation],
  );
  return rows[0]?.present === true;
}

async function check(
  tx: SqlQueryable,
  input: FlipPreflightInput,
  specs: ReadonlyMap<string, MirrorSpec>,
): Promise<FlipPreflightFinding[]> {
  const findings: FlipPreflightFinding[] = [];
  const add = (
    code: FlipPreflightCode,
    ns: string | null = null,
    subject: string | null = null,
    detail: string | null = null,
  ) => findings.push({ code, ns, subject, detail });

  if (!input.barrier.ok) add("barrier-not-lag-0", null, null, shaped(input.barrier.code, CODE_SHAPE));

  // Capture: the spec against the live columns, then each table's triggers
  // and enqueue function. Owned objects are collected for the owner check.
  const tables: string[] = [...CAPTURE_TABLES];
  const functions = new Set<string>([TRUNCATE_GUARD]);
  const schemas = new Set<string>(["sync"]);
  for (const spec of specs.values()) {
    schemas.add(quoteIdent(spec.schema));
    const names = [spec.table, ...(spec.children ?? []).map((child) => child.table)];
    const columns = await readTableColumns(tx, spec.schema, names);
    let generated: Map<string, GeneratedFunction> | null = null;
    try {
      generated = generatedFunctions(enqueueTriggerStatements(spec, columns));
    } catch (error) {
      if (!(error instanceof MirrorSpecError)) throw error;
      // The message is the code and the generator's identifiers.
      add(error.code, spec.ns, null, error.message.slice(error.code.length + 1) || null);
    }
    for (const table of names) {
      if (!columns.has(table)) continue;
      const relation = `${quoteIdent(spec.schema)}.${quoteIdent(table)}`;
      const subject = `${spec.schema}.${table}`;
      tables.push(relation);
      const expected = generated?.get(relation) ?? null;
      if (generated !== null && expected === null) throw new Error("flip-preflight: unrecognised generator output");
      if (expected !== null) functions.add(expected.fn);

      const rows = await triggersOf(tx, spec.schema, table, spec.ns, expected?.fn ?? null);
      for (const name of [ENQUEUE_TRIGGER, TRUNCATE_TRIGGER]) {
        const row = rows.find((candidate) => candidate.name === name);
        if (row === undefined) {
          add("trigger-missing", spec.ns, subject, name);
          continue;
        }
        if (row.enabled === "D") add("trigger-disabled", spec.ns, subject, name);
        else if (row.enabled !== "A") add("trigger-not-always", spec.ns, subject, name);
        const shapeOk =
          row.unconditional &&
          (name === ENQUEUE_TRIGGER
            ? row.type === ENQUEUE_TYPE && row.nargs === 0 && (expected === null || row.function_ok)
            : row.type === GUARD_TYPE && row.nargs === 1 && row.args_ns && row.function_ok);
        if (!shapeOk) add("trigger-shape", spec.ns, subject, name);
        functions.add(row.fn);
      }
      if (expected !== null) {
        const stale = await staleness(tx, expected.fn, expected.body);
        if (stale !== null) add("function-stale", spec.ns, subject, stale);
      }
    }
  }
  const guard = await staleness(tx, TRUNCATE_GUARD, null);
  if (guard !== null) add("function-stale", null, TRUNCATE_GUARD, guard);

  // Ownership: orphans, then the scope's current owners.
  if (await exists(tx, "sync.ownership")) {
    const { rows } = await tx.query<{ ns: string; field_group: string; owner: string }>(
      "SELECT ns, field_group, owner FROM sync.ownership ORDER BY ns, field_group",
    );
    for (const row of rows) {
      if (!(specs.get(row.ns)?.groups.some((group) => group.name === row.field_group) ?? false)) {
        add("ownership-orphan", shaped(row.ns, NS_SHAPE), null, shaped(row.field_group, GROUP_NAME));
      }
    }
    const scoped = new Map<string, Set<string>>();
    for (const { ns, group } of input.scope.groups) scoped.set(ns, (scoped.get(ns) ?? new Set()).add(group));
    for (const [ns, groups] of scoped) {
      // A missing row means Mongo owns the group.
      const atTarget = [...groups].filter(
        (group) => (rows.find((row) => row.ns === ns && row.field_group === group)?.owner ?? "mongo") === input.scope.to,
      ).length;
      if (atTarget === groups.size) add("ownership-at-target", ns);
      else if (atTarget > 0) add("ownership-half-flipped", ns);
    }
  } else {
    add("reverse-schema-missing", null, "sync.ownership");
  }

  if (await exists(tx, "sync.mirror_outbox")) {
    for (const ns of new Set(input.scope.groups.map((scoped) => scoped.ns))) {
      const { rows } = await tx.query<{ queued: boolean }>(
        "SELECT EXISTS (SELECT 1 FROM sync.mirror_outbox WHERE ns = $1::text) AS queued",
        [ns],
      );
      if (rows[0]?.queued === true) add("outbox-not-empty", ns);
    }
  } else {
    add("reverse-schema-missing", null, "sync.mirror_outbox");
  }

  // The forward bridge and the reverse consumer.
  const checkpoint = (await exists(tx, "sync.checkpoint"))
    ? (await tx.query<{ state: string }>("SELECT state FROM sync.checkpoint WHERE id = 1")).rows[0]
    : undefined;
  if (checkpoint === undefined) add("checkpoint-missing");
  else if (checkpoint.state !== "STREAMING") {
    add("checkpoint-not-streaming", null, null, shaped(checkpoint.state, CODE_SHAPE));
  }

  // to_jsonb reads a column that may not exist: a pre-V3 row has no state.
  const consumer = (await exists(tx, "sync.mirror_consumer"))
    ? (
        await tx.query<{ state: string | null; halt_code: string | null; halt_ns: string | null }>(
          `SELECT pg_catalog.to_jsonb(c) ->> 'state' AS state, pg_catalog.to_jsonb(c) ->> 'halt_code' AS halt_code,
                  pg_catalog.to_jsonb(c) ->> 'halt_ns' AS halt_ns
             FROM sync.mirror_consumer c WHERE c.id = 1`,
        )
      ).rows[0]
    : undefined;
  if (consumer === undefined) add("consumer-state-missing");
  else if (consumer.state !== null && consumer.state !== "RUNNING") {
    add("consumer-halted", shaped(consumer.halt_ns, NS_SHAPE), null, shaped(consumer.halt_code, CODE_SHAPE));
  }

  // Index drift blocks a flip to Postgres. Nothing deletes these rows, so
  // each one is still open. A create row is an alert, not a flip block. A
  // rollback (target mongo) is not refused for them.
  if (input.scope.to === "pg" && (await exists(tx, "sync.unmapped_events"))) {
    const { rows } = await tx.query<{ ns: string | null; operation_type: string }>(
      `SELECT ns, operation_type FROM sync.unmapped_events
        WHERE operation_type IN ('createIndexes', 'dropIndexes', 'modify')
        ORDER BY seq`,
    );
    for (const row of rows) {
      add("index-drift", shaped(row.ns, NS_SHAPE), null, shaped(row.operation_type, CODE_SHAPE));
    }
  }

  // App roles: each exists, and none holds an owner's privileges.
  const known = await tx.query<{ name: string }>(
    "SELECT rolname::text AS name FROM pg_catalog.pg_roles WHERE rolname = ANY ($1::text[])",
    [input.appRoles],
  );
  const present = new Set(known.rows.map((row) => row.name));
  for (const role of new Set(input.appRoles)) {
    if (!present.has(role)) add("app-role-unknown", null, null, role);
  }
  // acting: per app role, every role it can come to act as. Itself; a role it
  // can SET ROLE to (a chain of memberships with the SET option); and a role
  // that some role it acts as can grant it, holding ADMIN OPTION directly or
  // through inherited privileges (the grantor rule GRANT applies), since
  // GRANT owner TO app WITH INHERIT TRUE, SET TRUE is then one statement.
  // Each such role's own memberships are followed in turn. A membership with
  // no option confers nothing and is not followed. An object is reported
  // when any of these roles has its owner's privileges (pg_has_role USAGE:
  // itself, through inheritance, or as a superuser).
  const owned = await tx.query<{ subject: string; role: string }>(
    `WITH RECURSIVE objects (subject, owner) AS (
       SELECT pg_catalog.format('%I.%I', n.nspname, c.relname), c.relowner
         FROM pg_catalog.unnest($1::text[]) AS x(name)
         JOIN pg_catalog.pg_class c ON c.oid = pg_catalog.to_regclass(x.name)
         JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       UNION
       SELECT pg_catalog.format('%I.%I()', n.nspname, p.proname), p.proowner
         FROM pg_catalog.unnest($2::text[]) AS x(name)
         JOIN pg_catalog.pg_proc p ON p.oid = pg_catalog.to_regprocedure(x.name)
         JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
       UNION
       SELECT pg_catalog.format('%I', n.nspname), n.nspowner
         FROM pg_catalog.unnest($3::text[]) AS x(name)
         JOIN pg_catalog.pg_namespace n ON n.oid = pg_catalog.to_regnamespace(x.name)
     ),
     acting (app, role) AS (
       SELECT a.oid, a.oid FROM pg_catalog.pg_roles a WHERE a.rolname = ANY ($4::text[])
       UNION
       SELECT r.app, m.roleid
         FROM acting r
         JOIN pg_catalog.pg_auth_members m
           ON (m.member = r.role AND m.set_option)
           OR (m.admin_option AND pg_catalog.pg_has_role(r.role, m.member, 'USAGE'))
     )
     SELECT o.subject, a.rolname::text AS role
       FROM objects o
       JOIN pg_catalog.pg_roles a ON a.rolname = ANY ($4::text[])
      WHERE EXISTS (
        SELECT 1 FROM acting r WHERE r.app = a.oid AND pg_catalog.pg_has_role(r.role, o.owner, 'USAGE'))
      ORDER BY o.subject COLLATE "C", a.rolname COLLATE "C"`,
    [tables, [...functions], [...schemas], input.appRoles],
  );
  for (const row of owned.rows) add("owner-app-role", null, row.subject, row.role);

  return findings;
}

/**
 * Runs every check in one REPEATABLE READ, READ ONLY transaction and returns
 * the findings, in a fixed order: the barrier; per spec, its column check and
 * each table's triggers and function; the TRUNCATE guard function; ownership;
 * the outbox; the forward checkpoint; the consumer state; index drift, on a
 * flip to Postgres; the app roles.
 * Throws FlipPreflightError before any query when the input is refused, and
 * a SqlError when a statement fails.
 */
export async function flipPreflight(sql: SqlClient, input: FlipPreflightInput): Promise<FlipPreflightResult> {
  const specs = checkInput(input);
  const findings = await sql.transaction(async (tx) => {
    await tx.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY");
    await tx.query("SET LOCAL lock_timeout = '5s'");
    return check(tx, input, specs);
  });
  return { ok: findings.length === 0, findings };
}
