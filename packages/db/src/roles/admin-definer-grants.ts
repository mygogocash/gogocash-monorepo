// The admin read model's function owner and every grant around it (W1 S4a,
// gap 4; W1 Gate-1 Q8, recommended answer: every admin_rw read goes through a
// SECURITY DEFINER function). Generated from the owned-function declarations
// (src/roles/definers.ts) of the session snapshot (src/ddl/admin-session.ts)
// and the W1 reads (src/ddl/w1-reads.ts):
//
// - admin_fn_owner, NOLOGIN and a member of domain_usage only (USAGE on the
//   eight D1 schemas), owns every declared function. Beyond that it holds
//   USAGE on the bridge schemas the declarations read (sync) and SELECT on
//   exactly the columns they declare: no table-level privilege, no write, no
//   CREATE, no login.
// - admin_rw holds EXECUTE on the entry points and nothing else. Its whole
//   column-grant manifest is empty (Q8).
// - roles/roles.sql carries the grants, between the ADMIN DEFINER GRANTS
//   markers (generateAdminDefinerGrantSql), existence-guarded so the file
//   still applies to an empty database, and in the forms the role diff reads.
//   USAGE on sync is unconditional: roles.sql itself creates the schema, and
//   the role diff defers a missing grant only when its object is absent.
// - roles/admin-definer-owner.sql (generateAdminDefinerOwnerSql) hands the
//   functions to admin_fn_owner. roles.sql only adds and never alters, so the
//   hand-off is its own idempotent file, applied by the provider default role
//   after roles.sql. It revokes PUBLIC's EXECUTE on every declared function on
//   each run, and ends with a check that raises, rolling the file back,
//   unless each one that exists is owned by admin_fn_owner, closed to PUBLIC,
//   SECURITY DEFINER exactly as declared and, for an entry point, pinned to
//   DEFINER_SEARCH_PATH. The role diff reads neither owners nor PUBLIC's
//   grants, so this check is what proves the hand-off's result.
//
// After the hand-off the applier no longer owns the functions. A non-superuser
// applier's re-applied GRANT EXECUTE is then refused (42501) and swallowed:
// the grant made before the hand-off stands (ALTER ... OWNER TO carries the
// ACL over), and roles:diff still reports one that is truly missing. The
// owner's own EXECUTE entry, which the hand-off leaves in each ACL, is
// declared too, so the diff reads it as intended.
//
// node src/cli/generate-admin-definers.ts writes both artefacts; --check
// fails when either is stale.

import { ADMIN_SESSION_DEFINERS } from "../ddl/admin-session.ts";
import { quoteIdent } from "../ddl/identifiers.ts";
import { W1_READ_DEFINERS } from "../ddl/w1-reads.ts";
import { BRIDGE_SCHEMAS } from "./bridge-rw-grants.ts";
import { DEFINER_SEARCH_PATH, type DefinerFunction } from "./definers.ts";

/** The NOLOGIN role that owns every function the admin read model runs (roles/roles.sql). */
export const ADMIN_FUNCTION_OWNER = "admin_fn_owner";

/** What admin_rw may do in the admin read model: call the entry points, read nothing. */
export interface AdminRwGrantManifest {
  /** The entry points admin_rw may EXECUTE, as signatures, in declaration order. */
  readonly execute: readonly string[];
  /** admin_rw's column grants, keyed by "schema.table": none under Q8. */
  readonly columns: Readonly<Record<string, readonly string[]>>;
}

/** What admin_fn_owner holds beyond domain_usage's USAGE and its own functions. */
export interface FunctionOwnerGrantManifest {
  /** Schemas outside domain_usage's eight on which the owner holds USAGE, sorted. */
  readonly usage: readonly string[];
  /**
   * SELECT columns by "schema.table": relations in the order the declarations
   * first name them, columns in declared order, each once.
   */
  readonly columns: Readonly<Record<string, readonly string[]>>;
}

