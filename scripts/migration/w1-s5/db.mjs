// The W1 S5 database phases (design 2.5). The preflight reads only. The apply
// sends the texts the plan hashed, in SQL_STEPS order, and only after the
// preflight passes. The post-check proves the functions and column grants that
// roles.sql and the hand-off create.
//
// Every read ends with a marker comment (/* q:name */), and each one starts with
// SELECT or SET, so a preflight can never send DDL. Tests answer the reads by
// marker. No query text includes a value from the credential.
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { quoteIdent } from "../../../packages/db/src/ddl/identifiers.ts";
import { READ_MODELS } from "../../../packages/db/src/roles/admin-definer-grants.ts";
import { SNAPSHOT_QUERY, parseRoleManifest } from "../../../packages/db/src/roles/role-diff.ts";
import { D1_SCHEMAS, RUNTIME_TABLES, SQL_STEPS } from "./plan.mjs";
import { redact } from "./credential.mjs";

const ROLES_FILE = "packages/db/roles/roles.sql";

/** The direct-session settings the kit sets first (G18). One simple query. */
const OPEN =
  "SET application_name='w1-s5-preview'; SET lock_timeout='10s'; SET statement_timeout='300s'; SET idle_in_transaction_session_timeout='60s'";

const FACTS = `SELECT current_setting('server_version_num')::int AS version,
       pg_is_in_recovery() AS in_recovery,
       COALESCE((SELECT r.rolcreaterole FROM pg_roles r WHERE r.rolname = current_user), false) AS can_createrole,
       current_user::text AS applier,
       current_database()::text AS database,
       current_setting('createrole_self_grant', true) AS createrole_self_grant,
       (SELECT s.ssl FROM pg_stat_ssl s WHERE s.pid = pg_backend_pid()) AS ssl /* q:facts */`;

const LOCK =
  "SELECT pg_try_advisory_lock(hashtext('gogocash-w1-s5-preview')) AS locked /* q:lock */";

const ADMIN = `SELECT r.rolname::text AS role, pg_has_role(current_user, r.oid, 'MEMBER WITH ADMIN OPTION') AS admin
  FROM pg_roles r WHERE r.rolname = ANY($1::text[]) /* q:admin */`;

const OWNERS = `SELECT count(*)::int AS missing
  FROM (
    SELECT n.nspowner AS owner FROM pg_namespace n
     WHERE n.nspname = ANY($1::text[]) OR starts_with(n.nspname, 'raw__')
    UNION ALL
    SELECT c.relowner FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE (n.nspname = ANY($1::text[]) OR starts_with(n.nspname, 'raw__'))
       AND c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S')
  ) AS o
 WHERE NOT pg_has_role(current_user, o.owner, 'USAGE') /* q:owners */`;

const LOAD_WINDOW = `SELECT to_regrole('etl_loader') IS NOT NULL AS role_exists,
       (SELECT count(*)::int FROM pg_namespace n WHERE n.nspowner = to_regrole('etl_loader')
          AND (n.nspname = ANY($1::text[]) OR starts_with(n.nspname, 'raw__')))
     + (SELECT count(*)::int FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE c.relowner = to_regrole('etl_loader')
            AND (n.nspname = ANY($1::text[]) OR starts_with(n.nspname, 'raw__')))
     + (SELECT count(*)::int FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE p.proowner = to_regrole('etl_loader')
            AND (n.nspname = ANY($1::text[]) OR starts_with(n.nspname, 'raw__'))) AS owned,
       CASE WHEN to_regrole('etl_loader') IS NULL THEN false
            ELSE has_database_privilege('etl_loader', current_database(), 'CREATE') END AS can_create /* q:load-window */`;

const BRIDGE = `SELECT CASE
         WHEN o.table_name IS NULL THEN EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspname = o.schema_name)
         WHEN o.column_name IS NULL THEN to_regclass(quote_ident(o.schema_name) || '.' || quote_ident(o.table_name)) IS NOT NULL
         ELSE EXISTS (SELECT 1 FROM pg_attribute a
                       WHERE a.attrelid = to_regclass(quote_ident(o.schema_name) || '.' || quote_ident(o.table_name))
                         AND a.attname = o.column_name AND a.attnum > 0 AND NOT a.attisdropped)
       END AS present
  FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS o(schema_name, table_name, column_name, ord)
 ORDER BY o.ord /* q:bridge */`;

