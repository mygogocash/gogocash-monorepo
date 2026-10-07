// Static contract for the D4-P local dress rehearsal (#3014, #3022):
// synthetic seed → mongodump --oplog → archive-meta → load + verify →
// bridge schemas → sync-bridge init / run / status --wait-lag-zero.
// Loopback and synthetic only. Zero npm dependencies.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import "../d4p-dress-rehearsal.mjs";
import { reportDressFailure } from "../d4p-dress-report-failure.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SCRIPT = "scripts/migration/d4p-dress-rehearsal.mjs";
const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");
const e2ePin = () => /image: (mongo:8\.0\.28@sha256:[0-9a-f]{64})/.exec(read("docker-compose.e2e.yml"))[1];
const pg18Pin = () =>
  /postgres:18\.6@sha256:[0-9a-f]{64}/.exec(read(".depot/workflows/pg18-proof.yml"))[0];

test("the dress rehearsal script exists and is loopback-only", () => {
  assert.ok(existsSync(resolve(repoRoot, SCRIPT)), SCRIPT);
  const source = read(SCRIPT);
  assert.match(source, /synthetic-preview-seed\.mjs/);
  assert.match(source, /mongodump --oplog/);
  assert.match(source, /archive-meta/);
  assert.match(source, /migration-loader load/);
  assert.match(source, /migration-loader verify/);
  assert.match(source, /packages\/db\/roles\/roles\.sql/);
  assert.match(source, /etl-load-open\.sql/);
  assert.match(source, /etl-load-defaults\.sql/);
  assert.match(source, /etl-load-close\.sql/);
  assert.match(source, /PGUSER: "etl_loader"/);
  assert.match(source, /PGUSER: "verify_ro"/);
  assert.match(source, /sslmode=verify-full/);
  assert.match(source, /sslmode=disable/);
  assert.match(source, /PGHOST: "127\.0\.0\.1"/);
  assert.match(source, /MIGRATION_LOADER_LOOPBACK_PLAIN: "1"/);
  assert.match(source, /shared_preload_libraries=pg_stat_statements/);
  assert.match(source, /setDefaultResultOrder\("ipv4first"\)/);
  assert.match(source, /::error::/);
  assert.match(source, /identity\.d4p_window_probe/);
  assert.match(source, /identity\.d4p_window_fn/);
  assert.match(source, /-Atq/);
  assert.match(source, /sessionUser !== "etl_loader"/);
  assert.match(source, /pg18-driver-smoke\.mjs/);
  assert.match(source, /pg18-etl-ddl-smoke\.mjs/);
  assert.ok(
    JSON.parse(read("knip.json")).workspaces["."]?.entry?.includes("scripts/migration/pg18-etl-ddl-smoke.mjs"),
    "knip must enter the etl DDL smoke: dress YAML is not an import graph",
  );
  assert.match(source, /LOAD_CONNECT/);
  assert.match(source, /\.\.\.loaderEnv/);
  assert.match(source, /psql --host=127\.0\.0\.1 "\$@"/);
  assert.match(source, /-e PGSSLMODE=disable/);
  assert.match(source, /-e PGPORT=5432/);
  assert.match(source, /-e PGUSER="\$PGUSER"/);
  assert.match(source, /ALTER SYSTEM SET ssl/);
  assert.match(source, /\["restart", "-t", "10"/);
  assert.match(source, /SHOW ssl;/);
  assert.match(source, /DNS:localhost,IP:127\.0\.0\.1/);
  assert.match(source, /postgresql:\/\/postgres@localhost:/);
  assert.match(source, /--dns-result-order=ipv4first/);
  assert.doesNotMatch(source, /sockDir/);
  assert.doesNotMatch(source, /pg_hba/);
  assert.doesNotMatch(source, /hba_file/);
  assert.match(source, /has_database_privilege\('etl_loader'/);
  assert.match(source, /windowOk !== "t" && windowOk !== "true"/);
  assert.match(source, /sync-schema\.sql/);
  assert.match(source, /control-schema\.sql/);
  assert.match(source, /sync-bridge\.ts init/);
  assert.match(source, /sync-bridge\.ts run/);
  assert.match(source, /status --wait-lag-zero --timeout/);
  assert.match(source, /SYNC_BRIDGE_PREOPEN_MARGIN_SECONDS/);
  assert.match(source, /pathToFileURL\(process\.argv\[1\]/);
  assert.match(source, /--register-status any/);
  assert.match(source, /--expect-db test/);
  assert.match(source, /--hmac-key-file/);
  assert.match(source, /SYNC_BRIDGE_HMAC_KEY_FILE/);
  assert.match(source, /127\.0\.0\.1/);
  assert.match(source, /localhost/);
  assert.ok(source.includes(e2ePin()), "mongo pin matches docker-compose.e2e.yml");
  assert.ok(source.includes(pg18Pin()), "postgres pin matches PG18_IMAGE");
  for (const banned of [
    /DATABASE_URL/,
    /PLANETSCALE_/,
    /NEON_/,
    /gogocash-prod/,
    /railway\.app/,
    /hyperdrive/i,
    /MONGO_BACKUP_R2_/,
  ]) {
    assert.doesNotMatch(source, banned, `must not contain ${banned}`);
  }
});

test("the dress failure reporter skips when GitHub env is missing", async () => {
  const reporter = read("scripts/migration/d4p-dress-report-failure.mjs");
  assert.match(reporter, /d4p-dress-error/);
  assert.match(reporter, /check-runs/);
  assert.match(reporter, /env\.GITHUB_TOKEN \|\| env\.GH_TOKEN/);
  assert.doesNotMatch(reporter, /console\.(?:log|error|info)\(.*TOKEN/);
  assert.equal(await reportDressFailure({}), "skipped");
  assert.equal(await reportDressFailure({ RUNNER_TEMP: "/tmp", GITHUB_REPOSITORY: "o/r" }), "skipped");
});
