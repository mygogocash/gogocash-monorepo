// Static contract for the pg-backup producer image (#3023, slice S6a).
//
// The image will one day hold the backup_ro password and two R2 key pairs,
// so a review of the image must be a review of scripts/pg-backup/Dockerfile.
// This test pins what that file may contain. It also pins that only the
// synthetic round trip builds it: no publish lane, cache-warm bake, service or
// schedule. Where the producer runs is the founder's open S6 decision, which
// this slice does not take. Zero npm dependencies; no Docker.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");

const DOCKERFILE = "scripts/pg-backup/Dockerfile";
const ROUNDTRIP = ".depot/workflows/pg-backup-roundtrip.yml";
const DRILL = ".depot/workflows/pg-restore-drill.yml";
const DIGEST_REF = /^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/;
// The aws-cli pin and the SHA-256 of each official zip. Moving the pin means
// changing these and the Dockerfile in one review, after the PGP check that
// the README's "Producer image" section describes.
const AWSCLI_VERSION = "2.22.35";
const AWSCLI_ZIP_SHA256 = {
  AWSCLI_SHA256_AMD64: "8119ccf67de875f39d386abea986738fa710be57e20d4df66fa99c7f7fd09997",
  AWSCLI_SHA256_ARM64: "eb78d271aa19073f17037c3e9c547f28f96bf17c7343d32756608269c1ffb486",
};
const INSTALL_DIR = "/opt/pg-backup";
const RUNTIME_UID = "10001";

/**
 * Dockerfile instructions in order, with continuation lines joined and
 * comment lines dropped, as the Docker parser does (the same reader as
 * scripts/migration/test/loader-image.test.mjs).
 */
function instructions(source) {
  const out = [];
  let pending = "";
  for (const raw of source.split("\n")) {
    const line = raw.trim();
    if (pending === "" && (line === "" || line.startsWith("#"))) continue;
    if (pending !== "" && line.startsWith("#")) continue;
    const continued = line.endsWith("\\");
    pending += `${continued ? line.slice(0, -1) : line} `;
    if (continued) continue;
    const text = pending.trim();
    pending = "";
    const at = text.search(/\s/);
    out.push({
      op: (at === -1 ? text : text.slice(0, at)).toUpperCase(),
      args: at === -1 ? "" : text.slice(at + 1).trim(),
    });
  }
  assert.equal(pending, "", "the Dockerfile must not end inside a continuation");
  return out;
}

const dockerfile = () => instructions(read(DOCKERFILE));
const ofOp = (list, op) => list.filter((item) => item.op === op);
const runs = () => ofOp(dockerfile(), "RUN").map((item) => item.args);
const argDefaults = () =>
  Object.fromEntries(
    ofOp(dockerfile(), "ARG").map((item) => {
      const [name, ...value] = item.args.split("=");
      return [name, value.join("=")];
    }),
  );
const workflowPgImage = (file) => {
  const match = /^\s+PG_IMAGE: "([^"]+)"$/m.exec(read(file));
  assert.ok(match, `${file} sets PG_IMAGE`);
  return match[1];
};

test("the producer Dockerfile exists, is one stage and is pinned by digest to the round trip's and the drill's PG_IMAGE", () => {
  assert.ok(existsSync(resolve(repoRoot, DOCKERFILE)), `${DOCKERFILE} must exist`);
  const source = read(DOCKERFILE);
  const froms = ofOp(dockerfile(), "FROM");
  assert.equal(froms.length, 1, "one stage: the image is the base plus aws-cli, curl and the script");
  const ops = dockerfile();
  const firstArg = ops.find((item) => item.op === "ARG");
  const firstFrom = ops.findIndex((item) => item.op === "FROM");
  assert.ok(firstArg, "PG18_IMAGE ARG must exist");
  assert.equal(firstArg.args.split("=")[0], "PG18_IMAGE", "PG18_IMAGE is the first ARG so FROM can use it");
  assert.ok(
    ops.findIndex((item) => item.op === "ARG") < firstFrom,
    "ARG PG18_IMAGE must be declared before FROM",
  );
  const image = argDefaults().PG18_IMAGE;
  assert.equal(froms[0].args, "${PG18_IMAGE}", "FROM uses the PG18_IMAGE ARG, not a duplicated digest");
  assert.match(image, DIGEST_REF, `ARG PG18_IMAGE=${image} must be tag@sha256 with nothing else`);
  // One pin governs pg_dump here and pg_restore in the round trip and the
  // drill, so a dump is always restored by the same major and minor.
  assert.equal(image, workflowPgImage(ROUNDTRIP), "ARG default equals PG_IMAGE in pg-backup-roundtrip.yml");
  assert.equal(image, workflowPgImage(DRILL), "ARG default equals PG_IMAGE in pg-restore-drill.yml");
  assert.match(image, /^postgres:18\.\d+@/, "the base is the Debian postgres:18 image");
  // A `# syntax=` directive pulls a BuildKit frontend image by tag.
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(ofOp(dockerfile(), "ADD").length, 0, "ADD can fetch a URL; the image uses COPY only");
  for (const op of ["ONBUILD", "SHELL"]) {
    assert.equal(ofOp(dockerfile(), op).length, 0, `no ${op}`);
  }
});

