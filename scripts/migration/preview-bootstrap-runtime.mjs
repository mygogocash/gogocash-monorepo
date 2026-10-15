/** Canonical D4-P bootstrap lifecycle. No authority, provider or credential discovery. */
import { readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseRoleManifest } from "../../packages/db/src/roles/role-diff.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const APP_SCHEMAS = "'app_config','content','engagement','spend','identity','catalog','rewards','money_core'";
const ALL_SCHEMAS = `${APP_SCHEMAS},'raw','sync'`;
export const BOOTSTRAP_SQL_FILES = Object.freeze({
  open: "packages/db/roles/etl-load-open.sql",
  defaults: "packages/db/roles/etl-load-defaults.sql",
  close: "packages/db/roles/etl-load-close.sql",
  roles: "packages/db/roles/roles.sql",
  handoff: "packages/db/roles/admin-definer-owner.sql",
});

export const FACTS_SQL = `SELECT current_database()::text AS database,
  session_user::text AS session_user, current_user::text AS execution_role,
  current_setting('server_version_num')::integer AS version, pg_is_in_recovery() AS in_recovery,
  r.rolcreaterole AS can_createrole, r.rolcanlogin AS role_login, r.rolsuper AS role_superuser,
  r.rolcreatedb AS role_createdb, r.rolreplication AS role_replication, r.rolbypassrls AS role_bypassrls
  FROM pg_catalog.pg_roles r WHERE r.rolname = current_user /* bootstrap:facts */`;

const CLOSED_WINDOW_SQL = `NOT has_database_privilege('etl_loader', current_database(), 'CREATE') AS database_create_closed,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n
    WHERE (n.nspname IN (${ALL_SCHEMAS}) OR starts_with(n.nspname, 'raw__'))
      AND has_schema_privilege('etl_loader', n.oid, 'CREATE')) AS schema_create_closed,
  NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_shdepend d
    WHERE d.refclassid = 'pg_catalog.pg_authid'::regclass AND d.refobjid = to_regrole('etl_loader')
      AND d.deptype = 'o'
      -- REASSIGN OWNED leaves ALTER DEFAULT PRIVILEGES in place. Canonical
      -- defaults.sql intentionally retains these etl_loader-owned ACL rows.
      AND d.classid <> 'pg_catalog.pg_default_acl'::regclass
      AND (d.dbid = 0 OR d.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()))
  ) AS loader_ownership_cleared`;

/**
 * Canonical roles.sql refuses existing attribute/membership drift and grants
 * domain_usage memberships. Open/defaults/close need etl_loader ADMIN; handoff
 * temporarily grants INHERIT/SET on its two owners. ADMIN on exactly those four
 * existing roles proves those grant paths; absent roles are created by the
 * already-checked CREATEROLE applier. This query never grants a capability.
 * Existing relations conservatively require ownership privileges, rather than
 * guessing every possible column-level GRANT OPTION combination.
 */
export const OWNER_CAPABILITIES_SQL = `WITH expected AS (
  SELECT * FROM jsonb_to_recordset($1::jsonb) AS e(name text, can_login boolean, can_inherit boolean,
    can_superuser boolean, can_createdb boolean, can_createrole boolean, can_replication boolean, can_bypassrls boolean)
)
SELECT NOT EXISTS (
  SELECT 1 FROM expected e JOIN pg_catalog.pg_roles r ON r.rolname = e.name
  WHERE r.rolcanlogin IS DISTINCT FROM e.can_login OR r.rolinherit IS DISTINCT FROM e.can_inherit
    OR r.rolsuper IS DISTINCT FROM e.can_superuser OR r.rolcreatedb IS DISTINCT FROM e.can_createdb
    OR r.rolcreaterole IS DISTINCT FROM e.can_createrole OR r.rolreplication IS DISTINCT FROM e.can_replication
    OR r.rolbypassrls IS DISTINCT FROM e.can_bypassrls
    OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members a JOIN pg_catalog.pg_roles g ON g.oid = a.roleid
      WHERE a.member = r.oid AND (g.rolname <> 'domain_usage' OR a.admin_option OR a.set_option OR NOT a.inherit_option))
) AS role_manifest_compatible,
NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_roles r
  WHERE r.rolname IN ('domain_usage','etl_loader','admin_fn_owner','public_fn_owner')
    AND NOT pg_has_role(current_user, r.oid, 'MEMBER WITH ADMIN OPTION')
) AS role_admin_ready,
(SELECT pg_has_role(current_user, d.datdba, 'USAGE')
    OR has_database_privilege(current_user, d.oid, 'CREATE WITH GRANT OPTION')
  FROM pg_catalog.pg_database d WHERE d.datname = current_database()) AS database_grants_ready,
NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_namespace n
  WHERE (n.nspname IN (${ALL_SCHEMAS}) OR n.nspname LIKE 'raw__%')
    AND NOT (pg_has_role(current_user, n.nspowner, 'USAGE')
      OR (has_schema_privilege(current_user, n.oid, 'USAGE WITH GRANT OPTION')
        AND (n.nspname NOT IN (${ALL_SCHEMAS}) OR has_schema_privilege(current_user, n.oid, 'CREATE WITH GRANT OPTION'))))
) AS schema_grants_ready,
NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE (n.nspname IN (${ALL_SCHEMAS}) OR n.nspname LIKE 'raw__%') AND c.relkind IN ('r','p','v','m','f','S')
    AND NOT pg_has_role(current_user, c.relowner, 'USAGE')
) AS existing_relations_owned,
NOT EXISTS (
  SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
  WHERE (n.nspname IN (${ALL_SCHEMAS}) OR n.nspname LIKE 'raw__%')
    AND NOT (pg_has_role(current_user, p.proowner, 'USAGE')
      OR (p.proowner IN (to_regrole('admin_fn_owner'),to_regrole('public_fn_owner'))
        AND pg_has_role(current_user, p.proowner, 'MEMBER WITH ADMIN OPTION')))
) AS existing_functions_reachable /* bootstrap:capabilities */`;

