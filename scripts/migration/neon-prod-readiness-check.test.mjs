import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_PATH = fileURLToPath(
  new URL("./neon-prod-readiness-check.mjs", import.meta.url),
);

const TEST_DIR = path.dirname(SCRIPT_PATH);
const REPO_ROOT = path.resolve(TEST_DIR, "../..");

function makeCanarySecrets() {
  const backupKeyHex = randomBytes(32).toString("hex");
  const holdKeyBase64 = randomBytes(32).toString("base64");
  return {
    poolUser: "canary_pool_user_9182",
    poolPass: "canary_pool_secret_pass_9182",
    poolHost: "ep-canary-secret-pooler.ap-southeast-1.aws.neon.tech",
    directUser: "canary_direct_user_7364",
    directPass: "canary_direct_secret_pass_7364",
    directHost: "ep-canary-secret-direct.ap-southeast-1.aws.neon.tech",
    dbName: "canary_gogocash_db",
    backupKeyHex,
    holdKeyBase64,
    slackTokenPath: "T000CANARY/B000CANARY/secretWebhookToken999",
    heartbeatToken: "canaryHeartbeatToken888",
  };
}

function makeValidEnv(mode = "pre-cutover", canary = makeCanarySecrets()) {
  const postgresUrl = `postgres://${canary.poolUser}:${canary.poolPass}@${canary.poolHost}:5432/${canary.dbName}?sslmode=verify-full&channel_binding=require`;
  const directUrl = `postgres://${canary.directUser}:${canary.directPass}@${canary.directHost}:5432/${canary.dbName}?sslmode=verify-full&channel_binding=require`;
  const env = {
    POSTGRES_URL: postgresUrl,
    POSTGRES_DIRECT_URL: directUrl,
    POSTGRES_BACKUP_KEY: canary.backupKeyHex,
    HOLD_ENCRYPTION_KEY: canary.holdKeyBase64,
    SLACK_ALERT_WEBHOOK_URL: `https://hooks.slack.com/services/${canary.slackTokenPath}`,
    BETTERSTACK_HEARTBEAT_URL: `https://uptime.betterstack.com/api/v1/heartbeat/${canary.heartbeatToken}`,
  };
  if (mode === "cutover") {
    env.POSTGRES_PRODUCTION_ENABLED = "1";
  }
  return { env, canary };
}

const DEFAULT_RUNTIME = ["gogocash_api_a", "gogocash_worker"];

/**
 * Answers the catalog queries of verifyRolePrivileges for the intended role
 * model, with optional drift. Rows are built from the query parameters, so the
 * verifier gets back the roles it asked about, as the real catalog would.
 */
function answerRoleCatalog(sql, params, drift) {
  const missing = new Set(drift.missingRoles ?? []);
  const present = (roles) => roles.filter((role) => !missing.has(role));
  if (sql.includes("relowner")) {
    return { rows: drift.appOwners ?? [] };
  }
  if (sql.includes("aclexplode")) {
    return { rows: drift.oneLoginGrants ?? [] };
  }
  // What the role model does not allow, checked for every app role.
  if (sql.includes("MAINTAIN")) {
    return { rows: drift.forbidden ?? [] };
  }
  // The comparison of the two rotation logins, run while both can log in.
  if (sql.includes("has_column_privilege")) {
    return { rows: drift.slotGaps ?? [] };
  }
  if (sql.includes("'MEMBER'")) {
    // Each app login belongs to the app group, as provisioning leaves it.
    return {
      rows: present(params[0])
        .filter(
          (role) => role !== "gogocash_api_rw" && role !== "gogocash_readonly",
        )
        .map((member_name) => ({
          member_name,
          granted_name: "gogocash_api_rw",
        })),
    };
  }
  if (sql.includes("has_table_privilege")) {
    const writers = new Set(drift.migrationWriters ?? []);
    return {
      rows: present(params[2]).map((rolname) => ({
        rolname,
        can_select: true,
        can_insert: writers.has(rolname),
        can_update: writers.has(rolname),
        can_delete: writers.has(rolname),
        can_truncate: false,
        can_insert_column: writers.has(rolname),
        can_update_column: writers.has(rolname),
      })),
    };
  }
  if (sql.includes("has_schema_privilege")) {
    return {
      rows: present(params[0]).map((rolname) => ({
        rolname,
        schema_usage: true,
        schema_create: rolname === "gogocash_migrator",
        inherits_group: true,
      })),
    };
  }
  if (sql.includes("rolcanlogin")) {
    const superusers = new Set(drift.superusers ?? []);
    const loginOverrides = drift.loginOverrides ?? {};
    return {
      rows: present(params[0]).map((rolname) => ({
        rolname,
        rolsuper: superusers.has(rolname),
        rolcreaterole: false,
        rolcreatedb: false,
        rolreplication: false,
        rolbypassrls: false,
        rolcanlogin: loginOverrides[rolname] ?? rolname !== "gogocash_api_rw",
      })),
    };
  }
  return undefined;
}

