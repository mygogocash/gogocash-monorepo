// The read models' function owners and every grant around them (W1 Gate-1
// Q8, recommended answer: every read an app role makes goes through a
// SECURITY DEFINER function). A read model is a NOLOGIN owner role, the one
// role that calls its entry points, and the functions the owner owns, each
// declared next to its SQL (src/roles/definers.ts):
//
// - the admin read model (W1 S4a, gap 4): admin_fn_owner owns the session
//   snapshot and its helper (src/ddl/admin-session.ts) and the W1 admin
//   reads (src/ddl/w1-reads.ts); admin_rw calls them;
// - the public read model (W1 S4b): public_fn_owner owns the W1 public reads
//   (src/ddl/w1-public-reads.ts); customer_rw calls them.
//
// Each owner is NOLOGIN and a member of domain_usage only (USAGE on the eight
// D1 schemas). Beyond that it holds USAGE on the bridge schemas its own
// model's functions read (admin: sync; public: none) and SELECT on exactly
// the columns they declare: no table-level privilege, no write, no CREATE,
// no login. Each caller holds EXECUTE on its own model's entry points and
// nothing else: its whole column-grant manifest is empty (Q8). No function
// is declared in two models, so no function has two owners or two callers,
// and a public function's reach never grows with an admin declaration.
//
// - roles/roles.sql carries each model's grants in its own block, between
//   that model's <MARKER> DEFINER GRANTS markers (generateDefinerGrantSql),
//   existence-guarded so the file still applies to an empty database, and in
//   the forms the role diff reads. USAGE on sync is unconditional: roles.sql
//   itself creates the schema, and the role diff defers a missing grant only
//   when its object is absent.
// - roles/admin-definer-owner.sql (generateDefinerOwnerSql) hands every
//   model's functions to that model's owner. roles.sql only adds and never
//   alters, so the hand-off is its own idempotent file, applied by the
//   provider default role after roles.sql. It revokes PUBLIC's EXECUTE on
//   every declared function on each run, and ends with one check over every
//   model that raises, rolling the file back, unless each function that
//   exists is owned by its own model's owner, executable by no role but that
//   owner and its declared callers (PUBLIC included), SECURITY DEFINER exactly
//   as declared, for an entry point pinned to DEFINER_SEARCH_PATH, written in
//   its declared language and carrying its declared body (by md5). The role
//   diff reads neither owners nor PUBLIC's grants, so this check is what
//   proves the hand-off's result.
//
// After the hand-off the applier no longer owns the functions. A non-superuser
// applier's re-applied GRANT EXECUTE is then refused (42501) and swallowed:
// the grant made before the hand-off stands (ALTER ... OWNER TO carries the
// ACL over), and roles:diff still reports one that is truly missing. Each
// owner's own EXECUTE entry, which the hand-off leaves in each ACL, is
// declared too, so the diff reads it as intended.
//
// node src/cli/generate-admin-definers.ts writes every artefact; --check
// fails when one is stale. The CLI and the hand-off file keep their W1 S4a
// names, which the runbooks cite, though they now cover both read models.

import { createHash } from "node:crypto";

import { ADMIN_SESSION_DEFINERS } from "../ddl/admin-session.ts";
import { quoteIdent } from "../ddl/identifiers.ts";
import { W1_PUBLIC_READ_DEFINERS } from "../ddl/w1-public-reads.ts";
import { W1_READ_DEFINERS } from "../ddl/w1-reads.ts";
import { BRIDGE_SCHEMAS } from "./bridge-rw-grants.ts";
import { DEFINER_SEARCH_PATH, type DefinerCaller, type DefinerFunction } from "./definers.ts";

/** The NOLOGIN role that owns every function the admin read model runs (roles/roles.sql). */
export const ADMIN_FUNCTION_OWNER = "admin_fn_owner";

/** The NOLOGIN role that owns every W1 public read function (roles/roles.sql; W1 S4b). */
export const PUBLIC_FUNCTION_OWNER = "public_fn_owner";