export const PRECHECK_SQL = `SELECT pg_try_advisory_lock(hashtext('gogocash-preview-bootstrap')) AS locked,
  EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_trgm') AS extension_ready,
  (SELECT count(*)::integer FROM pg_catalog.pg_namespace WHERE nspname IN (${ALL_SCHEMAS})) AS schema_count,
  (SELECT count(*)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (${APP_SCHEMAS}) AND c.relkind IN ('r','p')) AS app_tables,
  ${CLOSED_WINDOW_SQL} /* bootstrap:precheck */`;

export const POSTCHECK_SQL = `SELECT current_user::text AS execution_role,
  (SELECT count(DISTINCT n.nspname)::integer FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN (${APP_SCHEMAS}) AND c.relkind IN ('r','p')) AS app_schema_count,
  NOT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE (n.nspname IN (${ALL_SCHEMAS}) OR starts_with(n.nspname, 'raw__'))
      AND c.relkind IN ('r','p') AND NOT has_table_privilege('verify_ro', c.oid, 'SELECT')) AS verifier_select,
  ${CLOSED_WINDOW_SQL} /* bootstrap:postcheck */`;

class Refusal extends Error {
  constructor(code) { super(code); this.code = code; }
}
const requireThat = (condition, code = "PRECONDITION_FAILED") => { if (!condition) throw new Refusal(code); };
const closed = facts => facts?.database_create_closed === true && facts.schema_create_closed === true && facts.loader_ownership_cleared === true;
const freeze = value => {
  if (value && typeof value === "object") {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
};

/** Additional defence after the policy and Gate 2 checks performed by the CLI. */
function usablePlan(plan) {
  if (plan?.applyReady !== true) return false;
  const t = plan.target;
  if (t?.logicalDatabase !== "gogocash-preview" || t.branch !== "main" || t.physicalDatabase !== "postgres" ||
      t.host !== "aws-ap-southeast-1-2.pg.psdb.cloud" || t.port !== 5432 || t.branchSuffix !== "k660wozwfvzq") return false;
  if (plan.register?.path !== "docs/migration/disposition-register.json" || plan.register.status !== "any" || plan.load?.scope !== "all") return false;
  if (!((plan.load.oplogMode === "oplog-bounds" && plan.load.deferUniques === false) ||
        (plan.load.oplogMode === "empty-oplog-fallback" && plan.load.deferUniques === true))) return false;
  for (const phase of ["owner", "loader", "verifier"]) {
    const p = plan.principals?.[phase];
    if (!p || !/^[a-z_][a-z0-9_]{0,62}$/.test(p.sessionUser) || p.executionRole !== p.sessionUser ||
        p.connectionUsername !== `${p.sessionUser}.${t.branchSuffix}`) return false;
    if (phase !== "owner" && p.executionRole !== (phase === "loader" ? "etl_loader" : "verify_ro")) return false;
    if (phase === "owner" && ["etl_loader", "verify_ro"].includes(p.executionRole)) return false;
  }
  return true;
}

/** Only these libpq fields cross a database process boundary; credentials never enter argv. */
function databaseEnv(plan, phase, password) {
  return {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    PGHOST: plan.target.host, PGPORT: String(plan.target.port), PGDATABASE: plan.target.physicalDatabase,
    PGUSER: plan.principals[phase].connectionUsername, PGPASSWORD: password,
    PGSSLMODE: "verify-full", PGSSLROOTCERT: "system", PGAPPNAME: `preview-bootstrap-${phase}`, PGCONNECT_TIMEOUT: "15",
  };
}

export function loaderRequest(plan, prepared, phase, env, repoRoot = REPO_ROOT) {
  const args = [join(repoRoot, "apps/migration-loader/bin/migration-loader.ts"), phase,
    "--archive", prepared.archivePath, "--archive-key", plan.archive.key, "--expect-db", "test", "--target", "psql",
    "--register", join(repoRoot, plan.register.path), "--register-status", "any",
    "--hmac-key-file", prepared.hmacKeyFile, "--scope", "all", "--out", phase === "load" ? prepared.loadOut : prepared.verifyOut];
  if (phase === "load" && plan.load.deferUniques) args.push("--defer-uniques");
  if (phase === "verify") args.push("--load-report", join(prepared.loadOut, "load-report.json"));
  return { phase, command: process.execPath, args, env, cwd: repoRoot };
}

function preparedInputs(prepared) {
  return prepared?.validated === true && ["archivePath", "hmacKeyFile", "loadOut", "verifyOut"].every(key =>
    typeof prepared[key] === "string" && isAbsolute(prepared[key]) && !/[\u0000-\u001f]/.test(prepared[key])) &&
    new Set([prepared.archivePath, prepared.hmacKeyFile, prepared.loadOut, prepared.verifyOut]).size === 4;
}

/**
 * io.prepareInputs validates the pinned archive/meta/register, provenance and HMAC,
 * and runs inert loader argument validation before readCredentials is called.
 * io.connect returns a pinned pg session with query/exec/close and client TLS
 * evidence (encrypted, authorized, hostnameVerified, sniVerified). Backend
 * pg_stat_ssl is deliberately not substituted for the actual client TLS proof.
 * io.runChild suppresses raw child output and returns {exitCode}; raw errors and
 * child output are never returned here. The CLI must call assertApplyAuthority
 * before apply and revalidate source/plan inside its immutable execution image.
 */
export async function runPreviewBootstrap({ plan, apply = false, io, repoRoot = REPO_ROOT } = {}) {
  const result = { status: "PLAN", phases: [], primaryFailure: null, cleanupFailures: [], windowMayBeOpen: false, followUpRequired: false };
  if (!apply) return result;
  try { plan = freeze(structuredClone(plan)); }
  catch { result.status = "BLOCKED"; return result; }
  if (!usablePlan(plan)) { result.status = "BLOCKED"; return result; }
  const sessions = new Map();
  let prepared;
  let credentials;
  let phase = "inputs";
  const record = (id, state) => result.phases.push({ id, result: state });
  const failure = (id, error) => ({ phase: id, code: error instanceof Refusal ? error.code : "OPERATION_FAILED" });
  const perform = async (id, fn) => {
    phase = id;
    try { const value = await fn(); record(id, "PASS"); return value; }
    catch (error) { record(id, "FAIL"); throw error; }
  };
  const clean = async (id, fn) => {
    try { await fn(); record(id, "PASS"); }
    catch (error) { record(id, "FAIL"); result.cleanupFailures.push(failure(id, error)); }
  };
  const sql = id => (io.readSql ?? (file => readFileSync(join(repoRoot, file), "utf8")))(BOOTSTRAP_SQL_FILES[id]);
  try {
    prepared = await perform("inputs", async () => {
      prepared = await io.prepareInputs(plan);
      requireThat(preparedInputs(prepared), "INPUTS_INVALID");
      prepared = Object.freeze({ ...prepared });
      return prepared;
    });
    credentials = await perform("credentials", async () => {
      const value = await io.readCredentials(plan);
      requireThat(["owner", "loader", "verifier"].every(key => typeof value?.[key] === "string" && value[key].length > 0), "CREDENTIALS_INVALID");
      return value;
    });
    for (const principalPhase of ["owner", "loader", "verifier"]) {
      await perform(`preflight:${principalPhase}`, async () => {
        const principal = plan.principals[principalPhase];
        const session = await io.connect({ phase: principalPhase, env: databaseEnv(plan, principalPhase, credentials[principalPhase]), target: plan.target, principal });
        sessions.set(principalPhase, session);
        requireThat(["encrypted", "authorized", "hostnameVerified", "sniVerified"].every(key => session.tls?.[key] === true), "CLIENT_TLS_UNVERIFIED");
        const rows = (await session.query(FACTS_SQL)).rows;
        const facts = rows?.[0];
        requireThat(rows?.length === 1 && facts.database === plan.target.physicalDatabase &&
          facts.session_user === principal.sessionUser && facts.execution_role === principal.executionRole &&
          Number.isInteger(facts.version) && facts.version >= 180000 && facts.version < 190000 && facts.in_recovery === false && facts.role_login === true);
        if (principalPhase === "owner") requireThat(facts.can_createrole === true);
        else requireThat(["can_createrole", "role_superuser", "role_createdb", "role_replication", "role_bypassrls"].every(key => facts[key] === false));
      });
    }
    await perform("capabilities", async () => {
      const roles = parseRoleManifest(sql("roles")).roles.map(role => ({
        name: role.name, can_login: role.attributes.LOGIN, can_inherit: role.attributes.INHERIT,
        can_superuser: role.attributes.SUPERUSER, can_createdb: role.attributes.CREATEDB,
        can_createrole: role.attributes.CREATEROLE, can_replication: role.attributes.REPLICATION, can_bypassrls: role.attributes.BYPASSRLS,
      }));
      requireThat(roles.length > 0);
      const rows = (await sessions.get("owner").query(OWNER_CAPABILITIES_SQL, [JSON.stringify(roles)])).rows;
      requireThat(rows?.length === 1 && ["role_manifest_compatible", "role_admin_ready", "database_grants_ready", "schema_grants_ready", "existing_relations_owned", "existing_functions_reachable"].every(key => rows[0][key] === true));
    });
    await perform("precheck", async () => {
      const rows = (await sessions.get("owner").query(PRECHECK_SQL)).rows;
      requireThat(rows?.length === 1 && rows[0].locked === true && rows[0].extension_ready === true &&
        rows[0].schema_count === 10 && rows[0].app_tables === 0 && closed(rows[0]));
    });
    // open.sql commits schema GRANTs before its database GRANT. Even a rejected
    // invocation may have changed privileges, so close is mandatory from here.
    result.windowMayBeOpen = true;
    result.followUpRequired = plan.load.deferUniques;
    await perform("open", () => sessions.get("owner").exec(sql("open")));
    await perform("defaults", () => sessions.get("owner").exec(sql("defaults")));
    for (const commandPhase of ["load", "verify"]) {
      await perform(commandPhase, async () => {
        const principalPhase = commandPhase === "load" ? "loader" : "verifier";
        const output = await io.runChild(loaderRequest(plan, prepared, commandPhase, databaseEnv(plan, principalPhase, credentials[principalPhase]), repoRoot));
        requireThat(output?.exitCode === 0, "CHILD_FAILED");
      });
    }
  } catch (error) {
    result.primaryFailure = failure(phase, error);
  } finally {
    if (result.windowMayBeOpen) {
      const failuresBefore = result.cleanupFailures.length;
      for (const id of ["close", "roles", "handoff"]) {
        // A canonical file can fail within BEGIN. End that failed transaction
        // before the next independent cleanup step; never retry the mutation.
        await clean(`rollback:${id}`, () => sessions.get("owner").exec("ROLLBACK"));
        await clean(id, () => sessions.get("owner").exec(sql(id)));
      }
      await clean("rollback:postcheck", () => sessions.get("owner").exec("ROLLBACK"));
      await clean("postcheck", async () => {
        const rows = (await sessions.get("owner").query(POSTCHECK_SQL)).rows;
        requireThat(rows?.length === 1 && rows[0].execution_role === plan.principals.owner.executionRole &&
          (result.primaryFailure !== null || rows[0].app_schema_count === 8) && rows[0].verifier_select === true && closed(rows[0]));
      });
      if (result.cleanupFailures.length === failuresBefore) result.windowMayBeOpen = false;
    }
    for (const principalPhase of ["verifier", "loader", "owner"]) {
      const session = sessions.get(principalPhase);
      if (session) await clean(`disconnect:${principalPhase}`, () => session.close());
    }
    if (prepared && io.cleanupInputs) await clean("inputs-cleanup", () => io.cleanupInputs(prepared));
    // Do not retain database passwords in the receipt or a reusable environment.
    credentials = undefined;
  }
  if (result.primaryFailure || result.cleanupFailures.length > 0) result.status = "FAIL";
  else if (plan.load.deferUniques) { result.status = "FOLLOW_UP_REQUIRED"; result.followUpRequired = true; }
  else result.status = "PASS";
  return result;
}