const TABLES = `SELECT to_regclass(t.name) IS NOT NULL AS present
  FROM unnest($1::text[]) WITH ORDINALITY AS t(name, ord)
 ORDER BY t.ord /* q:tables */`;

const STEP_FUNCTIONS = `SELECT p.oid IS NOT NULL AS present, md5(p.prosrc) AS body_md5
  FROM unnest($1::text[]) WITH ORDINALITY AS s(sig, ord)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(s.sig)
 ORDER BY s.ord /* q:step-functions */`;

const POST_FUNCTIONS = `SELECT p.oid IS NOT NULL AS present, pg_get_userbyid(p.proowner) AS owner
  FROM unnest($1::text[]) WITH ORDINALITY AS s(sig, ord)
  LEFT JOIN pg_proc p ON p.oid = to_regprocedure(s.sig)
 ORDER BY s.ord /* q:post-functions */`;

const PRIVILEGES = `SELECT c.oid IS NOT NULL AS table_present,
       a.attnum IS NOT NULL AS column_present,
       CASE WHEN a.attnum IS NULL THEN NULL
            ELSE has_column_privilege(d.owner::name, c.oid, a.attnum, 'SELECT') END AS granted
  FROM unnest($1::text[], $2::text[], $3::text[]) WITH ORDINALITY AS d(owner, tbl, col, ord)
  LEFT JOIN pg_class c ON c.oid = to_regclass(d.tbl)
  LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = d.col AND a.attnum > 0 AND NOT a.attisdropped
 ORDER BY d.ord /* q:privileges */`;

const md5 = (text) => createHash("md5").update(text, "utf8").digest("hex");

/** A table name, quoted for to_regclass. The name comes from the definers, never from a credential. */
function qualified(name) {
  const dot = name.indexOf(".");
  return `${quoteIdent(name.slice(0, dot))}.${quoteIdent(name.slice(dot + 1))}`;
}

const objectName = (object) => {
  if (object.column !== null) return `${object.schema}.${object.table}.${object.column}`;
  if (object.table !== null) return `${object.schema}.${object.table}`;
  return object.schema;
};

/** A precondition that stops the run with its exit code. The message names items, never values. */
class Stop extends Error {
  constructor(exitCode, message) {
    super(message);
    this.name = "Stop";
    this.exitCode = exitCode;
  }
}

function bridgeTableSet(bridge) {
  return new Set(bridge.filter((object) => object.table !== null).map((object) => `${object.schema}.${object.table}`));
}

function sourceOf(table, bridgeTables) {
  if (Object.hasOwn(RUNTIME_TABLES, table)) return RUNTIME_TABLES[table];
  if (bridgeTables.has(table)) return "the bridge schema: apply it as its owner first (d4p-run-runbook §6 step 1)";
  return "the D4-P load (d4p-run-runbook §5) or F-S5-2";
}

/** apply: none exist. skip: all exist with the declared bodies. stale: all exist, a body differs. mixed: some exist. */
function stateOf(definers, rows) {
  const present = rows.filter((row) => row.present === true).length;
  if (present === 0) return "apply";
  if (present !== definers.length) return "mixed";
  return definers.every((def, index) => rows[index]?.body_md5 === md5(def.body)) ? "skip" : "stale";
}

const safeCode = (error) =>
  typeof error?.code === "string" && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : "unknown";

function flushNotices(session, io) {
  for (const notice of session.notices()) {
    io.out(`w1-s5: notice: ${notice.severity} ${redact(notice.message)}`);
  }
}

/**
 * Read-only checks, in order. Returns each draft step's state. Throws Stop
 * before any DDL on the first failed precondition.
 */