/** A declaration the generator cannot turn into grants. The message names identifiers only. */
export class AdminDefinerError extends Error {
  constructor(detail: string) {
    super(`admin-definers: ${detail}`);
    this.name = "AdminDefinerError";
  }
}

// Bare argument types only (text, bytea, text[]): the role diff reads a
// signature one word per argument, as pg_get_function_identity_arguments
// spells it.
const SIGNATURE = /^([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\(((?:[a-z][a-z0-9_]*(?:\[\])?)(?:, [a-z][a-z0-9_]*(?:\[\])?)*)?\)$/;
const SIMPLE = /^[a-z_][a-z0-9_]*$/;

/** The schema a "schema.name(args)" signature lives in. */
function signatureSchema(signature: string): string {
  const match = SIGNATURE.exec(signature);
  if (match === null) throw new AdminDefinerError(`${signature} is not schema.name(type, ...)`);
  return match[1]!;
}

/** "schema.table" as its two parts, each as pg_class and pg_namespace spell it. */
function relationParts(relation: string): [schema: string, table: string] {
  const dot = relation.indexOf(".");
  const schema = relation.slice(0, dot);
  const table = relation.slice(dot + 1);
  if (dot <= 0 || table === "" || table.includes(".") || /['"\0]/.test(relation)) {
    throw new AdminDefinerError(`${JSON.stringify(relation)} is not schema.table`);
  }
  return [schema, table];
}

/** One identifier as roles.sql writes it: bare when PostgreSQL would not fold or reject it, else quoted. */
const emitIdent = (name: string) => (SIMPLE.test(name) && !name.startsWith("__") ? name : quoteIdent(name));
const emitRelation = (relation: string) => relationParts(relation).map(emitIdent).join(".");

/** Refuses a declaration set the grants could not express exactly. */
function checked(owned: readonly DefinerFunction[]): readonly DefinerFunction[] {
  if (owned.length === 0) throw new AdminDefinerError("no owned function is declared");
  const seen = new Set<string>();
  for (const fn of owned) {
    signatureSchema(fn.signature);
    if (seen.has(fn.signature)) throw new AdminDefinerError(`${fn.signature} is declared twice`);
    seen.add(fn.signature);
    if (fn.definer !== (fn.callers.length > 0)) {
      throw new AdminDefinerError(`${fn.signature}: an entry point needs callers and a helper has none`);
    }
    for (const caller of fn.callers) {
      if (caller !== "admin_rw") throw new AdminDefinerError(`${fn.signature}: caller ${JSON.stringify(caller)} is not admin_rw`);
    }
    for (const [relation, columns] of Object.entries(fn.reads)) {
      relationParts(relation);
      if (columns.length === 0) throw new AdminDefinerError(`${fn.signature} declares no column of ${relation}`);
      for (const column of columns) {
        if (column === "" || column.includes("\0")) throw new AdminDefinerError(`${fn.signature} declares an empty column of ${relation}`);
      }
    }
  }
  return owned;
}

/** Every function admin_fn_owner owns: the session snapshot and its helper, then the W1 reads. */
export function adminOwnedFunctions(): readonly DefinerFunction[] {
  return checked([...ADMIN_SESSION_DEFINERS, ...W1_READ_DEFINERS]);
}

/** admin_rw's grants in the admin read model: EXECUTE on the entry points, no column (Q8). */
export function adminRwGrantManifest(owned: readonly DefinerFunction[] = adminOwnedFunctions()): AdminRwGrantManifest {
  return {
    execute: checked(owned)
      .filter((fn) => fn.callers.includes("admin_rw"))
      .map((fn) => fn.signature),
    columns: {},
  };
}

/** admin_fn_owner's grants: USAGE on the bridge schemas it reads, SELECT on the declared columns. */
export function functionOwnerGrantManifest(owned: readonly DefinerFunction[] = adminOwnedFunctions()): FunctionOwnerGrantManifest {
  const columns = new Map<string, string[]>();
  for (const fn of checked(owned)) {
    for (const [relation, names] of Object.entries(fn.reads)) {
      const list = columns.get(relation) ?? [];
      for (const name of names) if (!list.includes(name)) list.push(name);
      columns.set(relation, list);
    }
  }
  const bridge: readonly string[] = BRIDGE_SCHEMAS;
  const usage = [...new Set([...columns.keys()].map((relation) => relationParts(relation)[0]))]
    .filter((schema) => bridge.includes(schema))
    .sort();
  return { usage, columns: Object.fromEntries(columns) };
}

function ifRegclass(relation: string, statement: string): string {
  return [`  IF to_regclass('${emitRelation(relation)}') IS NOT NULL THEN`, `    ${statement};`, "  END IF;"].join("\n");
}

function ifRegprocedureSwallowed(signature: string, statement: string): string {
  return [
    `  IF to_regprocedure('${signature}') IS NOT NULL THEN`,
    "    BEGIN",
    `      ${statement};`,
    "    EXCEPTION",
    "      WHEN insufficient_privilege THEN",
    "        NULL;",
    "    END;",
    "  END IF;",
  ].join("\n");
}

/**
 * The block roles.sql carries between the ADMIN DEFINER GRANTS markers: USAGE
 * on the bridge schemas the functions read, then one DO block of
 * existence-guarded grants (the owner's column SELECTs, the callers'
 * EXECUTE, the owner's own EXECUTE). Safe on an empty database.
 */
export function generateAdminDefinerGrantSql(owned: readonly DefinerFunction[] = adminOwnedFunctions()): string {
  const functions = checked(owned);
  const owner = functionOwnerGrantManifest(functions);
  const lines = [
    "-- Generated by src/cli/generate-admin-definers.ts from the owned-function",
    "-- declarations (src/roles/definers.ts); do not edit by hand. admin_fn_owner",
    "-- owns these functions once roles/admin-definer-owner.sql has run, and reads",
    "-- exactly these columns. admin_rw executes the entry points and holds no",
    "-- table or column privilege (W1 Gate-1 Q8). After the hand-off a",
    "-- non-superuser applier's GRANT EXECUTE is refused (42501) and swallowed:",
    "-- the grant made before the hand-off stands, and roles:diff still reports",
    "-- one that is missing.",
  ];
  if (owner.usage.length > 0) lines.push(`GRANT USAGE ON SCHEMA ${owner.usage.join(", ")} TO ${ADMIN_FUNCTION_OWNER};`, "");
  lines.push("DO $$", "BEGIN");
  for (const [relation, columns] of Object.entries(owner.columns)) {
    lines.push(
      ifRegclass(relation, `GRANT SELECT (${columns.map(quoteIdent).join(", ")}) ON ${emitRelation(relation)} TO ${ADMIN_FUNCTION_OWNER}`),
    );
  }
  for (const fn of functions) {
    for (const caller of fn.callers) {
      lines.push(ifRegprocedureSwallowed(fn.signature, `GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${caller}`));
    }
  }
  for (const fn of functions) {
    lines.push(ifRegprocedureSwallowed(fn.signature, `GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${ADMIN_FUNCTION_OWNER}`));
  }
  lines.push("END", "$$;");
  return lines.join("\n");
}

const BEGIN_MARKER = "-- BEGIN ADMIN DEFINER GRANTS";
const END_MARKER = "-- END ADMIN DEFINER GRANTS";

function markers(rolesSql: string): { begin: number; end: number } | null {
  const begin = rolesSql.indexOf(BEGIN_MARKER);
  const end = rolesSql.indexOf(END_MARKER);
  if (begin < 0 || end < begin || rolesSql.indexOf(BEGIN_MARKER, begin + 1) >= 0 || rolesSql.indexOf(END_MARKER, end + 1) >= 0) {
    return null;
  }
  return { begin, end };
}

/** The generated block currently embedded in `rolesSql`, or null when its markers are missing. */
export function extractAdminDefinerGrantSql(rolesSql: string): string | null {
  const at = markers(rolesSql);
  return at === null ? null : rolesSql.slice(at.begin + BEGIN_MARKER.length, at.end).trim();
}

/** `rolesSql` with `block` between the ADMIN DEFINER GRANTS markers. */
export function spliceAdminDefinerGrantSql(rolesSql: string, block: string): string {
  const at = markers(rolesSql);
  if (at === null) throw new AdminDefinerError("roles.sql has no single pair of ADMIN DEFINER GRANTS markers");
  return `${rolesSql.slice(0, at.begin + BEGIN_MARKER.length)}\n${block}\n${rolesSql.slice(at.end)}`;
}

/**
 * One function's hand-off. PUBLIC loses EXECUTE every time, whoever owns the
 * function (a later GRANT ... TO PUBLIC made through the owner is repaired);
 * the rest runs only while admin_fn_owner does not own it yet.
 */
function handOff(fn: DefinerFunction): string {
  const schema = signatureSchema(fn.signature);
  return [
    `  IF to_regprocedure('${fn.signature}') IS NOT NULL THEN`,
    `    REVOKE ALL ON FUNCTION ${fn.signature} FROM PUBLIC;`,
    "    IF (SELECT p.proowner FROM pg_catalog.pg_proc AS p",
    `         WHERE p.oid = to_regprocedure('${fn.signature}'))`,
    `       <> (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = '${ADMIN_FUNCTION_OWNER}') THEN`,
    ...fn.callers.map((caller) => `      GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${caller};`),
    `      GRANT CREATE ON SCHEMA ${schema} TO ${ADMIN_FUNCTION_OWNER};`,
    `      ALTER FUNCTION ${fn.signature} OWNER TO ${ADMIN_FUNCTION_OWNER};`,
    `      REVOKE CREATE ON SCHEMA ${schema} FROM ${ADMIN_FUNCTION_OWNER};`,
    "    END IF;",
    "  END IF;",
  ].join("\n");
}

/**
 * The hand-off's closing check: one static query over the declarations (each
 * signature and its `definer` flag a literal from the generator, nothing
 * built from catalog text). Every declared function that exists must be
 * owned by admin_fn_owner, closed to PUBLIC, SECURITY DEFINER exactly when
 * declared so, and, for an entry point, pinned to exactly DEFINER_SEARCH_PATH.
 * Anything else raises, so the whole transaction rolls back; a function not
 * created yet is named in a WARNING.
 */
function closingCheck(functions: readonly DefinerFunction[]): string[] {
  return [
    "DO $$",
    "DECLARE",
    "  missing text;",
    "  wrong text;",
    "BEGIN",
    "  SELECT string_agg(d.signature, ', ' ORDER BY d.signature) FILTER (WHERE p.oid IS NULL),",
    "         string_agg(d.signature || ' (' || f.faults || ')', ', ' ORDER BY d.signature) FILTER (WHERE f.faults <> '')",
    "    INTO missing, wrong",
    "    FROM (VALUES",
    functions.map((fn) => `            ('${fn.signature}', ${fn.definer})`).join(",\n"),
    "         ) AS d (signature, definer)",
    "    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(d.signature)",
    "    LEFT JOIN LATERAL (",
    "      SELECT concat_ws('; ',",
    `               CASE WHEN p.proowner IS DISTINCT FROM (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = '${ADMIN_FUNCTION_OWNER}')`,
    "                    THEN 'owned by ' || pg_catalog.pg_get_userbyid(p.proowner) END,",
    "               CASE WHEN pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') THEN 'PUBLIC may call it' END,",
    "               CASE WHEN p.prosecdef IS DISTINCT FROM d.definer THEN 'prosecdef ' || p.prosecdef END,",
    `               CASE WHEN d.definer AND p.proconfig IS DISTINCT FROM ARRAY['search_path=${DEFINER_SEARCH_PATH}']`,
    "                    THEN 'proconfig ' || COALESCE(p.proconfig::text, 'unset') END) AS faults",
    "       WHERE p.oid IS NOT NULL",
    "    ) AS f ON true;",
    "  IF missing IS NOT NULL THEN",
    `    RAISE WARNING '${ADMIN_FUNCTION_OWNER} hand-off: not created yet, so not handed off: %', missing;`,
    "  END IF;",
    "  IF wrong IS NOT NULL THEN",
    `    RAISE EXCEPTION '${ADMIN_FUNCTION_OWNER} hand-off: not as declared: %', wrong`,
    `      USING HINT = 'Each must be owned by ${ADMIN_FUNCTION_OWNER}, closed to PUBLIC, prosecdef as declared, and an entry point pinned to search_path=${DEFINER_SEARCH_PATH}.';`,
    "  END IF;",
    "END",
    "$$;",
  ];
}

/** roles/admin-definer-owner.sql: the idempotent ownership hand-off and its closing check, one transaction. */
export function generateAdminDefinerOwnerSql(owned: readonly DefinerFunction[] = adminOwnedFunctions()): string {
  const functions = checked(owned);
  return [
    "-- The admin read model's ownership hand-off (W1 S4a, gap 4; W1 Gate-1 Q8).",
    "--",
    "-- Generated by src/cli/generate-admin-definers.ts from the owned-function",
    "-- declarations (src/roles/definers.ts); do not edit by hand.",
    "--",
    `-- Hands every function the admin read model runs to ${ADMIN_FUNCTION_OWNER}, the`,
    "-- NOLOGIN role roles.sql creates with SELECT on exactly the columns those",
    "-- functions read (the ADMIN DEFINER GRANTS block). roles.sql only adds and",
    "-- never alters, so the hand-off is this separate file.",
    "--",
    "-- Apply as the provider default role, in one transaction, after the D1",
    "-- draft, etl-load-close.sql and roles.sql, for example",
    "-- `psql -v ON_ERROR_STOP=1 -f admin-definer-owner.sql`, then run the role",
    "-- diff. It is safe to apply again: PUBLIC loses EXECUTE on every function",
    `-- each time, a function ${ADMIN_FUNCTION_OWNER} already owns keeps its owner, and a`,
    "-- missing one is skipped with a WARNING.",
    "--",
    "-- For each function the owner does not own yet: its callers get EXECUTE,",
    "-- and ALTER FUNCTION ... OWNER TO moves the function and its ACL to the",
    "-- owner. A non-superuser may do that only if it can SET ROLE to the new",
    "-- owner and the owner has CREATE on the function's schema, and the provider",
    "-- default role holds ADMIN, not SET, on the roles it created. So this file",
    "-- grants the applier SET and INHERIT (never ADMIN, which it cannot grant",
    "-- back to itself: 0LP01) and the owner CREATE on the schema only around",
    "-- each ALTER, and revokes both before COMMIT: the applier's membership and",
    "-- every schema ACL end as they began. INHERIT lets the applier revoke, as",
    "-- the owner, PUBLIC's EXECUTE on a function the owner already holds. A",
    "-- function owned by a role the applier cannot act for fails the whole file",
    "-- (42501).",
    "--",
    "-- Last, before COMMIT, a check reads back every declared function that",
    `-- exists: owned by ${ADMIN_FUNCTION_OWNER}, no EXECUTE for PUBLIC, SECURITY DEFINER`,
    "-- exactly as declared, and an entry point's proconfig exactly",
    `-- search_path=${DEFINER_SEARCH_PATH}. Any other state raises, and the whole file`,
    "-- rolls back. No dynamic SQL: every name is a literal from the declarations.",
    "",
    "BEGIN;",
    "",
    `GRANT ${ADMIN_FUNCTION_OWNER} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;`,
    "",
    "DO $$",
    "BEGIN",
    ...functions.map(handOff),
    "END",
    "$$;",
    "",
    `REVOKE ${ADMIN_FUNCTION_OWNER} FROM CURRENT_USER;`,
    "",
    ...closingCheck(functions),
    "",
    "COMMIT;",
    "",
  ].join("\n");
}
