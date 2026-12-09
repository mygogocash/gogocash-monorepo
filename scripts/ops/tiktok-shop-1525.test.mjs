import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const { Pool: PgPool } = createRequire(
  resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/api/package.json"),
)("pg");
import {
  CONFIRM_APPLY_VALUE,
  CPS_OFFER_ID,
  MAX_CLEAR_BATCH,
  WRONG_B2B_OFFER_ID,
  classifyStuckRow,
  filterClearableRows,
  mapPgOfferRow,
  mapPgReservationRow,
  parseRemediateArgs,
  redactSecrets,
  requireAdminCredentialsForApply,
  requireApplyConfirmation,
  requireClearBatchSize,
  requireStuckRows,
  resolveAdminToken,
  resolveApiUrl,
  resolveDataStore,
  summarizeOffer,
  validatePostgresUrl,
} from "./tiktok-shop-1525-lib.mjs";
import { runAudit as runAuditFn } from "./tiktok-shop-1525-audit.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const auditScript = resolve(here, "tiktok-shop-1525-audit.mjs");
const remediateScript = resolve(here, "tiktok-shop-1525-remediate.mjs");
const packageJson = JSON.parse(
  readFileSync(resolve(here, "../../package.json"), "utf8"),
);

function expectedOpaque(value) {
  return createHash("sha256").update(String(value), "utf8").digest("hex").slice(0, 16);
}