function makeMockPool({
  appliedCount,
  versionNum = 190000,
  ssl = true,
  stream,
  drift = {},
}) {
  const queries = [];
  const calls = [];
  const client = {
    ...(stream ? { connection: { stream } } : {}),
    async query(sql, params = []) {
      queries.push(sql);
      calls.push({ sql, params });
      if (sql.includes("BEGIN") || sql.includes("ROLLBACK")) {
        return { rows: [] };
      }
      if (sql.includes("server_version_num")) {
        return { rows: [{ version_num: versionNum }] };
      }
      if (sql.includes("pg_stat_ssl")) {
        return { rows: [{ ssl }] };
      }
      const catalog = answerRoleCatalog(sql, params, drift);
      if (catalog) {
        return catalog;
      }
      if (sql.includes("applied_count")) {
        return { rows: [{ applied_count: appliedCount }] };
      }
      throw new Error(`Unexpected query: ${sql}`);
    },
    release() {},
  };
  return {
    queries,
    calls,
    ended: false,
    async connect() {
      return client;
    },
    async end() {
      this.ended = true;
    },
  };
}

test("parses CLI flags and refuses secrets or URIs passed on argv", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");

  const defaults = mod.parseReadinessArgs([]);
  assert.equal(defaults.mode, "pre-cutover");
  assert.equal(defaults.checkDb, false);
  assert.equal(defaults.maxRotationDays, 90);
  assert.equal(defaults.json, false);
  assert.deepEqual(defaults.runtimeRoles, DEFAULT_RUNTIME);

  const parsed = mod.parseReadinessArgs([
    "--mode=cutover",
    "--check-db",
    "--rotation-owner=krit",
    "--rotation-date=2026-12-01",
    "--max-rotation-days=30",
    "--runtime-roles=gogocash_api_b, gogocash_worker,gogocash_api_b",
    "--json",
  ]);
  assert.deepEqual(parsed, {
    mode: "cutover",
    checkDb: true,
    rotationOwner: "krit",
    rotationDate: "2026-12-01",
    maxRotationDays: 30,
    runtimeRoles: ["gogocash_api_b", "gogocash_worker"],
    json: true,
  });
  assert.deepEqual(
    mod.parseReadinessArgs(["--runtime-roles", "gogocash_api_b"]).runtimeRoles,
    ["gogocash_api_b"],
  );
  for (const args of [
    ["--runtime-roles="],
    ["--runtime-roles", ","],
    ["--runtime-roles=Gogocash_Api"],
    ["--runtime-roles=gogocash_api_a;drop"],
    ["--runtime-roles"],
  ]) {
    assert.throws(() => mod.parseReadinessArgs(args), /runtime role/i);
  }
  // A fixed role of the model is never a runtime login: as one, the app
  // group would be checked for LOGIN instead of NOLOGIN.
  for (const [role, what] of [
    ["gogocash_migrator", "the migrator"],
    ["gogocash_api_rw", "the app group"],
    ["gogocash_readonly", "the read-only role"],
  ]) {
    assert.throws(
      () => mod.parseReadinessArgs([`--runtime-roles=gogocash_api_a,${role}`]),
      {
        message: `Invalid --runtime-roles: ${role} is ${what}, not a runtime role`,
      },
    );
  }

  const secretArgs = [
    ["postgres://user:secret_pass_xyz@ep-host:5432/db?sslmode=verify-full"],
    ["--url=postgresql://user:secret@host/db"],
    ["--password=supersecret"],
    [`--key=${"ab".repeat(32)}`],
    ["--webhook=https://hooks.slack.com/services/T1/B1/SECRET"],
    ["--mode=invalid"],
    ["--unknown-flag"],
  ];
  for (const args of secretArgs) {
    assert.throws(
      () => mod.parseReadinessArgs(args),
      (err) => {
        assert.equal(err instanceof Error, true);
        assert.equal(err.message.includes("secret_pass_xyz"), false);
        assert.equal(err.message.includes("supersecret"), false);
        assert.equal(err.message.includes("ab".repeat(32)), false);
        return true;
      },
    );
  }
});

