// Static contract for the Railway mongo → R2 backup script.
//
// Mirrors the secret-isolation / promote guards that lived in
// scripts/ci-workflows.test.mjs when the Actions lane was briefly restored.
// This is NOT an S3 path exercise — the live run + restore drill are the
// behavioral receipt.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const dir = dirname(fileURLToPath(import.meta.url));
const script = readFileSync(resolve(dir, "mongo-r2-backup.sh"), "utf8");
const dockerfile = readFileSync(resolve(dir, "Dockerfile"), "utf8");
const localRestoreProof = readFileSync(
  resolve(dir, "local-restore-proof.sh"),
  "utf8",
);
const railwayJson = JSON.parse(
  readFileSync(resolve(dir, "railway.json"), "utf8"),
);

test("mongo-r2-backup.sh > uploads to .incoming/ then promotes to final mongo/ key", () => {
  assert.match(
    script,
    /mongo\/\.incoming\//,
    "must stage under mongo/.incoming/ so a truncated stream is never restore-selected",
  );
  assert.match(
    script,
    /aws_r2 s3api copy-object/,
    "must promote with low-level copy-object only after the size check",
  );

  const incomingIdx = script.indexOf("mongo/.incoming/");
  const headIdx = script.search(/aws_r2 s3api head-object/);
  const copyIdx = script.search(/aws_r2 s3api copy-object/);
  assert.ok(incomingIdx >= 0 && headIdx >= 0 && copyIdx >= 0);
  assert.ok(
    incomingIdx < headIdx && headIdx < copyIdx,
    "order must be: stage to .incoming/ → head-object → copy-object promote",
  );

  // No direct stream to the final mongo/<label>-*.archive.gz key.
  assert.doesNotMatch(
    script,
    /aws s3 cp - "s3:\$\{[^}]+\}\/mongo\/\$\{/,
    "must not aws s3 cp - straight to the final mongo/ key",
  );
});

test("mongo-r2-backup.sh > uses namespaced MONGO_BACKUP_R2_* vars only", () => {
  for (const name of [
    "MONGO_BACKUP_R2_ACCOUNT_ID",
    "MONGO_BACKUP_R2_ACCESS_KEY_ID",
    "MONGO_BACKUP_R2_SECRET_ACCESS_KEY",
    "MONGO_BACKUP_R2_BUCKET",
  ]) {
    assert.match(script, new RegExp(name), `must reference ${name}`);
  }

  for (const publicName of [
    "R2_ACCESS_KEY_ID",
    "R2_SECRET_ACCESS_KEY",
    "R2_BUCKET",
    "R2_ACCOUNT_ID",
  ]) {
    assert.doesNotMatch(
      script,
      new RegExp(`\\b${publicName}\\b`),
      `must not reference bare ${publicName} (public media bucket collision risk)`,
    );
  }
});

test("mongo-r2-backup.sh > appends replicaSet=rs0 when missing from URI", () => {
  assert.match(
    script,
    /replicaSet=\*/,
    "must detect an existing replicaSet query param",
  );
  assert.match(
    script,
    /authSource=admin&replicaSet=rs0/,
    "must append authSource=admin&replicaSet=rs0 for Railway rs0",
  );
});

test("mongo-r2-backup.sh > captures the replica-set oplog for point-in-time consistency", () => {
  const dumpCommand = script.slice(
    script.indexOf("mongodump --uri="),
    script.indexOf("s3 cp -"),
  );
  assert.match(
    dumpCommand,
    /--oplog/,
    "full replica-set backups must include the oplog",
  );
});

test("mongo-r2-backup.sh > streams SHA-256 and promotes its sidecar before the archive", () => {
  assert.match(script, /sha256sum < "\$checksum_fifo"/);
  assert.match(script, /tmp_checksum_key="\$\{tmp_key\}\.sha256"/);
  assert.match(script, /final_checksum_key="\$\{final_key\}\.sha256"/);
  const checksumPromote = script.indexOf(
    'promote_object "$tmp_checksum_key" "$final_checksum_key"',
  );
  const archivePromote = script.indexOf(
    'promote_object "$tmp_key" "$final_key"',
  );
  assert.ok(
    checksumPromote >= 0 &&
      archivePromote >= 0 &&
      checksumPromote < archivePromote,
    "checksum must become visible before the matching archive is restore-selectable",
  );
});

