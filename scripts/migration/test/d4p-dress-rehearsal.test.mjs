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
  assert.match(source, /PGHOST: "127\.0\.0\.1"/);
  assert.match(source, /MIGRATION_LOADER_LOOPBACK_PLAIN: "1"/);
  assert.match(source, /unix_socket_permissions=0777/);
  assert.match(source, /--auth-local=trust/);
  assert.match(source, /local all all trust/);
  assert.match(source, /pg_hba_file_rules/);
  assert.match(source, /hba-trust\.sh/);
  assert.match(source, /SHOW hba_file/);
  assert.match(source, /pg_reload_conf/);
  assert.match(source, /setDefaultResultOrder\("ipv4first"\)/);
  assert.match(source, /::error::/);
  assert.match(source, /identity\.d4p_window_probe/);
  assert.match(source, /\.s\.PGSQL\.5432/);
  assert.match(source, /subjectAltName=DNS:localhost,IP:127\.0\.0\.1/);
  assert.match(source, /psql --host=127\.0\.0\.1 "\$@"/);
  assert.match(source, /-e PGSSLMODE=disable/);
  assert.match(source, /-e PGUSER="\$PGUSER"/);
  assert.match(source, /has_database_privilege\('etl_loader'/);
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