test("aws-cli is 2.22.35, below 2.23, from awscli.amazonaws.com, checked against a pinned SHA-256 before unzip", () => {
  const args = argDefaults();
  assert.equal(args.AWSCLI_VERSION, AWSCLI_VERSION);
  // aws-cli 2.23 sends CRC checksums on every upload, which R2 rejects, and
  // the producer's high-level `aws s3 cp` cannot opt out (scripts/backup/Dockerfile).
  const [major, minor] = args.AWSCLI_VERSION.split(".").map(Number);
  assert.ok(major === 2 && minor < 23, "aws-cli must stay below 2.23");
  for (const [name, sha] of Object.entries(AWSCLI_ZIP_SHA256)) {
    assert.equal(args[name], sha, `${name} is the pinned zip SHA-256`);
  }

  const install = runs().find((run) => /awscli\.amazonaws\.com/.test(run));
  assert.ok(install, "one RUN installs aws-cli");
  assert.match(
    install,
    /"https:\/\/awscli\.amazonaws\.com\/awscli-exe-linux-\$\{zip_arch\}-\$\{AWSCLI_VERSION\}\.zip"/,
    "the official zip for this architecture at the pinned version",
  );
  assert.match(install, /amd64\) zip_arch=x86_64; zip_sha256="\$\{AWSCLI_SHA256_AMD64\}"/);
  assert.match(install, /arm64\) zip_arch=aarch64; zip_sha256="\$\{AWSCLI_SHA256_ARM64\}"/);
  assert.match(install, /\*\) echo "[^"]*" >&2; exit 1 ;;/, "any other architecture fails the build");
  assert.match(install, /curl -fsSL --proto '=https' --tlsv1\.2 /, "the download is HTTPS only and fails on HTTP errors");
  const check = install.indexOf('sha256sum -c -');
  const unzip = install.search(/\bunzip -q\b/);
  assert.ok(check !== -1, "the zip is checked with sha256sum -c");
  assert.ok(unzip > check, "the checksum is checked before anything is unpacked");
  assert.match(install, /printf '%s {2}%s\\n' "\$\{zip_sha256\}" "\$work\/awscli\.zip" \| sha256sum -c -/);
});

test("every download is checksum-verified, nothing is piped to a shell and apt stays minimal", () => {
  for (const run of runs()) {
    if (/\b(?:curl|wget)\b[^;]*https?:/.test(run)) {
      assert.match(run, /sha256sum -c/, `a RUN that downloads must verify with sha256sum -c: ${run.slice(0, 80)}`);
    }
    assert.doesNotMatch(run, /\|\s*(?:sudo\s+)?(?:ba|da|z)?sh\b/, "nothing is piped to a shell");
    assert.doesNotMatch(run, /--allow-unauthenticated|--force-yes|trusted=yes|AllowInsecureRepositories/i);
    assert.doesNotMatch(run, /apt-get (?:-y )?(?:dist-)?upgrade/, "no unpinned upgrade of the base");
    assert.doesNotMatch(run, /\bwget\b/, "curl only");
  }
  const apt = runs().filter((run) => /apt-get install/.test(run));
  assert.equal(apt.length, 1, "one apt-get install");
  assert.match(
    apt[0],
    /apt-get install -y --no-install-recommends ca-certificates curl unzip;/,
    "exactly the CA bundle, curl (dead-man and download) and unzip",
  );
  assert.ok(apt[0].indexOf("apt-get update") < apt[0].indexOf("apt-get install"), "update and install share one RUN");
  // No --auto-remove: it could also remove base-image packages that apt
  // happens to consider unneeded.
  assert.match(apt[0], /apt-get purge -y unzip;/, "unzip is only for the install");
  assert.doesNotMatch(apt[0], /--auto-remove|autoremove/);
  assert.match(apt[0], /rm -rf \/var\/lib\/apt\/lists\/\*/);
});