// The grep above passed while the script emitted an unusable URI: appending
// `?authSource=...` to a Railway MONGO_URL (no path component) yields
// `mongodb://host:27017?...`, which mongodump rejects outright —
//   error parsing uri: must have a / before the query ?
// — so every production cron run crashed on 2026-07-28 with the "fix" in place.
// Matching source text is not evidence; run the real function.
test("mongo-r2-backup.sh > --selftest exercises normalize_mongo_uri for real", () => {
  const result = spawnSync(
    "bash",
    [resolve(dir, "mongo-r2-backup.sh"), "--selftest"],
    {
      encoding: "utf8",
      // No env is passed: the self-test must run before the secret guard.
      env: { PATH: process.env.PATH ?? "" },
    },
  );
  assert.equal(
    result.status,
    0,
    `normalize_mongo_uri self-test failed:\n${result.stdout}${result.stderr}`,
  );
  assert.match(result.stdout, /ok\s+no path \(Railway MONGO_URL\)/);
  assert.match(result.stdout, /ok\s+srv host, no path/);
  assert.doesNotMatch(result.stdout, /FAIL/);
});

// High-level `aws s3 mv` emits tagging headers even with --copy-props none.
// R2 rejects x-amz-tagging-directive, stranding a valid dump under .incoming/.
test("mongo-r2-backup.sh > promotes through R2-compatible low-level copies", () => {
  const promoteStart = script.indexOf("promote_object()");
  const promote = script.slice(promoteStart, script.indexOf("\nlog ", promoteStart));
  assert.match(
    promote,
    /aws_r2 s3api copy-object/,
    "promotion must use low-level copy-object without tagging directives",
  );
  assert.doesNotMatch(promote, /aws s3 mv/);
  assert.doesNotMatch(promote, /tagging-directive|copy-props/);
  assert.match(promote, /promoted archive size mismatch/);

  const checksumCopy = promote.indexOf(
    'promote_object "$tmp_checksum_key" "$final_checksum_key"',
  );
  const archiveCopy = promote.indexOf(
    'promote_object "$tmp_key" "$final_key"',
  );
  const firstDelete = promote.indexOf("aws_r2 s3api delete-object");
  assert.ok(
    checksumCopy >= 0 &&
      archiveCopy > checksumCopy &&
      firstDelete > archiveCopy,
    "copy checksum then archive before deleting either quarantine source",
  );
});