test("passes offline pre-cutover and cutover checks with zero DB connections and supports key aliases", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");

  const { env } = makeValidEnv("pre-cutover");
  let poolFactoryCalled = false;
  const preResult = await mod.runReadinessCheck({
    env,
    mode: "pre-cutover",
    checkDb: false,
    rotationOwner: "krit",
    rotationDate: "2026-12-01",
    maxRotationDays: 90,
    now: new Date("2026-12-08T00:00:00Z"),
    createPool: () => {
      poolFactoryCalled = true;
      throw new Error("offline mode must never create a pool");
    },
  });
  assert.equal(preResult.ok, true);
  assert.equal(poolFactoryCalled, false);
  // Neon's Launch plan has no IP allow list, so readiness no longer asks for one.
  assert.equal(
    preResult.checks.some((check) => check.name === "POSTGRES_ALLOWED_CIDRS"),
    false,
  );
  assert.equal(
    preResult.checks.every((check) => check.status === "PASS"),
    true,
  );

  // Alias keys (PG_BACKUP_ENCRYPTION_KEY, CALLBACK_HOLD_ENCRYPTION_KEY, OPS_HEARTBEAT_PING_URL)
  const canary = makeCanarySecrets();
  const { env: cutoverBase } = makeValidEnv("cutover", canary);
  const aliasEnv = {
    POSTGRES_URL: cutoverBase.POSTGRES_URL,
    POSTGRES_DIRECT_URL: cutoverBase.POSTGRES_DIRECT_URL,
    POSTGRES_PRODUCTION_ENABLED: "1",
    PG_BACKUP_ENCRYPTION_KEY: canary.backupKeyHex,
    CALLBACK_HOLD_ENCRYPTION_KEY: canary.holdKeyBase64,
    OPS_HEARTBEAT_PING_URL: `https://uptime.betterstack.com/api/v1/heartbeat/${canary.heartbeatToken}`,
  };
  const cutoverResult = await mod.runReadinessCheck({
    env: aliasEnv,
    mode: "cutover",
    checkDb: false,
    rotationOwner: "krit",
    rotationDate: "2026-12-01",
    maxRotationDays: 90,
    now: new Date("2026-12-08T00:00:00Z"),
  });
  assert.equal(cutoverResult.ok, true);
  assert.equal(
    cutoverResult.checks.every((check) => check.status === "PASS"),
    true,
  );
});