async function preflight(session, plan, io) {
  const facts = (await session.query(FACTS)).rows[0];
  if (facts.version < 180000 || facts.version >= 190000) {
    throw new Stop(4, "the server is not PostgreSQL 18 (server_version_num 180000 to 189999)");
  }
  if (facts.in_recovery === true) throw new Stop(4, "the server is a replica");
  if (facts.can_createrole !== true) throw new Stop(4, "the applier role lacks CREATEROLE");
  io.out(`w1-s5: server: version_num=${facts.version} applier=${facts.applier} database=${facts.database}`);
  io.out(`w1-s5: info createrole_self_grant=${facts.createrole_self_grant ?? "unset"}`);
  io.out(`w1-s5: info ssl=${facts.ssl === null ? "not reported" : String(facts.ssl)}`);

  const lock = (await session.query(LOCK)).rows[0];
  if (lock?.locked !== true) throw new Stop(4, "the advisory lock is held by another run");
  io.out("w1-s5: lock: held by this session");

  const manifestRoles = parseRoleManifest(plan.texts.get(ROLES_FILE)).roles.map((role) => role.name);
  const admin = (await session.query(ADMIN, [manifestRoles])).rows;
  const lacking = admin.filter((row) => row.admin !== true).map((row) => row.role);
  if (lacking.length > 0) throw new Stop(4, `the applier has no ADMIN OPTION on: ${lacking.join(", ")}`);
  io.out(`w1-s5: admin: ${admin.length} existing manifest roles, all with ADMIN OPTION`);

  const schemas = [...D1_SCHEMAS];
  const blocked = (await session.query(OWNERS, [schemas])).rows[0].missing;
  if (blocked !== 0) throw new Stop(4, `${blocked} objects have an owner the applier cannot use (no USAGE)`);
  io.out("w1-s5: owners: 0 objects without USAGE");

  const load = (await session.query(LOAD_WINDOW, [schemas])).rows[0];
  if (load.role_exists === true && (load.owned > 0 || load.can_create === true)) {
    throw new Stop(4, "close the D4-P load window first (d4p-run-runbook §5 step 5)");
  }
  io.out("w1-s5: load-window: closed");

  const bridge = plan.bridge;
  const bridgeRows = (
    await session.query(BRIDGE, [
      bridge.map((object) => object.schema),
      bridge.map((object) => object.table),
      bridge.map((object) => object.column),
    ])
  ).rows;
  const absent = bridge.filter((_, index) => bridgeRows[index]?.present !== true).map(objectName);
  if (absent.length > 0) {
    throw new Stop(
      4,
      `bridge schema objects are missing: ${absent.join(", ")}; apply the bridge schema as its owner first (d4p-run-runbook §6 step 1; checklist §7 re-sync); the kit never sends that DDL`,
    );
  }
  io.out(`w1-s5: bridge-schema: ${bridge.length} objects present`);
  const bridgeTables = bridgeTableSet(bridge);

  const states = new Map();
  for (const step of SQL_STEPS) {
    if (step.definers === undefined) continue;
    const required = new Set();
    const optional = new Set(Object.keys(RUNTIME_TABLES));
    for (const def of step.definers) {
      for (const table of Object.keys(def.reads)) {
        if (def.language === "sql") required.add(table);
        else optional.add(table);
      }
    }
    const names = [...required, ...[...optional].filter((name) => !required.has(name))];
    if (names.length > 0) {
      const present = (await session.query(TABLES, [names.map(qualified)])).rows;
      names.forEach((name, index) => {
        if (present[index]?.present === true) return;
        if (required.has(name)) throw new Stop(4, `${name} is absent (${sourceOf(name, bridgeTables)})`);
        io.out(`w1-s5: optional ${name}: absent (${sourceOf(name, bridgeTables)})`);
      });
    }
    const sigs = step.definers.map((def) => def.signature);
    const rows = (await session.query(STEP_FUNCTIONS, [sigs])).rows;
    const state = stateOf(step.definers, rows);
    if (state === "stale") {
      throw new Stop(4, `${step.id}: a definer body differs from the draft; no replace step is built`);
    }
    if (state === "mixed") throw new Stop(4, `${step.id}: some of its definers exist and some do not`);
    states.set(step.id, state);
    io.out(`w1-s5: functions ${step.id}: ${state} (${sigs.length} declared)`);
  }
  return states;
}

