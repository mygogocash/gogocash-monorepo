import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { runPreviewBootstrap, PRECHECK_SQL, POSTCHECK_SQL } from "../preview-bootstrap-runtime.mjs";

const repoRoot = fileURLToPath(new URL("../../../", import.meta.url));
const loaderRequire=createRequire(new URL('../../../apps/migration-loader/package.json',import.meta.url));
const secret = "synthetic-password-never-in-receipt";
function fixturePlan(changes = {}) {
  const principals = Object.fromEntries(["owner", "loader", "verifier"].map(phase => {
    const name = { owner: "postgres", loader: "etl_loader", verifier: "verify_ro" }[phase];
    return [phase, { connectionUsername: `${name}.k660wozwfvzq`, sessionUser: name, executionRole: name }];
  }));
  return { schema: 1, sourceSha: "a".repeat(40), planDigest: "b".repeat(64), applyReady: true,
    target: { logicalDatabase: "gogocash-preview", branch: "main", physicalDatabase: "postgres", host: "aws-ap-southeast-1-2.pg.psdb.cloud", port: 5432, branchSuffix: "k660wozwfvzq" },
    principals, archive: { key: "test/2026-10-15T000000Z.archive.gz" },
    register: { path: "docs/migration/disposition-register.json", status: "any" },
    load: { scope: "all", oplogMode: "oplog-bounds", deferUniques: false }, ...changes };
}
function harness({ fail, changeFacts, changeTls, capabilities = {}, precheck = {}, postcheck = {}, badInputs = false, childExit = {}, closeFails = [], cleanFails = false, transactionAbort = false } = {}) {
  const calls = [];
  const prepared = { validated: !badInputs, archivePath: "/private/fixture/archive.gz", hmacKeyFile: "/private/fixture/hmac", loadOut: "/private/fixture/load", verifyOut: "/private/fixture/verify" };
  const io = {
    async prepareInputs() { calls.push("inputs"); if (fail === "inputs") throw new Error(secret); return prepared; },
    async readCredentials() { calls.push("credentials"); return { owner: secret, loader: secret, verifier: secret }; },
    async connect({ phase, env }) {
      calls.push(`connect:${phase}`);
      assert.equal(env.PGPASSWORD, secret);
      assert.equal(env.PGSSLMODE, "verify-full");
      assert.equal(env.PGHOST, fixturePlan().target.host);
      assert.equal(env.PGDATABASE, "postgres");
      assert.equal(env.PGUSER, fixturePlan().principals[phase].connectionUsername);
      const tls = { encrypted: true, authorized: true, hostnameVerified: true, sniVerified: true, ...changeTls?.(phase) };
      let aborted = false;
      return { tls,
        async query(sql) {
          if (sql.includes("bootstrap:capabilities")) {
            calls.push("capabilities");
            return { rows: [{ role_manifest_compatible: true, role_admin_ready: true, database_grants_ready: true, schema_grants_ready: true, existing_relations_owned: true, existing_functions_reachable: true, ...capabilities }] };
          }
          if (sql.includes("bootstrap:facts")) {
            calls.push(`facts:${phase}`);
            return { rows: [{ database: "postgres", version: 180006, in_recovery: false,
              session_user: fixturePlan().principals[phase].sessionUser, execution_role: fixturePlan().principals[phase].executionRole,
              can_createrole: phase === "owner", role_login: true, role_superuser: false, role_createdb: false, role_replication: false, role_bypassrls: false,
              ...changeFacts?.(phase) }] };
          }
          const id = sql.includes("bootstrap:precheck") ? "precheck" : "postcheck";
          calls.push(id);
          if (fail === id) throw new Error(secret);
          return { rows: [id === "precheck" ? { locked: true, extension_ready: true, schema_count: 10, app_tables: 0, database_create_closed: true, schema_create_closed: true, loader_ownership_cleared: true, ...precheck }
            : { execution_role: "postgres", app_schema_count: 8, database_create_closed: true, schema_create_closed: true, loader_ownership_cleared: true, verifier_select: true, ...postcheck }] };
        },
        async exec(sql) {
          const id = sql.split("\n")[0].replace("-- runtime-file:", "");
          calls.push(id);
          if (sql === "ROLLBACK") { aborted = false; return; }
          if (aborted) throw new Error(secret);
          if (fail === id || (Array.isArray(fail) && fail.includes(id))) {
            aborted = transactionAbort;
            throw new Error(secret);
          }
        },
        async close() { calls.push(`disconnect:${phase}`); if (closeFails.includes(phase)) throw new Error(secret); },
      };
    },
    readSql(file) { return `-- runtime-file:${file}\n${readFileSync(join(repoRoot, file), "utf8")}`; },
    async runChild(request) {
      const phase = request.phase;
      calls.push(phase);
      calls.push({ child: request });
      if (fail === phase) throw new Error(secret);
      return { exitCode: childExit[phase] ?? 0, stdout: secret, stderr: secret };
    },
    async cleanupInputs() { calls.push("inputs-cleanup"); if (cleanFails) throw new Error(secret); },
  };
  return { io, calls, prepared };
}
const phases = calls => calls.filter(item => typeof item === "string");
const SQL = {
  open: "packages/db/roles/etl-load-open.sql", defaults: "packages/db/roles/etl-load-defaults.sql",
  close: "packages/db/roles/etl-load-close.sql", roles: "packages/db/roles/roles.sql", handoff: "packages/db/roles/admin-definer-owner.sql",
};