/** A read model: the NOLOGIN role that owns its functions, the one role that calls their entry points, and its roles.sql block. */
export interface DefinerReadModel {
  /** Its roles.sql block lies between "-- BEGIN <marker> DEFINER GRANTS" and "-- END <marker> DEFINER GRANTS". */
  readonly marker: "ADMIN" | "PUBLIC";
  /** The NOLOGIN role that owns every function of the model and reads exactly their declared columns. */
  readonly owner: string;
  /** The one role that may EXECUTE the model's entry points. */
  readonly caller: DefinerCaller;
  /** Every function the owner owns, in creation order: entry points and helpers. */
  readonly functions: readonly DefinerFunction[];
}

/** The admin read model (W1 S4a): the session snapshot, its helper and the W1 admin reads, called by admin_rw. */
export const ADMIN_READ_MODEL: DefinerReadModel = {
  marker: "ADMIN",
  owner: ADMIN_FUNCTION_OWNER,
  caller: "admin_rw",
  functions: [...ADMIN_SESSION_DEFINERS, ...W1_READ_DEFINERS],
};

/** The public read model (W1 S4b): the W1 public reads, called by customer_rw. */
export const PUBLIC_READ_MODEL: DefinerReadModel = {
  marker: "PUBLIC",
  owner: PUBLIC_FUNCTION_OWNER,
  caller: "customer_rw",
  functions: [...W1_PUBLIC_READ_DEFINERS],
};

/** Every read model, in the order roles.sql holds their blocks and the hand-off takes their functions. */
export const READ_MODELS: readonly DefinerReadModel[] = [ADMIN_READ_MODEL, PUBLIC_READ_MODEL];

/** What admin_rw may do in the admin read model: call the entry points, read nothing. */
export interface AdminRwGrantManifest {
  /** The entry points the caller may EXECUTE, as signatures, in declaration order. */
  readonly execute: readonly string[];
  /** The caller's column grants, keyed by "schema.table": none under Q8. */
  readonly columns: Readonly<Record<string, readonly string[]>>;
}

/** What a read model's caller may do: admin_rw's shape, for any model. */
export type CallerGrantManifest = AdminRwGrantManifest;

/** What a read model's owner holds beyond domain_usage's USAGE and its own functions. */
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
/** A relation's schema or table, or a column, as the declarations spell it: a plain identifier, camelCase kept. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** The pseudo-roles a grant cannot name. pg_ roles are PostgreSQL's own and never ours. */
const RESERVED_ROLES: ReadonlySet<string> = new Set(["public", "current_user", "session_user", "current_role"]);

/** A role the grants can name: lower-case, not a pseudo-role and not a pg_ system role. */
function isRoleName(role: string): boolean {
  return SIMPLE.test(role) && !RESERVED_ROLES.has(role) && !role.startsWith("pg_");
}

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
  if (!IDENTIFIER.test(schema) || !IDENTIFIER.test(table)) {
    throw new AdminDefinerError(`${JSON.stringify(relation)} is not schema.table of plain identifiers`);
  }
  return [schema, table];
}

/** One identifier as roles.sql writes it: bare when PostgreSQL would not fold or reject it, else quoted. */
const emitIdent = (name: string) => (SIMPLE.test(name) && !name.startsWith("__") ? name : quoteIdent(name));
const emitRelation = (relation: string) => relationParts(relation).map(emitIdent).join(".");

/** Refuses a read model the grants could not express exactly. */
function checked(model: DefinerReadModel): DefinerReadModel {
  if (!/^[A-Z]+$/.test(model.marker)) throw new AdminDefinerError(`${JSON.stringify(model.marker)} is not a marker of upper-case letters`);
  for (const role of [model.owner, model.caller]) {
    if (!isRoleName(role)) throw new AdminDefinerError(`${JSON.stringify(role)} is not a role name`);
  }
  if (model.owner === model.caller) throw new AdminDefinerError(`${model.owner} is both owner and caller`);
  const owned = model.functions;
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
      if (caller !== model.caller) throw new AdminDefinerError(`${fn.signature}: caller ${JSON.stringify(caller)} is not ${model.caller}`);
    }
    for (const [relation, columns] of Object.entries(fn.reads)) {
      relationParts(relation);
      if (columns.length === 0) throw new AdminDefinerError(`${fn.signature} declares no column of ${relation}`);
      for (const column of columns) {
        if (!IDENTIFIER.test(column)) throw new AdminDefinerError(`${fn.signature} declares a column that is not a plain identifier: ${JSON.stringify(column)}`);
      }
    }
  }
  return model;
}