test("the build fails unless aws-cli, pg_dump 18, timeout and the CA bundle are present", () => {
  const all = runs().join("\n");
  assert.match(all, /aws --version 2>&1 \| grep -q "\^aws-cli\/\$\{AWSCLI_VERSION\} "/);
  assert.match(all, /pg_dump --version \| grep -q '\^pg_dump \(PostgreSQL\) 18\\\.'/);
  assert.match(all, /timeout --version >\/dev\/null/);
  assert.match(all, /test -s \/etc\/ssl\/certs\/ca-certificates\.crt/);
  assert.match(all, /command -v psql/);
  const env = ofOp(dockerfile(), "ENV").map((item) => item.args);
  // The image's own client binaries ahead of Debian's pg_wrapper, so the
  // producer runs pg_dump 18 even as a uid without a passwd entry.
  assert.deepEqual(env, ["PATH=/usr/lib/postgresql/18/bin:$PATH"], "ENV sets PATH and nothing else");
});

test("the producer and manifest.sql are copied, unmodified and read-only, into one directory", () => {
  const list = dockerfile();
  const copies = ofOp(list, "COPY").map((item) => item.args);
  // One directory, so the script's default PG_BACKUP_MANIFEST_SQL (manifest.sql
  // beside the script) resolves without any configuration.
  assert.deepEqual(copies, [
    `scripts/pg-backup/pg-r2-backup.sh scripts/pg-backup/manifest.sql ${INSTALL_DIR}/`,
  ]);
  const perms = runs().find((run) => run.includes(`chmod 0555 ${INSTALL_DIR}/pg-r2-backup.sh`));
  assert.ok(perms, "the script is executable and read-only");
  assert.match(perms, new RegExp(`chmod 0444 ${INSTALL_DIR}/manifest\\.sql`));
  assert.ok(list.indexOf(ofOp(list, "COPY")[0]) < list.findIndex((item) => item.args === perms));
});

test("the runtime user is a dedicated non-root uid, and the entrypoint is the producer with no arguments", () => {
  const list = dockerfile();
  const users = ofOp(list, "USER");
  assert.equal(users.length, 1, "one USER");
  assert.equal(users[0].args, `${RUNTIME_UID}:${RUNTIME_UID}`, "a numeric uid:gid, so a platform can check it is non-root");
  assert.doesNotMatch(users[0].args, /^(?:root|0|postgres|999)(?::|$)/);
  const create = runs().find((run) => /\buseradd\b/.test(run));
  assert.ok(create, "the user is created");
  assert.match(create, new RegExp(`groupadd --system --gid ${RUNTIME_UID} pgbackup`));
  assert.match(
    create,
    new RegExp(`useradd --system --uid ${RUNTIME_UID} --gid ${RUNTIME_UID} --create-home --home-dir /home/pgbackup --shell /usr/sbin/nologin pgbackup`),
  );

  const entry = ofOp(list, "ENTRYPOINT");
  assert.equal(entry.length, 1);
  // It replaces the base's docker-entrypoint.sh, so no Postgres server ever
  // starts in this image.
  assert.equal(entry[0].args, `["${INSTALL_DIR}/pg-r2-backup.sh"]`);
  const cmd = ofOp(list, "CMD");
  assert.equal(cmd.length, 1);
  assert.equal(cmd[0].args, "[]", "CMD [] drops the base's `postgres` argument");
  assert.ok(list.indexOf(users[0]) < list.indexOf(entry[0]), "the USER drop comes before the ENTRYPOINT");
  assert.deepEqual(
    list.slice(list.indexOf(users[0])).map((item) => item.op),
    ["USER", "ENTRYPOINT", "CMD"],
    "nothing runs after the USER drop",
  );
  for (const op of ["EXPOSE", "HEALTHCHECK", "VOLUME"]) {
    assert.equal(ofOp(list, op).length, 0, `the producer adds no ${op}`);
  }
});

test("no value, credential name or production name is baked into the image", () => {
  const source = read(DOCKERFILE);
  const code = dockerfile()
    .map((item) => `${item.op} ${item.args}`)
    .join("\n");
  // Configuration is the environment at run time only (README, "Producer
  // environment contract"); the Dockerfile may name the variables in prose.
  assert.doesNotMatch(code, /PG_BACKUP_|AWS_ACCESS|AWS_SECRET|PGPASSWORD|AWS_PROFILE/);
  for (const banned of [
    /gogocash-prod/,
    /r2\.cloudflarestorage\.com/,
    /betteruptime|betterstack|uptime\.betterstack/i,
    /\.psdb\.cloud|planetscale\.com/i,
    /railway\.app/,
    /postgres(?:ql)?:\/\/[^\s"]*@/,
    /MONGO_BACKUP_R2_/,
  ]) {
    assert.doesNotMatch(source, banned, `${DOCKERFILE} must not contain ${banned}`);
  }
  for (const copy of ofOp(dockerfile(), "COPY")) {
    assert.doesNotMatch(copy.args, /\.env|\.npmrc|fixtures|\.test\.|\*/, `${copy.args} copies more than the producer`);
  }
});

test("no ARG or ENV name reads as a secret to the DevSecOps Trivy misconfig scan", () => {
  // Trivy's DS-0031 flags an ARG or ENV whose name looks like a credential as
  // CRITICAL (it bit #3205), even for a public value such as a zip checksum.
  const SECRET_LIKE = /(?:^|_)(?:KEY|TOKEN|TKN|SECRET|PASS|PASSWD|PASSWORD|ACCESS|APIKEY|API_KEY|CREDENTIALS?|AUTH)(?:_|$)/i;
  const names = read(DOCKERFILE)
    .split("\n")
    .map((line) => /^\s*(?:ARG|ENV)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line)?.[1])
    .filter(Boolean);
  assert.deepEqual(names.sort(), ["AWSCLI_SHA256_AMD64", "AWSCLI_SHA256_ARM64", "AWSCLI_VERSION", "PATH", "PG18_IMAGE"]);
  for (const name of names) assert.doesNotMatch(name, SECRET_LIKE, `${name} would be flagged by DS-0031`);
});