test("default plan never touches runtime IO or credentials", async () => {
  const io = new Proxy({}, { get() { throw new Error("unexpected runtime IO"); } });
  const result = await runPreviewBootstrap({ plan: fixturePlan(), io, repoRoot });
  assert.equal(result.status, "PLAN");
  assert.equal(result.windowMayBeOpen, false);
});

test("unresolved plans and non-direct principal mappings are blocked without IO", async () => {
  for (const plan of [fixturePlan({ applyReady: false }), fixturePlan({ target: { ...fixturePlan().target, physicalDatabase: "gogocash-preview" } }),
    fixturePlan({ principals: { ...fixturePlan().principals, loader: { ...fixturePlan().principals.loader, executionRole: "postgres" } } })]) {
    const { io, calls } = harness();
    const result = await runPreviewBootstrap({ plan, apply: true, io, repoRoot });
    assert.equal(result.status, "BLOCKED");
    assert.deepEqual(calls, []);
  }
});

test("input validation completes before any database credential read", async () => {
  for (const options of [{ badInputs: true }, { fail: "inputs" }]) {
    const { io, calls } = harness(options);
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.ok(!calls.includes("credentials"));
    assert.equal(result.windowMayBeOpen, false);
    assert.ok(!JSON.stringify(result).includes(secret));
  }
});

test("runtime pins an immutable plan snapshot before the first asynchronous input operation", async () => {
  const plan = fixturePlan();
  const { io } = harness();
  const prepare = io.prepareInputs;
  io.prepareInputs = async argument => {
    const value = await prepare(argument);
    plan.target.host = "different-preview-host.invalid";
    return value;
  };
  const result = await runPreviewBootstrap({ plan, apply: true, io, repoRoot });
  assert.equal(result.status, "PASS");
});

test("all missing initial owner, extension, empty-target and closed-window proofs stop before open", async () => {
  for (const precheck of [{ locked: false }, { extension_ready: false }, { schema_count: 9 }, { app_tables: 1 },
    { database_create_closed: false }, { schema_create_closed: false }, { loader_ownership_cleared: false }]) {
    const { io, calls } = harness({ precheck });
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.equal(result.primaryFailure.phase, "precheck");
    assert.equal(result.windowMayBeOpen, false);
    assert.ok(!calls.includes(SQL.open));
  }
});

test("owner CREATEROLE alone cannot substitute for canonical grant, reassignment and handoff capabilities", async () => {
  for (const key of ["role_manifest_compatible", "role_admin_ready", "database_grants_ready", "schema_grants_ready", "existing_relations_owned", "existing_functions_reachable"]) {
    const { io, calls } = harness({ capabilities: { [key]: false } });
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.equal(result.primaryFailure.phase, "capabilities");
    assert.equal(result.windowMayBeOpen, false);
    assert.ok(!calls.includes(SQL.open));
  }
});

test("preexisting etl_loader ownership of an unrelated public object blocks reassignment before open", async () => {
  const { io, calls } = harness({ precheck: { loader_ownership_cleared: false } });
  const query = io.connect;
  let precheckSql = "";
  io.connect = async options => {
    const session = await query(options);
    const runQuery = session.query;
    session.query = async sql => {
      if (sql.includes("bootstrap:precheck")) {
        precheckSql = sql;
      }
      return runQuery(sql);
    };
    return session;
  };
  const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
  assert.equal(result.status, "FAIL");
  assert.ok(!calls.includes(SQL.open));
  assert.match(precheckSql, /pg_catalog\.pg_shdepend/);
  assert.match(precheckSql, /deptype\s*=\s*'o'/);
  assert.match(precheckSql, /dbid\s*=\s*0/);
});