function runRemediate(argv, env) {
  return spawnSync(process.execPath, [remediateScript, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

function runAudit(argv, env) {
  return spawnSync(process.execPath, [auditScript, ...argv], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
}

test("classifyStuckRow > given a reservation > then omits raw user_id and hashes it", () => {
  const row = classifyStuckRow({
    _id: "res-1",
    user_id: "user-secret-99",
    offer_id: 4896,
    merchant_id: 103742,
    status: "provider_started",
    lease_expires_at: "2026-08-01T00:00:00.000Z",
  });
  assert.equal(Object.hasOwn(row, "user_id"), false);
  assert.equal(row.user_id_opaque, expectedOpaque("user-secret-99"));
  assert.equal(row.reservation_id, "res-1");
  assert.equal(row.clearable_hint, true);
});

test("classifyStuckRow > given provider_status_code > then is not clearable", () => {
  const row = classifyStuckRow({
    _id: "res-2",
    user_id: "u",
    offer_id: 4896,
    merchant_id: 103742,
    status: "provider_started",
    lease_expires_at: "2026-08-01T00:00:00.000Z",
    provider_status_code: 503,
  });
  assert.equal(row.clearable_hint, false);
});

test("parseRemediateArgs > given no flags > then clears only wrong B2B offer 4896", () => {
  assert.deepEqual(parseRemediateArgs([]), {
    apply: false,
    json: false,
    includeCps: false,
    clearOfferIds: [WRONG_B2B_OFFER_ID],
  });
});

test("parseRemediateArgs > given --include-cps-5005 > then also allows CPS offer 5005", () => {
  const args = parseRemediateArgs(["--apply", "--include-cps-5005"]);
  assert.equal(args.apply, true);
  assert.equal(args.includeCps, true);
  assert.deepEqual(args.clearOfferIds, [WRONG_B2B_OFFER_ID, CPS_OFFER_ID]);
});

test("requireStuckRows > given a non-array payload > then throws", () => {
  assert.throws(
    () => requireStuckRows({ rows: { reservation_id: "x" } }),
    (error) => error.code === "STUCK_LIST_SHAPE",
  );
  assert.deepEqual(requireStuckRows({ rows: [] }), []);
});

test("requireClearBatchSize > given more than MAX_CLEAR_BATCH > then throws", () => {
  const ids = Array.from({ length: MAX_CLEAR_BATCH + 1 }, (_, i) => String(i));
  assert.throws(
    () => requireClearBatchSize(ids),
    (error) => error.code === "CLEAR_BATCH_TOO_LARGE",
  );
  assert.equal(requireClearBatchSize(["a"]).length, 1);
});

test("filterClearableRows > given mixed offers > then defaults drop 5005 and keep 4896", () => {
  const rows = [
    { reservation_id: "a", offer_id: 4896, clearable: true },
    { reservation_id: "b", offer_id: 5005, clearable: true },
    { reservation_id: "c", offer_id: "4896", clearable: true },
    { reservation_id: "d", offer_id: 4896, clearable: false },
    { reservation_id: "e", offer_id: 1111, clearable: true },
  ];
  const filtered = filterClearableRows(rows, [WRONG_B2B_OFFER_ID]);
  assert.deepEqual(
    filtered.map((row) => row.reservation_id),
    ["a", "c"],
  );
});

test("requireApplyConfirmation > given --apply without env > then refuses", () => {
  assert.throws(
    () => requireApplyConfirmation({}),
    (error) =>
      error.code === "CONFIRMATION_REQUIRED" &&
      error.message.includes(CONFIRM_APPLY_VALUE),
  );
});

test("requireApplyConfirmation > given exact confirmation > then accepts", () => {
  requireApplyConfirmation({
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
  });
});

test("resolveApiUrl > given --apply without API_URL > then refuses production default", () => {
  assert.throws(
    () => resolveApiUrl({}, { apply: true }),
    (error) => error.code === "API_URL_REQUIRED",
  );
});

test("resolveApiUrl > given --apply with http or foreign origin > then refuses", () => {
  assert.throws(
    () =>
      resolveApiUrl({ API_URL: "http://api.gogocash.co" }, { apply: true }),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
  assert.throws(
    () =>
      resolveApiUrl(
        { API_URL: "https://evil.example/admin" },
        { apply: true },
      ),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
  assert.throws(
    () =>
      resolveApiUrl(
        { API_URL: "https://user:pass@api.gogocash.co" },
        { apply: true },
      ),
    (error) => error.code === "API_URL_UNTRUSTED",
  );
});

test("resolveApiUrl > given --apply with pinned HTTPS origin > then accepts", () => {
  assert.equal(
    resolveApiUrl({ API_URL: "https://api.gogocash.co/" }, { apply: true }),
    "https://api.gogocash.co",
  );
});

test("resolveApiUrl > given dry-run without API_URL > then uses documented production default", () => {
  assert.equal(resolveApiUrl({}, { apply: false }), "https://api.gogocash.co");
});

test("admin credentials > given --apply with none > then fail-closed", () => {
  assert.throws(
    () => requireAdminCredentialsForApply({}),
    (error) => error.code === "ADMIN_CREDENTIALS_REQUIRED",
  );
});

test("admin credentials > given only ADMIN_EMAIL and ADMIN_PASSWORD > then fail-closed without naming them", () => {
  assert.throws(
    () =>
      requireAdminCredentialsForApply({
        ADMIN_EMAIL: "ops@example.test",
        ADMIN_PASSWORD: "super-secret-password",
      }),
    (error) =>
      error.code === "ADMIN_CREDENTIALS_REQUIRED" &&
      !/ADMIN_EMAIL|ADMIN_PASSWORD/.test(error.message),
  );
});

test("resolveAdminToken > given only email and password > then returns missing and never calls fetch", async () => {
  let called = false;
  const result = await resolveAdminToken({
    env: {
      ADMIN_EMAIL: "ops@example.test",
      ADMIN_PASSWORD: "super-secret-password",
    },
    apiUrl: "https://api.example.test",
    fetchImpl: async () => {
      called = true;
      return {
        ok: true,
        status: 201,
        json: async () => ({ token: "web-access-1" }),
      };
    },
  });
  assert.equal(called, false);
  assert.deepEqual(result, { token: null, source: "missing" });
});

test("resolveAdminToken > given env bearer > then does not call login", async () => {
  let called = false;
  const result = await resolveAdminToken({
    env: { GOGOCASH_ADMIN_ACCESS_TOKEN: "  bearer-1  " },
    apiUrl: "https://api.example.test",
    fetchImpl: async () => {
      called = true;
      return { ok: true, json: async () => ({}) };
    },
  });
  assert.equal(called, false);
  assert.equal(result.token, "bearer-1");
  assert.equal(result.source, "env");
});

test("redactSecrets > given driver text containing env values > then replaces them", () => {
  assert.equal(
    redactSecrets(
      "Mongo failed mongodb://secret-user:secret-pass@host/db pg=postgres://pg-u:pg-pass@h/d token=tok-1-long pw=hunter2x",
      {
        MONGO_URI: "mongodb://secret-user:secret-pass@host/db",
        POSTGRES_URL: "postgres://pg-u:pg-pass@h/d",
        GOGOCASH_ADMIN_ACCESS_TOKEN: "tok-1-long",
        ADMIN_PASSWORD: "hunter2x",
      },
    ),
    "Mongo failed [MONGO_URI] pg=[POSTGRES_URL] token=[GOGOCASH_ADMIN_ACCESS_TOKEN] pw=[ADMIN_PASSWORD]",
  );
});

test("resolveDataStore & validatePostgresUrl > enforce allowed stores and fail-closed TLS", () => {
  assert.equal(resolveDataStore({}), "mongo");
  assert.equal(resolveDataStore({ DATA_STORE: "mongo" }), "mongo");
  assert.equal(resolveDataStore({ DATA_STORE: "postgres" }), "postgres");
  assert.throws(
    () => resolveDataStore({ DATA_STORE: "sqlite" }),
    (error) => error.code === "DATA_STORE_INVALID",
  );
  assert.throws(
    () => validatePostgresUrl(""),
    (error) => error.code === "POSTGRES_URL_REQUIRED",
  );
  assert.throws(
    () => validatePostgresUrl("mysql://u:p@127.0.0.1/db"),
    (error) => error.code === "POSTGRES_URL_INVALID",
  );
  assert.throws(
    () => validatePostgresUrl("postgres://u:secret-pw@127.0.0.1/db?sslmode=disable"),
    (error) => error.code === "POSTGRES_URL_WEAK_TLS" && !error.message.includes("secret-pw"),
  );
  assert.throws(
    () => validatePostgresUrl("postgres://u:secret-pw@127.0.0.1/db?sslrejectunauthorized=false"),
    (error) => error.code === "POSTGRES_URL_WEAK_TLS" && !error.message.includes("secret-pw"),
  );
  assert.equal(
    validatePostgresUrl("postgres://u:p@127.0.0.1:5432/db?sslmode=verify-full"),
    "postgres://u:p@127.0.0.1:5432/db?sslmode=verify-full",
  );
});

test("PG row mappers preserve Mongo classifyStuckRow and summarizeOffer shapes", () => {
  const clearablePg = mapPgReservationRow({
    id: "640000000000000000000001",
    user_id: "640000000000000000000099",
    offer_id: "4896",
    merchant_id: "103742",
    status: "provider_started",
    lease_expires_at: new Date("2026-08-01T00:00:00.000Z"),
    provider_status_code: null,
    tracked_deeplink: null,
    tracked_deeplink_kind: null,
  });
  assert.equal(Object.hasOwn(clearablePg, "tracked_deeplink"), false);
  const stuck = classifyStuckRow(clearablePg, Date.parse("2026-08-01T02:00:00.000Z"));
  assert.equal(stuck.clearable_hint, true);
  assert.equal(stuck.offer_id, 4896);
  assert.equal(stuck.merchant_id, 103742);

  const trackedPg = mapPgReservationRow({
    id: "640000000000000000000002",
    user_id: "640000000000000000000099",
    offer_id: "5005",
    merchant_id: "103851",
    status: "provider_started",
    lease_expires_at: new Date("2026-08-01T00:00:00.000Z"),
    provider_status_code: 503,
    tracked_deeplink: "https://go.example/abc",
    tracked_deeplink_kind: "string",
  });
  assert.equal(classifyStuckRow(trackedPg).clearable_hint, false);

  const offer = summarizeOffer(
    mapPgOfferRow({
      id: "640000000000000000000010",
      offer_id: "5005",
      merchant_id: "103851",
      offer_name: "TikTok Shop CPS",
      offer_name_display: "TikTok Shop",
      disabled: false,
      status: "approved",
      partner_availability: "available",
      source: "involve",
      commission_store: "8.5",
      is_platform: false,
      preview_url: "https://shop.tiktok.com/view?click=abc",
      merchant_domains: ["shop.tiktok.com"],
      updated_at: new Date("2026-08-01T01:00:00.000Z"),
    }),
  );
  assert.equal(offer.offer_id, 5005);
  assert.equal(offer.commission_store, 8.5);
  assert.equal(offer.preview_url, "https://shop.tiktok.com/view");
  assert.equal(offer.updatedAt, "2026-08-01T01:00:00.000Z");
});

test("summarizeOffer > given preview_url with query > then redacts query", () => {
  const offer = summarizeOffer({
    _id: { toString() { return "oid"; } },
    offer_id: 4896,
    merchant_id: 103742,
    preview_url: "https://shop.tiktok.com/view?click=abc",
    disabled: true,
  });
  assert.equal(offer.preview_url, "https://shop.tiktok.com/view");
  assert.equal(offer.disabled, true);
});

test("audit CLI > given missing MONGO_URI > then exits 1 before connecting", () => {
  const result = runAudit([]);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /MONGO_URI is required/);
});

test("remediate CLI > given --apply without confirmation > then exits 1 without Mongo", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.example.test",
    GOGOCASH_ADMIN_ACCESS_TOKEN: "token",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CONFIRM_TIKTOK_SHOP_1525_CLEAR/);
  assert.doesNotMatch(result.stderr, /ECONNREFUSED|MongoServerError|MongoParseError/);
});

test("remediate CLI > given --apply without admin credentials > then exits 1", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.gogocash.co",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOGOCASH_ADMIN_ACCESS_TOKEN|ADMIN_JWT/);
  assert.doesNotMatch(result.stderr, /ADMIN_EMAIL|ADMIN_PASSWORD/);
});

test("remediate CLI > given --apply with only ADMIN_EMAIL and ADMIN_PASSWORD > then exits 1 and names only the token variables", () => {
  const result = runRemediate(["--apply"], {
    API_URL: "https://api.gogocash.co",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
    ADMIN_EMAIL: "ops@example.test",
    ADMIN_PASSWORD: "super-secret-password",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /GOGOCASH_ADMIN_ACCESS_TOKEN or ADMIN_JWT/);
  assert.doesNotMatch(result.stderr, /ADMIN_EMAIL|ADMIN_PASSWORD/);
  assert.doesNotMatch(result.stdout, /super-secret-password/);
});

test("remediate CLI > given --apply to a foreign API origin > then exits 1", () => {
  const result = runRemediate(["--apply"], {
    MONGO_URI: "mongodb://127.0.0.1:1/should-not-connect",
    API_URL: "https://api.example.test",
    CONFIRM_TIKTOK_SHOP_1525_CLEAR: CONFIRM_APPLY_VALUE,
    GOGOCASH_ADMIN_ACCESS_TOKEN: "token-value-long",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /API_URL origin must be https:\/\/api\.gogocash\.co/);
});

test("audit CLI > given DATA_STORE=postgres and missing POSTGRES_URL > then exits 1 before connecting", () => {
  const result = runAudit([], { DATA_STORE: "postgres" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /POSTGRES_URL is required/);
});

test("remediate CLI > given DATA_STORE=postgres and missing POSTGRES_URL > then exits 1", () => {
  const result = runRemediate([], { DATA_STORE: "postgres" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /POSTGRES_URL is required/);
});

test("audit CLI > given DATA_STORE=postgres and weak TLS > then exits 1 without leaking password", () => {
  const result = runAudit([], {
    DATA_STORE: "postgres",
    POSTGRES_URL: "postgres://u:super-secret-pg-pass@127.0.0.1:1/db?sslmode=disable",
  });
  assert.equal(result.status, 1);
  assert.doesNotMatch(result.stderr, /super-secret-pg-pass/);
});

test("delivery suite registers the TikTok Shop #1525 contract", () => {
  const ci = readFileSync(resolve(here, "../../.depot/workflows/ci.yml"), "utf8");
  const prePush = readFileSync(resolve(here, "../../.githooks/pre-push"), "utf8");
  const areas = JSON.parse(
    readFileSync(resolve(here, "../ci/areas.json"), "utf8"),
  );
  const delivery = areas.areas.find((area) => area.id === "delivery");
  assert.match(
    packageJson.scripts["test:delivery-scripts"],
    /scripts\/ops\/tiktok-shop-1525\.test\.mjs/,
  );
  assert.match(ci, /scripts\/ops\/tiktok-shop-1525\*/);
  assert.ok(
    delivery.paths.includes("scripts/ops/tiktok-shop-1525*"),
    "shared delivery area must cover the TikTok Shop #1525 scripts",
  );
  assert.match(prePush, /node scripts\/ci\/touched-areas\.mjs --shell/);
});

function findPg19BinDir() {
  const explicit = process.env.POSTGRES_TEST_BIN;
  if (explicit && existsSync(join(explicit, "postgres"))) return explicit;
  const cached = join(os.homedir(), ".cache", "gogocash-pg19", "pgsql", "bin");
  if (existsSync(join(cached, "postgres"))) return cached;
  return null;
}

const pg19Bin = findPg19BinDir();
const pgSkip = pg19Bin
  ? false
  : "no PG19 binaries (set POSTGRES_TEST_BIN or install ~/.cache/gogocash-pg19/pgsql/bin)";

test("PG19 integration > DATA_STORE=postgres queries 0029 & 0033 read-only with America/New_York parity", { skip: pgSkip, timeout: 60_000 }, async () => {
  const { spawn } = await import("node:child_process");
  const tmpDir = mkdtempSync(join(os.tmpdir(), "tiktok-1525-pg19-"));
  const dataDir = join(tmpDir, "data");
  const pwFile = join(tmpDir, "pgpass");
  writeFileSync(pwFile, "pgtest_secret\n", { mode: 0o600 });
  const init = spawnSync(
    join(pg19Bin, "initdb"),
    ["-D", dataDir, "-U", "pgtest", "--auth=scram-sha-256", `--pwfile=${pwFile}`, "-E", "UTF8", "--locale=C"],
    { encoding: "utf8" },
  );
  assert.equal(init.status, 0, init.stderr);

  const port = await new Promise((resolvePort) => {
    const srv = net.createServer();
    srv.listen(0, "127.0.0.1", () => {
      const p = srv.address().port;
      srv.close(() => resolvePort(p));
    });
  });

  const pgProc = spawn(
    join(pg19Bin, "postgres"),
    [
      "-D", dataDir,
      "-p", String(port),
      "-h", "127.0.0.1",
      "-c", "listen_addresses=127.0.0.1",
      "-c", "unix_socket_directories=",
      "-c", "fsync=off",
      "-c", "synchronous_commit=off",
      "-c", "full_page_writes=off",
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );

  const pgUri = `postgres://pgtest:pgtest_secret@127.0.0.1:${port}/postgres`;
  const pool = new PgPool({ connectionString: pgUri, max: 2 });
  try {
    const deadline = Date.now() + 15_000;
    let ready = false;
    while (Date.now() < deadline) {
      try {
        await pool.query("SELECT 1");
        ready = true;
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    assert.ok(ready, "PG19 failed to start");

    const migrationsDir = resolve(here, "../../apps/api/src/data-access/postgres/migrations");
    const files = readdirSync(migrationsDir)
      .filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f))
      .sort();
    const client = await pool.connect();
    try {
      for (const file of files) {
        const sql = readFileSync(join(migrationsDir, file), "utf8");
        await client.query("BEGIN");
        await client.query(sql);
        await client.query("COMMIT");
      }
    } finally {
      client.release();
    }

    const nowMs = Date.parse("2026-08-01T12:00:00.000Z");
    const expiredLease = new Date(nowMs - 2 * 3_600_000);
    await pool.query(
      `INSERT INTO affiliate_mint_reservations (
         id,
         source, source_kind,
         user_id, user_id_kind,
         offer_id, offer_id_kind,
         merchant_id, merchant_id_kind,
         status,
         lease_expires_at, lease_expires_at_kind,
         provider_status_code, provider_status_code_kind,
         tracked_deeplink, tracked_deeplink_kind
       ) VALUES
         ($1, 'involve', 'value', $2, 'value', 4896, 'value', 103742, 'value', 'provider_started', $3, 'value', NULL, NULL, NULL, NULL),
         ($4, 'involve', 'value', $2, 'value', 5005, 'value', 103851, 'value', 'provider_started', $3, 'value', 503, 'value', 'https://go.example/x', 'value')`,
      [
        "640000000000000000000001",
        "640000000000000000000099",
        expiredLease,
        "640000000000000000000002",
      ],
    );
    await pool.query(
      `INSERT INTO offers (
         id, offer_id, merchant_id, offer_name, offer_name_display, disabled,
         status, partner_availability, source, commission_store, is_platform,
         preview_url, merchant_domains, updated_at
       ) VALUES (
         $1, 5005, 103851, 'TikTok Shop CPS', 'TikTok Shop', false,
         'approved', 'available', 'involve', 8.5, false,
         'https://shop.tiktok.com/view?secret=query', ARRAY['shop.tiktok.com'], $2
       )`,
      ["640000000000000000000010", new Date("2026-08-01T10:00:00.000Z")],
    );

    const cliRes = spawnSync(
      process.execPath,
      [auditScript, "--json"],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH,
          TZ: "America/New_York",
          DATA_STORE: "postgres",
          POSTGRES_URL: pgUri,
        },
      },
    );
    assert.equal(cliRes.status, 0, cliRes.stderr);
    assert.doesNotMatch(cliRes.stdout, /640000000000000000000099/);
    assert.doesNotMatch(cliRes.stdout, /pgtest_secret/);
    const report = JSON.parse(cliRes.stdout);
    assert.equal(report.stuck_reservations.length, 2);
    const clearable = report.stuck_reservations.find(
      (r) => r.reservation_id === "640000000000000000000001",
    );
    assert.equal(clearable.clearable_hint, true);
    assert.equal(clearable.offer_id, 4896);
    const nonClearable = report.stuck_reservations.find(
      (r) => r.reservation_id === "640000000000000000000002",
    );
    assert.equal(nonClearable.clearable_hint, false);
    assert.equal(nonClearable.provider_status_code, 503);
    assert.equal(report.offers.length, 1);
    assert.equal(report.offers[0].offer_id, 5005);
    assert.equal(report.offers[0].preview_url, "https://shop.tiktok.com/view");

    // Verify remediate dry-run works end-to-end with DATA_STORE=postgres + POSTGRES_URL
    const remRes = runRemediate(["--json"], {
      TZ: "America/New_York",
      DATA_STORE: "postgres",
      POSTGRES_URL: pgUri,
    });
    assert.equal(remRes.status, 0, remRes.stderr);
    const remJson = JSON.parse(remRes.stdout);
    assert.equal(remJson.stuck_reservations.length, 2);
    assert.equal(remJson.admin.status, "skipped");

    // Verify runAudit directly handles Postgres query
    const logs = [];
    const origLog = console.log;
    console.log = (line) => logs.push(line);
    try {
      const code = await runAuditFn({
        dataStore: "postgres",
        postgresUrl: pgUri,
        json: true,
        now: nowMs,
      });
      assert.equal(code, 0);
    } finally {
      console.log = origLog;
    }
    assert.equal(JSON.parse(logs.join("\n")).offers.length, 1);
  } finally {
    await pool.end().catch(() => {});
    await new Promise((resolveExit) => {
      pgProc.once("exit", resolveExit);
      pgProc.kill("SIGTERM");
      setTimeout(() => {
        pgProc.kill("SIGKILL");
        resolveExit();
      }, 3000);
    });
    rmSync(tmpDir, { recursive: true, force: true });
  }
});