/** The writes, in SQL_STEPS order. A wrap step gets its own transaction; a self step is sent as its file. */
async function applySteps(session, plan, states, io) {
  for (const step of SQL_STEPS) {
    if (states.get(step.id) === "skip") {
      io.out(`w1-s5: skip ${step.id} (already applied, bodies current)`);
      continue;
    }
    const text = plan.texts.get(step.file);
    try {
      if (step.tx === "wrap") {
        await session.query("BEGIN");
        await session.query(text);
        await session.query("COMMIT");
      } else {
        await session.query(text);
      }
    } catch (error) {
      if (step.tx === "wrap") {
        // Best effort: the failed step's own error is the one reported.
        await session.query("ROLLBACK").catch(() => {});
      }
      flushNotices(session, io);
      io.err(`w1-s5: FAIL ${step.id} sqlstate=${safeCode(error)} ${redact(error.message ?? "")}`);
      return 1;
    }
    io.out(`w1-s5: committed ${step.id}`);
    flushNotices(session, io);
  }
  return 0;
}

/** Every declared function is present and owned by its model, and every declared column is granted. */
async function postCheck(session, plan, io) {
  let failures = 0;
  const fail = (message) => {
    failures += 1;
    io.err(`w1-s5: FAIL post-check: ${message}`);
  };
  const owners = new Map();
  for (const model of READ_MODELS) {
    for (const def of model.functions) owners.set(def.signature, model.owner);
  }
  const sigs = [...owners.keys()];
  const rows = (await session.query(POST_FUNCTIONS, [sigs])).rows;
  sigs.forEach((sig, index) => {
    const row = rows[index];
    if (row?.present !== true) fail(`function missing: ${sig}`);
    else if (row.owner !== owners.get(sig)) fail(`${sig} is owned by ${row.owner}, expected ${owners.get(sig)}`);
  });
  if (failures === 0) io.out(`w1-s5: post-check: ${sigs.length} functions present and owned by their model`);

  const triples = new Map();
  for (const model of READ_MODELS) {
    for (const def of model.functions) {
      for (const [table, columns] of Object.entries(def.reads)) {
        for (const column of columns) {
          triples.set(`${model.owner}|${table}|${column}`, { owner: model.owner, table, column });
        }
      }
    }
  }
  const list = [...triples.values()];
  const grants = (
    await session.query(PRIVILEGES, [
      list.map((triple) => triple.owner),
      list.map((triple) => qualified(triple.table)),
      list.map((triple) => triple.column),
    ])
  ).rows;
  const bridgeTables = bridgeTableSet(plan.bridge);
  const reported = new Set();
  list.forEach((triple, index) => {
    const row = grants[index];
    if (row?.table_present !== true) {
      if (!reported.has(triple.table)) {
        reported.add(triple.table);
        io.out(`w1-s5: optional ${triple.table}: absent (${sourceOf(triple.table, bridgeTables)})`);
      }
    } else if (row.column_present !== true) {
      fail(`declared column missing: ${triple.table}.${triple.column} (owner ${triple.owner})`);
    } else if (row.granted !== true) {
      const hint = Object.hasOwn(RUNTIME_TABLES, triple.table) ? " (re-run db --apply: roles.sql grants it)" : "";
      fail(`${triple.owner} lacks SELECT on ${triple.table}.${triple.column}${hint}`);
    }
  });
  return failures;
}

/**
 * The database phases. `preflight` reads and stops. `apply` runs the preflight,
 * the writes and the post-check. Returns the exit code: 0 ok, 1 a step or the
 * post-check failed, 4 a precondition was not met or a query failed before the first write.
 * The caller ends the session.
 */