test("catalog ownership scope includes unrelated types but permits retained canonical default ACLs", async () => {
  const { PGlite } = loaderRequire("@electric-sql/pglite");
  const db = new PGlite();
  try {
    await db.exec(`CREATE ROLE etl_loader LOGIN NOINHERIT; CREATE ROLE verify_ro LOGIN NOINHERIT;
      ${["app_config", "content", "engagement", "spend", "identity", "catalog", "rewards", "money_core", "raw", "sync"].map(name => `CREATE SCHEMA ${name};`).join("\n")}
      ALTER DEFAULT PRIVILEGES FOR ROLE etl_loader GRANT SELECT ON TABLES TO verify_ro;`);
    assert.equal((await db.query(PRECHECK_SQL)).rows[0].loader_ownership_cleared, true);
    await db.exec("CREATE TYPE public.bootstrap_owner_probe AS ENUM ('synthetic'); ALTER TYPE public.bootstrap_owner_probe OWNER TO etl_loader;");
    assert.equal((await db.query(PRECHECK_SQL)).rows[0].loader_ownership_cleared, false);
    await db.exec("REASSIGN OWNED BY etl_loader TO CURRENT_USER;");
    assert.equal((await db.query(POSTCHECK_SQL)).rows[0].loader_ownership_cleared, true);
    const defaults = await db.query("SELECT count(*)::integer AS n FROM pg_default_acl WHERE defaclrole = to_regrole('etl_loader')");
    assert.ok(defaults.rows[0].n > 0);
  } finally { await db.close(); }
});

test("incomplete closure, ownership, verifier grants or app domains never pass postcheck", async () => {
  for (const postcheck of [{ app_schema_count: 7 }, { database_create_closed: false }, { schema_create_closed: false },
    { loader_ownership_cleared: false }, { verifier_select: false }, { execution_role: "unexpected" }]) {
    const { io } = harness({ postcheck });
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.equal(result.primaryFailure, null);
    assert.equal(result.windowMayBeOpen, true);
    assert.equal(result.cleanupFailures[0].phase, "postcheck");
  }
});

test("each exact session identity, primary PG18 and client TLS is checked before any SQL mutation", async () => {
  for (const phase of ["owner", "loader", "verifier"]) {
    for (const changed of [{ database: "wrong" }, { session_user: "metadata" }, { execution_role: "postgres" }, { version: 170001 }, { in_recovery: true }]) {
      if (phase === "owner" && changed.execution_role === "postgres") continue;
      const { io, calls } = harness({ changeFacts: current => current === phase ? changed : {} });
      const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
      assert.equal(result.status, "FAIL");
      assert.ok(!calls.includes(SQL.open));
      assert.equal(result.windowMayBeOpen, false);
    }
    for (const key of ["encrypted", "authorized", "hostnameVerified", "sniVerified"]) {
      const { io, calls } = harness({ changeTls: current => current === phase ? { [key]: false } : {} });
      const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
      assert.equal(result.status, "FAIL");
      assert.ok(!calls.includes(SQL.open));
    }
  }
});

test("canonical open, load, verify, close, regrant and handoff run once in order with clean child environments", async () => {
  const { io, calls, prepared } = harness();
  const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
  assert.equal(result.status, "PASS");
  assert.equal(result.windowMayBeOpen, false);
  const ordered = phases(calls);
  assert.ok(ordered.indexOf("inputs") < ordered.indexOf("credentials"));
  assert.ok(ordered.indexOf("facts:verifier") < ordered.indexOf(SQL.open));
  assert.deepEqual(ordered.filter(id => Object.values(SQL).includes(id) || ["load", "verify", "postcheck"].includes(id)), [SQL.open, SQL.defaults, "load", "verify", SQL.close, SQL.roles, SQL.handoff, "postcheck"]);
  const children = calls.filter(item => typeof item === "object").map(item => item.child);
  assert.equal(children.length, 2);
  for (const child of children) {
    assert.equal(child.command, process.execPath);
    assert.equal(child.cwd, repoRoot);
    assert.equal(child.env.PGPASSWORD, secret);
    assert.equal(child.env.PGSSLROOTCERT, "system");
    assert.ok(!JSON.stringify(child.args).includes(secret));
    assert.equal(child.env.PGUSER, fixturePlan().principals[child.phase === "load" ? "loader" : "verifier"].connectionUsername);
    assert.deepEqual(Object.keys(child.env).sort(), ["PATH", "PGAPPNAME", "PGCONNECT_TIMEOUT", "PGDATABASE", "PGHOST", "PGPASSWORD", "PGPORT", "PGSSLROOTCERT", "PGSSLMODE", "PGUSER"].sort());
    assert.deepEqual(child.args.slice(0, 2), [join(repoRoot, "apps/migration-loader/bin/migration-loader.ts"), child.phase]);
    assert.equal(child.args[child.args.indexOf("--expect-db") + 1], "test");
    assert.equal(child.args[child.args.indexOf("--scope") + 1], "all");
    assert.equal(child.args[child.args.indexOf("--register-status") + 1], "any");
  }
  assert.ok(children[1].args.includes(join(prepared.loadOut, "load-report.json")));
  assert.ok(!JSON.stringify(result).includes(secret));
});