test("mongo-r2-backup.sh > disables aws-cli socket timeout for R2 UploadPart", () => {
  assert.match(
    script,
    /aws --cli-read-timeout 0 --cli-connect-timeout 60/,
    "R2 UploadPart stalled past the 60s default on 2026-08-27",
  );
  assert.match(script, /AWS_MAX_ATTEMPTS=/);
  assert.match(script, /aws_r2 s3 cp -/);
  assert.doesNotMatch(
    script.replace(/#.*/g, ""),
    /^\s*aws s3 /m,
    "live S3 calls must go through aws_r2 so the timeout flags apply",
  );
});

test("mongo-r2-backup.sh > never logs the connection string", () => {
  // The URI carries the backup credential; the old log line was safe only by
  // accident. Keep it that way.
  assert.doesNotMatch(
    script,
    /log\s+["'][^"']*\$\{?MONGO_BACKUP_URI/,
    "must not interpolate MONGO_BACKUP_URI into a log line",
  );
});

test("mongo-r2-backup.sh > pings the dead-man only after a verified promotion", () => {
  const promoteIdx = script.indexOf('log "promoted ${final_key} with SHA-256 sidecar"');
  const deadmanIdx = script.indexOf('if [ -n "${BACKUP_DEADMAN_URL:-}" ]');
  assert.ok(promoteIdx >= 0 && deadmanIdx > promoteIdx);
  assert.match(
    script.slice(deadmanIdx),
    /curl -fsS --max-time 20 "\$BACKUP_DEADMAN_URL"/,
  );
  assert.doesNotMatch(
    script.slice(script.indexOf("# --- 1. Guard"), promoteIdx),
    /BACKUP_DEADMAN_URL/,
    "a partial/failed upload must never reset the success dead-man",
  );
});

test("scripts/backup/railway.json > cron schedule and NEVER restart", () => {
  assert.equal(railwayJson.deploy?.restartPolicyType, "NEVER");
  assert.equal(railwayJson.deploy?.cronSchedule, "0 17 * * *");
  assert.equal(railwayJson.deploy?.numReplicas, 1);
  assert.equal(
    railwayJson.deploy?.startCommand,
    "/usr/local/bin/mongo-r2-backup",
  );
});

test("backup image > pins MongoDB 8.3-compatible tools and copies only mongodump", () => {
  assert.match(dockerfile, /MONGO_TOOLS_VERSION=100\.17\.0/);
  assert.match(dockerfile, /bin\/mongodump/);
  assert.doesNotMatch(
    dockerfile,
    /bin\/\*/,
    "the producer image must not ship unused database tools",
  );
});

// aws-cli v2.23.0+ turns on default CRC checksums that Cloudflare R2 rejects
// with 501 Not Implemented, crashing every backup. The producer image MUST pin
// the CLI below 2.23.0; an unpinned `awscli-exe-linux-x86_64.zip` silently
// re-breaks R2 on the next rebuild. See aws/aws-cli#9214.
test("backup image > pins aws-cli below the 2.23.0 R2 checksum break", () => {
  const pin = dockerfile.match(/AWSCLI_VERSION=(\d+)\.(\d+)\.(\d+)/);
  assert.ok(pin, "Dockerfile must pin AWSCLI_VERSION (not the unversioned zip)");
  const [major, minor] = [Number(pin[1]), Number(pin[2])];
  assert.ok(
    major === 2 && minor < 23,
    `aws-cli must be pinned < 2.23.0 for R2; found ${pin[1]}.${pin[2]}.${pin[3]}`,
  );
  // The download URL must consume the pin, not fetch "latest".
  assert.match(
    dockerfile,
    /awscli-exe-linux-x86_64-\$\{AWSCLI_VERSION\}\.zip/,
    "the aws-cli download must use the pinned ${AWSCLI_VERSION}, never the unversioned latest zip",
  );
  assert.doesNotMatch(
    dockerfile,
    /awscli-exe-linux-x86_64\.zip/,
    "must not download the unversioned (latest) aws-cli zip",
  );
});

// The pin is the real fix, but keep the documented env workaround wired too so
// the low-level s3api calls stay R2-safe if the pin is ever bumped.
test("mongo-r2-backup.sh > disables default aws-cli upload checksums for R2", () => {
  assert.match(script, /AWS_REQUEST_CHECKSUM_CALCULATION=when_required/);
  assert.match(script, /AWS_RESPONSE_CHECKSUM_VALIDATION=when_required/);
});

test("local restore proof > is immutable, isolated, exact, and self-cleaning", () => {
  assert.match(
    localRestoreProof,
    /mongo\/railway-2026-07-28T044029Z\.archive\.gz/,
  );
  assert.match(localRestoreProof, /expected_size=194561472/);
  assert.match(
    localRestoreProof,
    /expected_sha=c64cf53b98d1e79b84eaa73970b494de999b2a64ea33b9cc623c6b3830c7693e/,
  );
  assert.match(localRestoreProof, /\[ "\$archive_sha" != "\$expected_sha" \]/);
  assert.match(localRestoreProof, /mongo:8\.3\.7/);
  assert.match(localRestoreProof, /--stopOnError/);
  assert.match(localRestoreProof, /users:\s*760/);
  assert.match(localRestoreProof, /usermycashbacks:\s*1410613/);
  assert.match(localRestoreProof, /offer_id/);
  assert.match(localRestoreProof, /offer_name/);
  assert.match(localRestoreProof, /trap cleanup EXIT INT TERM/);
  assert.match(localRestoreProof, /mktemp -d/);
  assert.doesNotMatch(
    localRestoreProof,
    /Developer\/gogocash-backups/,
    "proof must not touch the user's existing backup directory",
  );
  assert.doesNotMatch(
    localRestoreProof,
    /printf[^\n]*MONGO_BACKUP_R2_(ACCESS|SECRET)/,
    "credentials must never be printed",
  );
});