export async function runDb({ mode, session, plan, io }) {
  let phase = "open";
  try {
    await session.query(OPEN);
    phase = "preflight";
    const states = await preflight(session, plan, io);
    if (mode === "preflight") {
      io.out("w1-s5: preflight passed; no DDL sent");
      return 0;
    }
    phase = "apply";
    if ((await applySteps(session, plan, states, io)) !== 0) return 1;
    phase = "post-check";
    if ((await postCheck(session, plan, io)) !== 0) return 1;
    io.out(`w1-s5: next: node scripts/migration/w1-s5-preview.mjs roles-diff --expect-target ${plan.target}`);
    return 0;
  } catch (error) {
    if (error instanceof Stop) {
      io.err(`w1-s5: precondition: ${error.message}`);
      return error.exitCode;
    }
    // A query the kit does not expect. Before the first write it is a precondition
    // (4); after it, a failed step (1). The message is redacted before it prints.
    io.err(`w1-s5: FAIL ${phase} sqlstate=${safeCode(error)} ${redact(error?.message ?? "")}`);
    return phase === "apply" || phase === "post-check" ? 1 : 4;
  }
}

/** The evidence files: each written once, mode 0600, into a directory of mode 0700. wx refuses an overwrite. */
function writeEvidence(outDir, files) {
  mkdirSync(outDir, { recursive: true, mode: 0o700 });
  chmodSync(outDir, 0o700);
  for (const [name, text] of files) {
    writeFileSync(join(outDir, name), text, { mode: 0o600, flag: "wx" });
  }
}

const itemNames = (list) =>
  (Array.isArray(list) ? list : []).map((item) => (typeof item === "string" ? item : String(item?.name ?? "?"))).join(", ");

/**
 * roles-diff (design 2.5): one raw read of the role snapshot (one row, one
 * column), then the pure role diff on it. Nothing is written to the database.
 * Returns 0 on PASS, 1 on FAIL, a failed read or a bad snapshot, 2 when the diff
 * rejects its input or the evidence cannot be written. The caller ends the session.
 */
export async function runRolesDiff({ session, providers, outDir, io, roleDiff }) {
  let rows;
  try {
    await session.query(OPEN);
    rows = (await session.query(SNAPSHOT_QUERY, undefined, { raw: true })).rows;
  } catch (error) {
    // Nothing is written here, so a failed read is a failed check (exit 1), as a bad snapshot is.
    io.err(`w1-s5: FAIL roles-diff sqlstate=${safeCode(error)} ${redact(error?.message ?? "")}`);
    return 1;
  }
  if (rows.length !== 1 || rows[0].length !== 1 || typeof rows[0][0] !== "string") {
    io.err("w1-s5: FAIL roles-diff snapshot shape (expected one row and one column)");
    return 1;
  }
  const snapshot = rows[0][0];
  const argv = ["--snapshot", "-", "--json", ...(providers === null ? [] : ["--providers", providers])];
  const captured = [];
  // The diff's own stderr is never printed, because it can name input text.
  const code = roleDiff(argv, { out: (line) => captured.push(line), err: () => {}, stdin: () => snapshot });
  if (code !== 0 && code !== 1) {
    io.err(`w1-s5: refused: the role diff rejected its input (exit ${code})`);
    return 2;
  }
  let report;
  try {
    report = JSON.parse(captured.join("\n"));
  } catch {
    io.err("w1-s5: FAIL roles-diff report unreadable");
    return 1;
  }
  const pass = code === 0 && report.result === "PASS";
  io.out(`w1-s5: roles-diff result: ${pass ? "PASS" : "FAIL"}`);
  io.out(`w1-s5: roles-diff counts: ${Object.entries(report.counts ?? {}).map(([key, value]) => `${key}=${value}`).join(" ")}`);
  io.out(`w1-s5: roles-diff missing_roles: ${itemNames(report.missing_roles)}`);
  io.out(`w1-s5: roles-diff extra_roles: ${itemNames(report.extra_roles)}`);
  if (outDir !== null) {
    try {
      writeEvidence(outDir, [
        ["role-snapshot.json", snapshot],
        ["role-diff.json", `${captured.join("\n")}\n`],
      ]);
    } catch (error) {
      io.err(`w1-s5: refused: evidence not written (${safeCode(error)}); nothing was overwritten`);
      return 2;
    }
    io.out("w1-s5: evidence: role-snapshot.json and role-diff.json written (0600) to the --out directory");
  }
  return pass ? 0 : 1;
}