test("a partially committed open is treated as open and always triggers close and grants", async () => {
  const { io, calls } = harness({ fail: SQL.open });
  const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
  assert.equal(result.status, "FAIL");
  assert.equal(result.primaryFailure.phase, "open");
  assert.ok(calls.includes(SQL.close));
  assert.ok(calls.includes(SQL.roles));
  assert.ok(calls.includes(SQL.handoff));
  assert.ok(!calls.includes("load"));
  assert.equal(result.windowMayBeOpen, false);
});

test("load and verify failures retain the primary failure while closing the window", async () => {
  for (const phase of ["load", "verify"]) {
    const { io, calls } = harness({ childExit: { [phase]: 2 } });
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.deepEqual(result.primaryFailure, { phase, code: "CHILD_FAILED" });
    assert.equal(result.windowMayBeOpen, false);
    assert.ok(calls.includes(SQL.close));
    if (phase === "load") assert.ok(!calls.includes("verify"));
  }
});

test("cleanup clears an aborted owner transaction before each next canonical file", async () => {
  for (const failure of [SQL.open, SQL.defaults, SQL.close, SQL.roles]) {
    const { io, calls } = harness({ fail: failure, transactionAbort: true });
    const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.ok(calls.includes(SQL.handoff));
    for (const file of [SQL.close, SQL.roles, SQL.handoff]) {
      const position = calls.indexOf(file);
      assert.equal(calls[position - 1], "ROLLBACK");
    }
    if ([SQL.open, SQL.defaults].includes(failure)) {
      assert.deepEqual(result.cleanupFailures, []);
      assert.equal(result.windowMayBeOpen, false);
    } else assert.deepEqual(result.cleanupFailures.map(item => item.phase), [failure === SQL.close ? "close" : "roles"]);
  }
});

test("primary error and every cleanup uncertainty remain independent with no retries", async () => {
  const { io, calls } = harness({ fail: [SQL.open, SQL.close, SQL.roles], closeFails: ["owner"], cleanFails: true });
  const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
  assert.equal(result.primaryFailure.phase, "open");
  assert.equal(result.windowMayBeOpen, true);
  assert.deepEqual(result.cleanupFailures.map(item => item.phase), ["close", "roles", "disconnect:owner", "inputs-cleanup"]);
  for (const file of [SQL.open, SQL.close, SQL.roles, SQL.handoff]) assert.equal(calls.filter(item => item === file).length, 1);
  assert.ok(!JSON.stringify(result).includes(secret));
});

test("postcheck and session-close failures prevent success without overwriting the primary error", async () => {
  const { io } = harness({ fail: "postcheck", closeFails: ["verifier", "loader"] });
  const result = await runPreviewBootstrap({ plan: fixturePlan(), apply: true, io, repoRoot });
  assert.equal(result.status, "FAIL");
  assert.equal(result.windowMayBeOpen, true);
  assert.equal(result.primaryFailure, null);
  assert.deepEqual(result.cleanupFailures.map(item => item.phase), ["postcheck", "disconnect:verifier", "disconnect:loader"]);
});

test("empty-oplog fallback defers unique DDL and remains follow-up required after verification", async () => {
  const { io, calls } = harness();
  const result = await runPreviewBootstrap({ plan: fixturePlan({ load: { scope: "all", oplogMode: "empty-oplog-fallback", deferUniques: true } }), apply: true, io, repoRoot });
  assert.equal(result.status, "FOLLOW_UP_REQUIRED");
  assert.equal(result.followUpRequired, true);
  assert.equal(result.windowMayBeOpen, false);
  const children = calls.filter(item => typeof item === "object").map(item => item.child);
  assert.ok(children[0].args.includes("--defer-uniques"));
  assert.ok(!children[1].args.includes("--defer-uniques"));
  assert.ok(!children.some(item => item.args.includes("apply-uniques")));
});

test("empty-oplog follow-up remains explicit when load or cleanup fails", async () => {
  for (const fail of ["load", SQL.close]) {
    const { io } = harness({ fail });
    const result = await runPreviewBootstrap({ plan: fixturePlan({ load: { scope: "all", oplogMode: "empty-oplog-fallback", deferUniques: true } }), apply: true, io, repoRoot });
    assert.equal(result.status, "FAIL");
    assert.equal(result.followUpRequired, true);
  }
});