test("reports MISSING and FAIL cleanly for every env and rotation check", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");

  // Empty env + missing rotation metadata -> MISSING
  const missingRes = await mod.runReadinessCheck({
    env: {},
    mode: "cutover",
    checkDb: false,
    now: new Date("2026-12-08T00:00:00Z"),
  });
  assert.equal(missingRes.ok, false);
  const byNameMissing = new Map(missingRes.checks.map((c) => [c.name, c]));
  assert.equal(byNameMissing.get("POSTGRES_URL")?.status, "MISSING");
  assert.equal(byNameMissing.get("POSTGRES_DIRECT_URL")?.status, "MISSING");
  assert.equal(
    byNameMissing.get("POSTGRES_PRODUCTION_ENABLED")?.status,
    "MISSING",
  );
  assert.equal(byNameMissing.get("BACKUP_ENCRYPTION_KEY")?.status, "MISSING");
  assert.equal(byNameMissing.get("HOLD_ENCRYPTION_KEY")?.status, "MISSING");
  assert.equal(byNameMissing.has("POSTGRES_ALLOWED_CIDRS"), false);
  assert.equal(byNameMissing.get("ALERT_WEBHOOK")?.status, "MISSING");
  assert.equal(byNameMissing.get("ROTATION_OWNER")?.status, "MISSING");
  assert.equal(byNameMissing.get("ROTATION_DATE")?.status, "MISSING");

  // Invalid / mismatched values -> FAIL
  const badRes = await mod.runReadinessCheck({
    env: {
      // Missing -pooler and weak sslmode
      POSTGRES_URL:
        "postgres://u:p@ep-no-pooler.ap-southeast-1.aws.neon.tech:5432/db?sslmode=require&channel_binding=require",
      // Direct URL mistakenly points at -pooler
      POSTGRES_DIRECT_URL:
        "postgres://u:p@ep-direct-pooler.ap-southeast-1.aws.neon.tech:5432/db?sslmode=verify-full&channel_binding=require",
      // Enabled during pre-cutover
      POSTGRES_PRODUCTION_ENABLED: "1",
      POSTGRES_BACKUP_KEY: "0".repeat(64),
      HOLD_ENCRYPTION_KEY: "not-a-valid-32-byte-key",
      SLACK_ALERT_WEBHOOK_URL: "http://insecure.example/webhook",
    },
    mode: "pre-cutover",
    checkDb: false,
    rotationOwner: "   ",
    rotationDate: "2026-01-01",
    maxRotationDays: 90,
    now: new Date("2026-12-08T00:00:00Z"),
  });
  assert.equal(badRes.ok, false);
  const byNameBad = new Map(badRes.checks.map((c) => [c.name, c]));
  assert.equal(byNameBad.get("POSTGRES_URL")?.status, "FAIL");
  assert.equal(byNameBad.get("POSTGRES_DIRECT_URL")?.status, "FAIL");
  assert.equal(byNameBad.get("POSTGRES_PRODUCTION_ENABLED")?.status, "FAIL");
  assert.equal(byNameBad.get("BACKUP_ENCRYPTION_KEY")?.status, "FAIL");
  assert.equal(byNameBad.get("HOLD_ENCRYPTION_KEY")?.status, "FAIL");
  assert.equal(byNameBad.has("POSTGRES_ALLOWED_CIDRS"), false);
  assert.equal(byNameBad.get("ALERT_WEBHOOK")?.status, "FAIL");
  assert.equal(byNameBad.get("ROTATION_OWNER")?.status, "MISSING");
  assert.equal(byNameBad.get("ROTATION_DATE")?.status, "FAIL");
});