test("only CI round trip builds the image; railway.json is the draft producer host, not a bake or publish lane", () => {
  for (const file of ["docker-bake.hcl", ".depot/workflows/images.yml", ".depot/workflows/docker-cache.yml"]) {
    assert.doesNotMatch(read(file), /scripts\/pg-backup|pg-backup-producer|pgrt-producer/, `${file} must not build the producer image`);
  }
  const builders = [];
  for (const dir of [".depot/workflows", ".github/workflows"]) {
    if (!existsSync(resolve(repoRoot, dir))) continue;
    for (const file of readdirSync(resolve(repoRoot, dir)).filter((name) => /\.ya?ml$/.test(name))) {
      if (read(`${dir}/${file}`).includes(DOCKERFILE)) builders.push(`${dir}/${file}`);
    }
  }
  assert.deepEqual(builders, [ROUNDTRIP], "pg-backup-roundtrip.yml is the only workflow that names the Dockerfile");
  for (const file of ["railway.toml", "fly.toml", "Procfile"]) {
    assert.equal(existsSync(resolve(repoRoot, "scripts/pg-backup", file)), false, `scripts/pg-backup/${file} is not a host`);
  }

  const railwayPath = "scripts/pg-backup/railway.json";
  assert.ok(existsSync(resolve(repoRoot, railwayPath)), `${railwayPath} is the S6b draft`);
  const railway = JSON.parse(read(railwayPath));
  assert.equal(railway.build?.builder, "DOCKERFILE");
  assert.equal(railway.build?.dockerfilePath, DOCKERFILE);
  assert.deepEqual(railway.build?.watchPatterns, ["scripts/pg-backup/**"]);
  assert.equal(railway.deploy?.startCommand, `${INSTALL_DIR}/pg-r2-backup.sh`);
  assert.equal(railway.deploy?.restartPolicyType, "NEVER");
  assert.equal(railway.deploy?.numReplicas, 1);
  assert.equal(railway.deploy?.cronSchedule, "0 18 * * *", "after mongo-backup at 17:00 UTC");
  const railwayText = read(railwayPath);
  assert.doesNotMatch(railwayText, /PG_BACKUP_|AWS_ACCESS|AWS_SECRET|PGPASSWORD|MONGO_BACKUP/);
  assert.doesNotMatch(railwayText, /postgres(?:ql)?:\/\/[^\s"]*@/);
  assert.doesNotMatch(
    read("scripts/railway-config-drift.mjs"),
    /scripts\/pg-backup\/railway\.json/,
    "no live Railway pg-backup service: keep it out of config drift",
  );
});

test("the runbook lists the image, its user and its pins, and names the Railway draft host", () => {
  const readme = read("scripts/pg-backup/README.md");
  assert.match(readme, /^\| Producer image +\| `Dockerfile` +\|[^\n]*pg-backup-roundtrip\.yml[^\n]*\|$/m);
  assert.match(readme, /Never Depot; Railway cron `railway\.json` \(draft; no secrets; gated on #2785\)/);
  const at = readme.indexOf("\n## Producer image\n");
  assert.notEqual(at, -1, "the README must have a 'Producer image' section");
  const end = readme.indexOf("\n## ", at + 1);
  const prose = readme.slice(at, end === -1 ? undefined : end).replace(/\s+/g, " ");
  for (const required of [
    `aws-cli ${AWSCLI_VERSION}`,
    "uid 10001",
    "`PG18_IMAGE`",
    "FB5D B77F D5C1 18B8 0511 ADA8 A631 0ACC 4672 475C",
    "UNVERIFIED",
    "S6",
  ]) {
    assert.ok(prose.includes(required), `the README's image section must state ${required}`);
  }
});