/** A read model's caller grants: EXECUTE on its entry points, in declaration order, and no column (Q8). */
export function callerGrantManifest(model: DefinerReadModel): CallerGrantManifest {
  return {
    execute: checked(model)
      .functions.filter((fn) => fn.callers.includes(model.caller))
      .map((fn) => fn.signature),
    columns: {},
  };
}

/** A read model's owner grants: USAGE on the bridge schemas its functions read, SELECT on their declared columns. */
export function ownerGrantManifest(model: DefinerReadModel): FunctionOwnerGrantManifest {
  const columns = new Map<string, string[]>();
  for (const fn of checked(model).functions) {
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
 * The block roles.sql carries between a read model's DEFINER GRANTS markers:
 * USAGE on the bridge schemas its functions read (none for the public
 * model), then one DO block of existence-guarded grants (the owner's column
 * SELECTs, the caller's EXECUTE, the owner's own EXECUTE). Safe on an empty
 * database.
 */
export function generateDefinerGrantSql(model: DefinerReadModel): string {
  const { owner, caller, functions } = checked(model);
  const grants = ownerGrantManifest(model);
  const lines = [
    "-- Generated by src/cli/generate-admin-definers.ts from the owned-function",
    `-- declarations (src/roles/definers.ts); do not edit by hand. ${owner}`,
    "-- owns these functions once roles/admin-definer-owner.sql has run, and reads",
    `-- exactly these columns. ${caller} executes the entry points and holds no`,
    "-- table or column privilege (W1 Gate-1 Q8). After the hand-off a",
    "-- non-superuser applier's GRANT EXECUTE is refused (42501) and swallowed:",
    "-- the grant made before the hand-off stands, and roles:diff still reports",
    "-- one that is missing.",
  ];
  if (grants.usage.length > 0) lines.push(`GRANT USAGE ON SCHEMA ${grants.usage.join(", ")} TO ${owner};`, "");
  lines.push("DO $$", "BEGIN");
  for (const [relation, columns] of Object.entries(grants.columns)) {
    lines.push(ifRegclass(relation, `GRANT SELECT (${columns.map(quoteIdent).join(", ")}) ON ${emitRelation(relation)} TO ${owner}`));
  }
  for (const fn of functions) {
    for (const each of fn.callers) {
      lines.push(ifRegprocedureSwallowed(fn.signature, `GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${each}`));
    }
  }
  for (const fn of functions) {
    lines.push(ifRegprocedureSwallowed(fn.signature, `GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${owner}`));
  }
  lines.push("END", "$$;");
  return lines.join("\n");
}

const beginMarker = (marker: DefinerReadModel["marker"]) => `-- BEGIN ${marker} DEFINER GRANTS`;
const endMarker = (marker: DefinerReadModel["marker"]) => `-- END ${marker} DEFINER GRANTS`;

function markers(rolesSql: string, marker: DefinerReadModel["marker"]): { begin: number; end: number } | null {
  const BEGIN = beginMarker(marker);
  const END = endMarker(marker);
  const begin = rolesSql.indexOf(BEGIN);
  const end = rolesSql.indexOf(END);
  if (begin < 0 || end < begin || rolesSql.indexOf(BEGIN, begin + 1) >= 0 || rolesSql.indexOf(END, end + 1) >= 0) {
    return null;
  }
  return { begin, end };
}

/** The block currently embedded in `rolesSql` between `marker`'s DEFINER GRANTS markers, or null when those markers are missing. */
export function extractDefinerGrantSql(rolesSql: string, marker: DefinerReadModel["marker"]): string | null {
  const at = markers(rolesSql, marker);
  return at === null ? null : rolesSql.slice(at.begin + beginMarker(marker).length, at.end).trim();
}

/** `rolesSql` with `block` between `marker`'s DEFINER GRANTS markers. */
export function spliceDefinerGrantSql(rolesSql: string, marker: DefinerReadModel["marker"], block: string): string {
  const at = markers(rolesSql, marker);
  if (at === null) throw new AdminDefinerError(`roles.sql has no single pair of ${marker} DEFINER GRANTS markers`);
  return `${rolesSql.slice(0, at.begin + beginMarker(marker).length)}\n${block}\n${rolesSql.slice(at.end)}`;
}

/**
 * One function's hand-off to `owner`. PUBLIC loses EXECUTE every time,
 * whoever owns the function (a later GRANT ... TO PUBLIC made through the
 * owner is repaired); the rest runs only while `owner` does not own it yet.
 */
function handOff(fn: DefinerFunction, owner: string): string {
  const schema = signatureSchema(fn.signature);
  return [
    `  IF to_regprocedure('${fn.signature}') IS NOT NULL THEN`,
    `    REVOKE ALL ON FUNCTION ${fn.signature} FROM PUBLIC;`,
    "    IF (SELECT p.proowner FROM pg_catalog.pg_proc AS p",
    `         WHERE p.oid = to_regprocedure('${fn.signature}'))`,
    `       <> (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = '${owner}') THEN`,
    ...fn.callers.map((caller) => `      GRANT EXECUTE ON FUNCTION ${fn.signature} TO ${caller};`),
    `      GRANT CREATE ON SCHEMA ${schema} TO ${owner};`,
    `      ALTER FUNCTION ${fn.signature} OWNER TO ${owner};`,
    `      REVOKE CREATE ON SCHEMA ${schema} FROM ${owner};`,
    "    END IF;",
    "  END IF;",
  ].join("\n");
}

/** The md5 of a function body as md5(pg_proc.prosrc) computes it: the closing check's expected value, emitted as a literal. */
function bodyMd5(body: string): string {
  return createHash("md5").update(body, "utf8").digest("hex");
}

/**
 * The hand-off's closing check: one static query over every model's
 * declarations. Each row is a literal from the generator (the signature, the
 * `definer` flag, the model's owner, the callers, the language and the md5 of
 * the body); nothing is built from catalog text. Every declared function that
 * exists must be owned by its own model's owner, executable by no role but
 * that owner and its declared callers (PUBLIC included), closed to PUBLIC,
 * SECURITY DEFINER exactly when declared so, written in its declared language,
 * carrying its declared body and, for an entry point, pinned to exactly
 * DEFINER_SEARCH_PATH. Anything else raises, so the whole transaction rolls
 * back; a function not created yet is named in a WARNING.
 */
function closingCheck(models: readonly DefinerReadModel[]): string[] {
  const owners = models.map((model) => model.owner).join(", ");
  const rows = models.flatMap((model) =>
    model.functions.map(
      (fn) =>
        `            ('${fn.signature}', ${fn.definer}, '${model.owner}', ARRAY[${fn.callers.map((caller) => `'${caller}'`).join(", ")}]::text[], '${fn.language}', '${bodyMd5(fn.body)}')`,
    ),
  );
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
    rows.join(",\n"),
    "         ) AS d (signature, definer, owner, callers, lang, body_md5)",
    "    LEFT JOIN pg_catalog.pg_proc AS p ON p.oid = to_regprocedure(d.signature)",
    "    LEFT JOIN LATERAL (",
    "      SELECT concat_ws('; ',",
    "               CASE WHEN p.proowner IS DISTINCT FROM (SELECT r.oid FROM pg_catalog.pg_roles AS r WHERE r.rolname = d.owner)",
    "                    THEN 'owned by ' || pg_catalog.pg_get_userbyid(p.proowner) END,",
    "               CASE WHEN pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') THEN 'PUBLIC may call it' END,",
    "               (SELECT 'EXECUTE granted to ' || string_agg(DISTINCT pg_catalog.pg_get_userbyid(a.grantee)::text, ', ' ORDER BY pg_catalog.pg_get_userbyid(a.grantee)::text)",
    "                  FROM pg_catalog.aclexplode(p.proacl) AS a",
    "                 WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> 0 AND a.grantee <> p.proowner",
    "                   AND pg_catalog.pg_get_userbyid(a.grantee)::text <> ALL (d.callers)),",
    "               CASE WHEN p.prosecdef IS DISTINCT FROM d.definer THEN 'prosecdef ' || p.prosecdef END,",
    `               CASE WHEN d.definer AND p.proconfig IS DISTINCT FROM ARRAY['search_path=${DEFINER_SEARCH_PATH}']`,
    "                    THEN 'proconfig ' || COALESCE(p.proconfig::text, 'unset') END,",
    "               CASE WHEN p.prolang IS DISTINCT FROM (SELECT l.oid FROM pg_catalog.pg_language AS l WHERE l.lanname = d.lang)",
    "                    THEN 'language ' || (SELECT l.lanname FROM pg_catalog.pg_language AS l WHERE l.oid = p.prolang) || ' is not ' || d.lang END,",
    "               CASE WHEN md5(p.prosrc) IS DISTINCT FROM d.body_md5 THEN 'body is not as declared' END) AS faults",
    "       WHERE p.oid IS NOT NULL",
    "    ) AS f ON true;",
    "  IF missing IS NOT NULL THEN",
    "    RAISE WARNING 'definer hand-off: not created yet, so not handed off: %', missing;",
    "  END IF;",
    "  IF wrong IS NOT NULL THEN",
    "    RAISE EXCEPTION 'definer hand-off: not as declared: %', wrong",
    `      USING HINT = 'Each must be owned by its read model owner (${owners}), executable only by its owner and its callers, closed to PUBLIC, prosecdef and language as declared, its body as declared, and an entry point pinned to search_path=${DEFINER_SEARCH_PATH}.';`,
    "  END IF;",
    "END",
    "$$;",
  ];
}

/** Refuses a set of read models the hand-off could not keep apart: each owner, marker and function belongs to one model. */
function checkedModels(models: readonly DefinerReadModel[]): readonly DefinerReadModel[] {
  if (models.length === 0) throw new AdminDefinerError("no read model is declared");
  const callers = new Set<string>(models.map((model) => model.caller));
  const owners = new Set<string>();
  const marks = new Set<string>();
  const signatures = new Set<string>();
  for (const model of models) {
    checked(model);
    if (callers.has(model.owner)) throw new AdminDefinerError(`${model.owner} is a read model's caller, so it cannot own one`);
    if (owners.has(model.owner)) throw new AdminDefinerError(`${model.owner} owns two read models`);
    owners.add(model.owner);
    if (marks.has(model.marker)) throw new AdminDefinerError(`${model.marker} marks two read models`);
    marks.add(model.marker);
    for (const fn of model.functions) {
      if (signatures.has(fn.signature)) throw new AdminDefinerError(`${fn.signature} is declared in two read models`);
      signatures.add(fn.signature);
    }
  }
  return models;
}

/** roles/admin-definer-owner.sql: the idempotent ownership hand-off of every read model and its closing check, one transaction. */
export function generateDefinerOwnerSql(models: readonly DefinerReadModel[] = READ_MODELS): string {
  const all = checkedModels(models);
  return [
    "-- The read models' ownership hand-off (W1 S4a, gap 4; W1 S4b; W1 Gate-1 Q8).",
    "--",
    "-- Generated by src/cli/generate-admin-definers.ts from the owned-function",
    "-- declarations (src/roles/definers.ts); do not edit by hand.",
    "--",
    "-- Hands every function each read model runs to that model's owner, a",
    "-- NOLOGIN role roles.sql creates with SELECT on exactly the columns those",
    "-- functions read (the model's own DEFINER GRANTS block in roles.sql):",
    ...all.map((model, index) => `-- - ${model.marker}: ${model.owner}, whose entry points ${model.caller} calls${index === all.length - 1 ? "." : ";"}`),
    "-- roles.sql only adds and never alters, so the hand-off is this separate",
    "-- file.",
    "--",
    "-- Apply as the provider default role, in one transaction, after the D1",
    "-- draft, etl-load-close.sql and roles.sql, for example",
    "-- `psql -v ON_ERROR_STOP=1 -f admin-definer-owner.sql`, then run the role",
    "-- diff. It is safe to apply again: PUBLIC loses EXECUTE on every function",
    "-- each time, a function its owner already owns keeps it, and a missing one",
    "-- is skipped with a WARNING.",
    "--",
    "-- For each function its owner does not own yet: its caller gets EXECUTE,",
    "-- and ALTER FUNCTION ... OWNER TO moves the function and its ACL to the",
    "-- owner. A non-superuser may do that only if it can SET ROLE to the new",
    "-- owner and the owner has CREATE on the function's schema, and the provider",
    "-- default role holds ADMIN, not SET, on the roles it created. So this file",
    "-- grants the applier SET and INHERIT on every owner (never ADMIN, which it",
    "-- cannot grant back to itself: 0LP01), and an owner CREATE on the schema",
    "-- only around each ALTER, and revokes both before COMMIT: the applier's",
    "-- memberships and every schema ACL end as they began. INHERIT lets the",
    "-- applier act as an owner: revoke PUBLIC's EXECUTE on a function that owner",
    "-- already holds, or give a function that drifted to another owner back to",
    "-- its own. A function owned by a role the applier cannot act for fails the",
    "-- whole file (42501).",
    "--",
    "-- Last, before COMMIT, one check reads back every declared function that",
    "-- exists: owned by its read model's owner; no EXECUTE for PUBLIC, nor for any",
    "-- role but the owner and the declared callers; SECURITY DEFINER exactly as",
    "-- declared; an entry point's proconfig exactly",
    `-- search_path=${DEFINER_SEARCH_PATH}; its language as declared; and the md5 of`,
    "-- its body as declared. Any other state raises, and the whole file rolls back.",
    "-- No dynamic SQL: every name and every md5 is a literal from the declarations.",
    "",
    "BEGIN;",
    "",
    ...all.map((model) => `GRANT ${model.owner} TO CURRENT_USER WITH INHERIT TRUE, SET TRUE;`),
    "",
    "DO $$",
    "BEGIN",
    ...all.flatMap((model) => model.functions.map((fn) => handOff(fn, model.owner))),
    "END",
    "$$;",
    "",
    ...all.map((model) => `REVOKE ${model.owner} FROM CURRENT_USER;`),
    "",
    ...closingCheck(all),
    "",
    "COMMIT;",
    "",
  ].join("\n");
}

// The admin read model's S4a entry points, kept for their importers
// (admin-api test/admin-rw.spec.ts and this package's specs): each is the
// generic function over the admin read model with `owned` as its functions,
// and its output is byte-identical to S4a's.

/** The admin read model with `owned` as its functions. */
const adminModel = (owned: readonly DefinerFunction[]): DefinerReadModel => ({ ...ADMIN_READ_MODEL, functions: owned });

/** Every function admin_fn_owner owns: the session snapshot and its helper, then the W1 reads. */
export function adminOwnedFunctions(): readonly DefinerFunction[] {
  return checked(ADMIN_READ_MODEL).functions;
}

/** admin_rw's grants in the admin read model: EXECUTE on the entry points, no column (Q8). */
export function adminRwGrantManifest(owned: readonly DefinerFunction[] = adminOwnedFunctions()): AdminRwGrantManifest {
  return callerGrantManifest(adminModel(owned));
}

/** admin_fn_owner's grants: USAGE on the bridge schemas it reads, SELECT on the declared columns. */
export function functionOwnerGrantManifest(owned: readonly DefinerFunction[] = adminOwnedFunctions()): FunctionOwnerGrantManifest {
  return ownerGrantManifest(adminModel(owned));
}

/** The block roles.sql carries between the ADMIN DEFINER GRANTS markers. */
export function generateAdminDefinerGrantSql(owned: readonly DefinerFunction[] = adminOwnedFunctions()): string {
  return generateDefinerGrantSql(adminModel(owned));
}

/** The ADMIN DEFINER GRANTS block currently embedded in `rolesSql`, or null when its markers are missing. */
export function extractAdminDefinerGrantSql(rolesSql: string): string | null {
  return extractDefinerGrantSql(rolesSql, "ADMIN");
}

/** `rolesSql` with `block` between the ADMIN DEFINER GRANTS markers. */
export function spliceAdminDefinerGrantSql(rolesSql: string, block: string): string {
  return spliceDefinerGrantSql(rolesSql, "ADMIN", block);
}