test("verifies --check-db read-only Postgres 19 version, SSL, the role model, and migration count parity", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");
  const expectedCount = mod.countRepoMigrations(REPO_ROOT);
  assert.ok(expectedCount >= 61);

  const { env } = makeValidEnv("pre-cutover");
  const baseOptions = {
    env,
    mode: "pre-cutover",
    checkDb: true,
    rotationOwner: "krit",
    rotationDate: "2026-12-01",
    maxRotationDays: 90,
    now: new Date("2026-12-08T00:00:00Z"),
    repoRoot: REPO_ROOT,
  };
  const healthyPool = makeMockPool({ appliedCount: expectedCount });
  const okResult = await mod.runReadinessCheck({
    ...baseOptions,
    createPool: () => healthyPool,
  });
  assert.equal(okResult.ok, true);
  assert.equal(healthyPool.ended, true);
  assert.equal(healthyPool.queries[0], "BEGIN READ ONLY");
  assert.equal(healthyPool.queries.at(-1), "ROLLBACK");

  const checkMap = new Map(okResult.checks.map((c) => [c.name, c]));
  assert.equal(checkMap.get("DB_VERSION")?.status, "PASS");
  assert.equal(checkMap.get("DB_SSL")?.status, "PASS");
  assert.equal(checkMap.get("DB_ROLES")?.status, "PASS");
  assert.equal(
    checkMap.get("DB_ROLES")?.detail,
    "role model verified on public for 2 runtime role(s)",
  );
  assert.equal(checkMap.get("DB_MIGRATIONS")?.status, "PASS");

  // The roles step is verifyRolePrivileges: it reads login flags, schema
  // access, memberships, the owners, the rotation-pair ACLs, the comparison
  // of the two rotation logins (both can log in here), what the model does
  // not allow and the schema_migrations privileges.
  const roleCalls = healthyPool.calls.filter(({ sql }) =>
    [
      "rolcanlogin",
      "has_schema_privilege",
      "'MEMBER'",
      "relowner",
      "aclexplode",
      "has_column_privilege",
      "MAINTAIN",
      "has_table_privilege",
    ].some((marker) => sql.includes(marker)),
  );
  assert.equal(roleCalls.length, 8);
  const flagsCall = roleCalls.find(({ sql }) => sql.includes("rolcanlogin"));
  for (const role of DEFAULT_RUNTIME) {
    assert.equal(flagsCall.params[0].includes(role), true, role);
  }
  const callWith = (marker) =>
    roleCalls.find(({ sql }) => sql.includes(marker)).params;
  const pair = ["gogocash_api_a", "gogocash_api_b"];
  assert.deepEqual(callWith("aclexplode"), ["public", pair]);
  assert.deepEqual(callWith("has_column_privilege"), ["public", pair]);
  // Every app role, the logins not named as runtime roles included.
  const appRoles = [
    "gogocash_api_rw",
    "gogocash_readonly",
    ...DEFAULT_RUNTIME,
    "gogocash_api",
    "gogocash_api_b",
  ];
  assert.deepEqual(callWith("relowner"), ["public", appRoles]);
  assert.deepEqual(callWith("MAINTAIN"), [
    "public",
    appRoles,
    "gogocash_readonly",
  ]);
  assert.deepEqual(
    roleCalls.find(({ params }) => params[1] === "schema_migrations").params,
    ["public", "schema_migrations", appRoles],
  );

  // After a rotation the API runs on slot B: --runtime-roles names it.
  const rotatedPool = makeMockPool({
    appliedCount: expectedCount,
    drift: { missingRoles: ["gogocash_api_a"] },
  });
  const rotatedResult = await mod.runReadinessCheck({
    ...baseOptions,
    runtimeRoles: ["gogocash_api_b", "gogocash_worker"],
    createPool: () => rotatedPool,
  });
  assert.equal(rotatedResult.ok, true);
  assert.equal(
    rotatedResult.checks.find((c) => c.name === "DB_ROLES")?.detail,
    "role model verified on public for 2 runtime role(s)",
  );
  // Without the flag the same catalog fails: the default slot A is gone.
  const defaultOnRotated = await mod.runReadinessCheck({
    ...baseOptions,
    createPool: () =>
      makeMockPool({
        appliedCount: expectedCount,
        drift: { missingRoles: ["gogocash_api_a"] },
      }),
  });
  assert.equal(
    defaultOnRotated.checks.find((c) => c.name === "DB_ROLES")?.detail,
    "1 role violation(s): Missing required role gogocash_api_a",
  );

  // Unhealthy DB: PG 17, SSL off, migration drift, and six role violations
  // of which the detail shows the first five.
  const unhealthyPool = makeMockPool({
    appliedCount: expectedCount - 2,
    versionNum: 170004,
    ssl: false,
    drift: {
      loginOverrides: { gogocash_api_rw: true },
      missingRoles: ["gogocash_worker"],
      superusers: ["gogocash_api_a"],
      oneLoginGrants: [
        {
          relname: "admin_access_requests",
          relkind: "r",
          grantee: "gogocash_api_a",
          privileges: ["DELETE", "INSERT", "SELECT", "UPDATE"],
        },
      ],
      // The same grant seen by the comparison of the two logins: reported
      // once, as the direct grant above.
      slotGaps: ["DELETE", "INSERT", "SELECT", "UPDATE"].map((privilege) => ({
        relname: "admin_access_requests",
        relkind: "r",
        holder: "gogocash_api_a",
        privilege,
        columns: privilege === "DELETE" ? null : ["id", "status"],
        columns_total: privilege === "DELETE" ? null : "2",
      })),
      migrationWriters: ["gogocash_api_rw", "gogocash_api_a"],
    },
  });
  const badDbResult = await mod.runReadinessCheck({
    ...baseOptions,
    createPool: () => unhealthyPool,
  });
  assert.equal(badDbResult.ok, false);
  const badMap = new Map(badDbResult.checks.map((c) => [c.name, c]));
  assert.equal(badMap.get("DB_VERSION")?.status, "FAIL");
  assert.equal(badMap.get("DB_SSL")?.status, "FAIL");
  assert.equal(badMap.get("DB_ROLES")?.status, "FAIL");
  assert.equal(
    badMap.get("DB_ROLES")?.detail,
    [
      "6 role violation(s): Role gogocash_api_rw must be NOLOGIN",
      "Missing required role gogocash_worker",
      "Role gogocash_api_a holds elevated cluster privilege",
      "Table public.admin_access_requests grants DELETE, INSERT, SELECT, UPDATE to gogocash_api_a only: move the grant to gogocash_api_rw",
      "Role gogocash_api_rw can INSERT, UPDATE, DELETE on public.schema_migrations: only the migrator may write it (+1 more)",
    ].join("; "),
  );
  assert.equal(badMap.get("DB_MIGRATIONS")?.status, "FAIL");
  assert.equal(unhealthyPool.queries.at(-1), "ROLLBACK");

  // Proxy-terminated TLS (e.g. Neon Cloud): pg_stat_ssl.ssl=false, client TLS stream authorized=true -> PASS
  const makeProxyTlsPool = (authorized) =>
    makeMockPool({
      appliedCount: expectedCount,
      ssl: false,
      stream: {
        encrypted: true,
        authorized,
        getProtocol: () => "TLSv1.3",
      },
    });

  const proxyOk = await mod.runReadinessCheck({
    ...baseOptions,
    createPool: () => makeProxyTlsPool(true),
  });
  assert.equal(proxyOk.ok, true);
  assert.match(
    proxyOk.checks.find((c) => c.name === "DB_SSL")?.detail ?? "",
    /client TLS active \(TLSv1\.3, authorized; proxy-terminated\)/,
  );

  const proxyUnauth = await mod.runReadinessCheck({
    ...baseOptions,
    createPool: () => makeProxyTlsPool(false),
  });
  assert.equal(proxyUnauth.ok, false);
  assert.equal(
    proxyUnauth.checks.find((c) => c.name === "DB_SSL")?.status,
    "FAIL",
  );
});

test("CLI execution never leaks canary secrets in stdout, stderr, or JSON output", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");
  const { env, canary } = makeValidEnv("pre-cutover");

  const passRun = spawnSync(
    process.execPath,
    [
      SCRIPT_PATH,
      "--mode=pre-cutover",
      "--offline",
      "--rotation-owner=krit",
      `--rotation-date=${new Date().toISOString().slice(0, 10)}`,
      "--json",
    ],
    {
      cwd: REPO_ROOT,
      env: { PATH: process.env.PATH, ...env },
      encoding: "utf8",
    },
  );
  assert.equal(passRun.status, 0, passRun.stderr);
  const combinedPass = `${passRun.stdout}\n${passRun.stderr}`;
  for (const secretValue of Object.values(canary)) {
    assert.equal(
      combinedPass.includes(secretValue),
      false,
      "canary secret leaked in pass CLI output",
    );
  }
  const parsed = JSON.parse(passRun.stdout);
  assert.equal(parsed.ok, true);

  // Also test DB driver error redaction containing a credentialed URL
  const leakyErrPool = {
    async connect() {
      throw new Error(
        `connect ECONNREFUSED postgres://${canary.directUser}:${canary.directPass}@${canary.directHost}:5432/${canary.dbName}`,
      );
    },
    async end() {},
  };
  const dbFailReport = await mod.runReadinessCheck({
    env,
    mode: "pre-cutover",
    checkDb: true,
    rotationOwner: "krit",
    rotationDate: new Date().toISOString().slice(0, 10),
    createPool: () => leakyErrPool,
  });
  assert.equal(dbFailReport.ok, false);
  const serializedFail = JSON.stringify(dbFailReport);
  for (const secretValue of Object.values(canary)) {
    assert.equal(
      serializedFail.includes(secretValue),
      false,
      "canary secret leaked in redacted DB error report",
    );
  }
});

test("the CLI hands --runtime-roles to the readiness check", async () => {
  const mod = await import("./neon-prod-readiness-check.mjs");
  // Stands in for a catalog where slot A is gone: the check passes only when
  // it is asked about slot B.
  const seen = [];
  const runReadinessCheck = async (options) => {
    seen.push(options.runtimeRoles);
    return {
      ok: options.runtimeRoles.includes("gogocash_api_b"),
      mode: options.mode,
      checkDb: options.checkDb,
      checks: [],
    };
  };
  const write = process.stdout.write;
  process.stdout.write = () => true;
  let rotated;
  let unrotated;
  try {
    rotated = await mod.main(
      [
        "--mode=cutover",
        "--check-db",
        "--runtime-roles=gogocash_api_b,gogocash_worker",
      ],
      { runReadinessCheck },
    );
    unrotated = await mod.main(["--mode=cutover", "--check-db"], {
      runReadinessCheck,
    });
  } finally {
    process.stdout.write = write;
  }
  assert.deepEqual(seen, [
    ["gogocash_api_b", "gogocash_worker"],
    DEFAULT_RUNTIME,
  ]);
  assert.equal(rotated, 0);
  assert.equal(unrotated, 1);
});
