// Contract for scripts/pg-backup/synthetic-roundtrip.sh (issue #3023, slices
// S4 and S6a).
//
// The real round trip needs Linux and a Docker daemon, and runs only in
// pg-backup-roundtrip.yml. This harness runs the real script against fake
// docker, openssl, timeout and uname on PATH, so its own safety invariants are
// pinned on every machine: the source network is --internal, the target, the
// help and the image smoke container have no network, nothing is published,
// every password reaches a container only as --env NAME, the producer runs
// from PRODUCER_IMAGE through its baked entrypoint and is bounded, and the EXIT
// trap removes every pgrt-<run id>-* container with its volumes and the
// network. It also checks that the script's assertions (the image checks,
// exact keys, the concurrent-write proof, N1 to N3) fail when the fakes
// misbehave. No Docker, no Postgres, no network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const dir = dirname(fileURLToPath(import.meta.url));
const SCRIPT = resolve(dir, "synthetic-roundtrip.sh");

const DIGEST = "d74eeac9a635390a49bc21bd49fccd973de707e2a53a76ac49b552b8712ec46f";
const PG_IMAGE = `postgres:17.11@sha256:${DIGEST}`;
// A local tag, as pg-backup-roundtrip.yml builds it; never pushed anywhere.
const PRODUCER_IMAGE = "pgrt-producer:harness-1";
const INSPECT_FORMAT = "{{.Config.User}}|{{json .Config.Entrypoint}}|{{json .Config.Cmd}}";
const RUN_ID = "harness-1";
const PREFIX = `pgrt-${RUN_ID}`;
// Every value the fake openssl hands out contains this, so a test can prove
// no generated password or key reaches a docker argv, the output or the
// summary.
const SECRET_SENTINEL = "rtsecret";

const FAKES = {
  uname: `#!/usr/bin/env bash
printf '%s\\n' "\${FAKE_UNAME:-Linux}"
`,
  // rand prints a sentinel-tagged value; req and x509 create their -out and
  // -keyout files empty.
  openssl: `#!/usr/bin/env bash
set -euo pipefail
printf 'openssl %s\\n' "$1" >> "$FAKE_LOG"
if [ "$1" = rand ]; then
  n=$(( $(cat "$FAKE_STATE/rand" 2>/dev/null || echo 0) + 1 ))
  echo "$n" > "$FAKE_STATE/rand"
  printf '${SECRET_SENTINEL}%02d\\n' "$n"
  exit 0
fi
while [ $# -gt 0 ]; do
  case "$1" in
    -out|-keyout) : > "$2"; shift 2 ;;
    *) shift ;;
  esac
done
`,
  timeout: `#!/usr/bin/env bash
printf 'timeout %s %s\\n' "$1" "$2" >> "$FAKE_LOG"
shift
exec "$@"
`,
  // One log line per call: docker and every argument in brackets, with any
  // newline inside an argument logged as a space. run and exec refuse an
  // --env NAME whose variable is unset (docker would forward nothing) and any
  // option the script is not known to use.
  docker: `#!/usr/bin/env bash
set -euo pipefail
line=docker
for a in "$@"; do line="$line [\${a//$'\\n'/ }]"; done
printf '%s\\n' "$line" >> "$FAKE_LOG"
sub="$1"
shift
check_env() {
  case "$1" in
    *=*) ;;
    *)
      if [ -z "\${!1:-}" ]; then
        printf 'fake docker: --env %s is not set\\n' "$1" >&2
        exit 9
      fi
      ;;
  esac
}
host_path() {
  local volume="$1"
  printf '%s' "\${volume%%:*}"
}
sha_of() {
  { sha256sum "$1" 2>/dev/null || shasum -a 256 "$1"; } | cut -d' ' -f1
}
case "$sub" in
  network | rm) exit 0 ;;
  ps) printf '%s\\n' fake-container-1 fake-container-2; exit 0 ;;
  image)
    [ "$1" = inspect ] || { printf 'fake docker: unexpected image command %s\\n' "$1" >&2; exit 2; }
    printf '%s|%s|%s\\n' "$FAKE_RT_IMAGE_USER" "$FAKE_RT_IMAGE_ENTRYPOINT" "$FAKE_RT_IMAGE_CMD"
    ;;
  run)
    name='' r2='' work=''
    while [ $# -gt 0 ]; do
      case "$1" in
        -d | --rm) shift ;;
        --name) name="$2"; shift 2 ;;
        --network | --network-alias | --user | --entrypoint) shift 2 ;;
        --env) check_env "$2"; shift 2 ;;
        --volume)
          case "$2" in
            *:/r2) r2="$(host_path "$2")" ;;
            *:/work:ro) work="$(host_path "$2")" ;;
          esac
          shift 2
          ;;
        -*) printf 'fake docker: unexpected run option %s\\n' "$1" >&2; exit 2 ;;
        *) break ;;
      esac
    done
    case "$name" in
      *-producer)
        key="pg/pgrt-synthetic-2026-10-03T000000Z.dump"
        for bucket in "$PGRT_PRIMARY_BUCKET" "$PGRT_OFFSITE_BUCKET"; do
          mkdir -p "$r2/$bucket/pg"
          printf 'PGDMP synthetic fixture archive bytes\\n' > "$r2/$bucket/$key"
          (cd "$r2/$bucket/pg" && { sha256sum pgrt-synthetic-2026-10-03T000000Z.dump 2>/dev/null || shasum -a 256 pgrt-synthetic-2026-10-03T000000Z.dump; } | cut -d' ' -f1) > "$r2/$bucket/$key.sha256"
          printf '%s\\n' '[' \\
            '{"kind":"meta","format":"pg-backup-manifest/v1","server_version_num":170011,"encoding":"UTF8","locale_provider":"c","datcollate":"C","datctype":"C","datlocale":null},' \\
            '{"kind":"table","schema":"billing","table":"orders","rows":7,"sum":"1","xor":"1"},' \\
            '{"kind":"table","schema":"public","table":"hot_writes","rows":20,"sum":"2","xor":"2"}' \\
            ']' > "$r2/$bucket/$key.manifest.json"
        done
        printf 'primary s3 cp %s\\n' "$key" >> "$r2/_log/aws.log"
        case "\${FAKE_RT_PRODUCER:-ok}" in
          incoming-left)
            mkdir -p "$r2/$PGRT_PRIMARY_BUCKET/pg/.incoming"
            : > "$r2/$PGRT_PRIMARY_BUCKET/pg/.incoming/left.dump"
            ;;
          offsite-delete) printf 'offsite s3api delete-object %s\\n' "$key" >> "$r2/_log/aws.log" ;;
        esac
        printf 'ping\\n' >> "$r2/_log/curl.log"
        printf '[pg-backup] done\\n'
        ;;
      *-help) printf '  --exclude-extension=PATTERN  do NOT dump the specified extension(s)\\n' ;;
      *-smoke)
        # What the image reports about itself; the hashes are of this
        # checkout unless the test asks for a stale image.
        printf 'aws=%s\\n' "$FAKE_RT_SMOKE_AWS"
        printf 'pg_dump=%s\\n' "$FAKE_RT_SMOKE_PG_DUMP"
        printf 'timeout=%s\\n' "$FAKE_RT_SMOKE_TIMEOUT"
        printf 'uid=%s\\n' "$FAKE_RT_SMOKE_UID"
        printf 'ca=%s\\n' "$FAKE_RT_SMOKE_CA"
        if [ "\${FAKE_RT_SMOKE_STALE:-0}" = 1 ]; then
          printf 'script_sha256=%064d\\n' 0
        else
          printf 'script_sha256=%s\\n' "$(sha_of "$FAKE_PGB_DIR/pg-r2-backup.sh")"
        fi
        printf 'manifest_sha256=%s\\n' "$(sha_of "$FAKE_PGB_DIR/manifest.sql")"
        ;;
      *-target) printf '%s' "$work" > "$FAKE_STATE/target-work"; printf 'fake-target-id\\n' ;;
      *) printf 'fake-container-id\\n' ;;
    esac
    ;;
  exec)
    container=''
    while [ $# -gt 0 ]; do
      case "$1" in
        -i) shift ;;
        --env)
          check_env "$2"
          # A NAME=value pair is visible to the command, as docker exec does.
          case "$2" in *=*) export "$2" ;; esac
          shift 2
          ;;
        -*) printf 'fake docker: unexpected exec option %s\\n' "$1" >&2; exit 2 ;;
        *) container="$1"; shift; break ;;
      esac
    done
    case "$*" in
      *pg_isready*) exit 0 ;;
      *"-f -"*) cat > /dev/null; exit 0 ;;
      *"WHERE source = 'writer'"*) echo 25; exit 0 ;;
      *pg_terminate_backend*) echo 1; exit 0 ;;
      *"FROM public.hot_writes"*) echo "\${FAKE_RT_SOURCE_HOT:-30}"; exit 0 ;;
      *"FROM pg_database"*) echo 0; exit 0 ;;
      *"grep -qx result=PASS"*) exit 0 ;;
      *PGRT_CONTROL*)
        case "\${PGRT_CONTROL:-}" in
          /usr/share/postgresql/17/extension/pg_trgm.control) : > "$FAKE_STATE/no-trgm"; exit 0 ;;
          *) printf 'fake docker: unexpected control file\\n' >&2; exit 2 ;;
        esac
        ;;
      *pg-restore-verify.sh*)
        # A small stand-in for the verifier's contract: sha256 first (3),
        # then the manifest compare (6), then the restore (5).
        work="$(cat "$FAKE_STATE/target-work")"
        dump='' manifest='' db=''
        while [ $# -gt 0 ]; do
          case "$1" in
            --dump) dump="\${2#/work/}"; shift 2 ;;
            --manifest) manifest="\${2#/work/}"; shift 2 ;;
            --target-db) db="$2"; shift 2 ;;
            *) shift ;;
          esac
        done
        actual="$( { sha256sum < "$work/$dump" 2>/dev/null || shasum -a 256 < "$work/$dump"; } | cut -d' ' -f1)"
        if [ "\${FAKE_RT_VERIFY_SKIP_SHA:-0}" != 1 ] && [ "$actual" != "$(cat "$work/backup.dump.sha256")" ]; then
          echo '[pg-restore-verify] FAIL sha256: the dump does not match its sidecar'
          exit 3
        fi
        rows="$(sed -n 's/^{"kind":"table","schema":"billing","table":"orders","rows":\\([0-9]*\\),.*/\\1/p' "$work/$manifest")"
        if [ "$rows" != 7 ]; then
          echo "MISMATCH billing.orders rows source=$rows restored=7"
          exit 6
        fi
        if [ -e "$FAKE_STATE/no-trgm" ]; then
          echo '[pg-restore-verify] FAIL pg_restore exit=1 error_lines=2'
          exit 5
        fi
        printf '[pg-restore-verify] restored into %s\\nPASS tables=2 rows=27\\n' "$db"
        exit 0
        ;;
      *) printf 'fake docker: unexpected exec in %s\\n' "$container" >&2; exit 2 ;;
    esac
    ;;
  *) printf 'fake docker: unexpected subcommand %s\\n' "$sub" >&2; exit 2 ;;
esac
`,
};

function runRoundTrip(t, { env = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), "pg-roundtrip-harness-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const [bin, state, tmp] = ["bin", "state", "tmp"].map((name) => {
    mkdirSync(join(root, name));
    return join(root, name);
  });
  for (const [name, body] of Object.entries(FAKES)) {
    writeFileSync(join(bin, name), body, { mode: 0o755 });
  }
  const callLog = join(root, "calls.log");
  writeFileSync(callLog, "");
  const summary = join(root, "summary.md");
  const merged = {
    PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: root,
    TMPDIR: tmp,
    FAKE_LOG: callLog,
    FAKE_STATE: state,
    FAKE_PGB_DIR: dir,
    FAKE_RT_IMAGE_USER: "10001:10001",
    FAKE_RT_IMAGE_ENTRYPOINT: '["/opt/pg-backup/pg-r2-backup.sh"]',
    FAKE_RT_IMAGE_CMD: "[]",
    FAKE_RT_SMOKE_AWS: "aws-cli/2.22.35 Python/3.12.6 Linux/6.8.0-1000 exe/x86_64.debian.13",
    FAKE_RT_SMOKE_PG_DUMP: "pg_dump (PostgreSQL) 17.11 (Debian 17.11-1.pgdg13+2)",
    FAKE_RT_SMOKE_TIMEOUT: "/usr/bin/timeout",
    FAKE_RT_SMOKE_UID: "10001",
    FAKE_RT_SMOKE_CA: "ok",
    PG_IMAGE,
    PRODUCER_IMAGE,
    PGRT_RUN_ID: RUN_ID,
    PGRT_SUMMARY_FILE: summary,
    ...env,
  };
  const childEnv = Object.fromEntries(Object.entries(merged).filter(([, value]) => value !== undefined));
  const result = spawnSync("bash", [SCRIPT], { encoding: "utf8", env: childEnv, timeout: 60_000 });
  const calls = readFileSync(callLog, "utf8").split("\n").filter(Boolean);
  const docker = calls.filter((line) => line.startsWith("docker "));
  const args = (line) => [...line.matchAll(/\[([^\]]*)\]/g)].map((m) => m[1]);
  let summaryText = "";
  try {
    summaryText = readFileSync(summary, "utf8");
  } catch {
    summaryText = "";
  }
  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    output: `${result.stdout}${result.stderr}`,
    calls,
    docker,
    args,
    // The docker run line for a container, by its name suffix.
    runOf: (suffix) => docker.find((line) => line.startsWith("docker [run]") && line.includes(`[--name] [${PREFIX}-${suffix}]`)),
    summaryText,
    tmpLeft: readdirSync(tmp),
  };
}

// The value after a flag in a bracketed docker log line.
function flagValues(run, line, flag) {
  const list = run.args(line);
  return list.flatMap((value, i) => (value === flag ? [list[i + 1]] : []));
}

function assertCleanedUp(run) {
  const tail = run.docker.slice(-3);
  assert.deepEqual(
    tail,
    [
      `docker [ps] [-aq] [--filter] [name=^${PREFIX}-]`,
      "docker [rm] [--force] [--volumes] [fake-container-1] [fake-container-2]",
      `docker [network] [rm] [${PREFIX}-net]`,
    ],
    `the EXIT trap removes every ${PREFIX}-* container with its volumes, then the network:\n${run.docker.join("\n")}`,
  );
  assert.deepEqual(run.tmpLeft, [], "the work directory is removed");
}

test("synthetic-roundtrip.sh > a full fake run passes every check and keeps the network, secret and cleanup invariants", (t) => {
  const run = runRoundTrip(t);
  assert.equal(run.status, 0, run.output);
  for (const line of [
    /^PASS producer image: user 10001:10001, aws-cli\/2\.22\.35, pg_dump 17\.11, timeout\(1\), CA bundle; the baked pg-r2-backup\.sh and manifest\.sql match this checkout$/m,
    /^PASS producer: exit 0; primary holds exactly the 3 final keys/m,
    /^PASS dead-man: exactly 1 ping, after both copies$/m,
    /^PASS concurrent writes: public\.hot_writes manifest_rows=20 source_rows_after=30$/m,
    /^PASS pg_dump --help lists --exclude-extension$/m,
    /^PASS restore-verify into a fresh target: tables=2 rows=27$/m,
    /^PASS N1 flipped dump byte: exit 3, restore_n1 never created$/m,
    /^PASS N2 tampered manifest row count: exit 6, only billing\.orders named$/m,
    /^PASS N3 missing pg_trgm\.control: pg_restore --exit-on-error, exit 5$/m,
    /^\[pgrt\] all synthetic round-trip checks passed$/m,
  ]) {
    assert.match(run.stdout, line);
  }

  // Network isolation: one --internal network; the target and the help
  // container have none; nothing is published or privileged.
  assert.equal(run.docker.filter((line) => line.startsWith("docker [network] [create]")).length, 1);
  assert.ok(run.docker.includes(`docker [network] [create] [--internal] [${PREFIX}-net]`), run.docker.join("\n"));
  for (const suffix of ["source", "writer", "producer"]) {
    const line = run.runOf(suffix);
    assert.ok(line, `no docker run for ${suffix}`);
    assert.deepEqual(flagValues(run, line, "--network"), [`${PREFIX}-net`], `${suffix} joins only the internal network`);
  }
  for (const suffix of ["target", "help", "smoke"]) {
    assert.deepEqual(flagValues(run, run.runOf(suffix), "--network"), ["none"], `${suffix} runs with --network none`);
  }
  const runs = run.docker.filter((line) => line.startsWith("docker [run]"));
  assert.equal(runs.length, 6, runs.join("\n"));
  for (const line of runs) {
    for (const flag of ["-p", "-P", "--publish", "--publish-all", "--privileged", "--network=host", "host"]) {
      assert.ok(!run.args(line).includes(flag), `docker run must not use ${flag}: ${line}`);
    }
    assert.ok(flagValues(run, line, "--name")[0].startsWith(`${PREFIX}-`), `every container is named ${PREFIX}-*`);
  }
  // The databases and the writer run the digest-pinned postgres image; the
  // producer, its pg_dump --help and the image smoke run PRODUCER_IMAGE.
  for (const [suffix, image] of [
    ["source", PG_IMAGE],
    ["writer", PG_IMAGE],
    ["target", PG_IMAGE],
    ["producer", PRODUCER_IMAGE],
    ["help", PRODUCER_IMAGE],
    ["smoke", PRODUCER_IMAGE],
  ]) {
    const list = run.args(run.runOf(suffix));
    const other = image === PG_IMAGE ? PRODUCER_IMAGE : PG_IMAGE;
    assert.equal(list.filter((value) => value === image).length, 1, `${suffix} runs ${image}`);
    assert.ok(!list.includes(other), `${suffix} must not run ${other}`);
  }

  // The image is checked before any database container starts: one value-free
  // inspect, then a smoke container as the image's own USER, with no
  // environment and no mount.
  const inspect = `docker [image] [inspect] [--format] [${INSPECT_FORMAT}] [${PRODUCER_IMAGE}]`;
  assert.equal(run.docker.filter((line) => line.startsWith("docker [image]")).length, 1);
  const smoke = run.runOf("smoke");
  const network = run.docker.findIndex((line) => line.startsWith("docker [network] [create]"));
  assert.ok(run.docker.indexOf(inspect) !== -1, run.docker.join("\n"));
  assert.ok(run.docker.indexOf(inspect) < run.docker.indexOf(smoke), "inspect, then smoke");
  assert.ok(run.docker.indexOf(smoke) < network, "the image checks run before the network and the databases");
  assert.deepEqual(flagValues(run, smoke, "--entrypoint"), ["/bin/sh"]);
  for (const flag of ["--user", "--env", "--volume"]) {
    assert.deepEqual(flagValues(run, smoke, flag), [], `the smoke container takes no ${flag}`);
  }

  // Secrets: generated by openssl rand, forwarded only as --env NAME.
  assert.ok(run.calls.filter((line) => line === "openssl rand").length >= 5);
  for (const line of run.docker) {
    assert.ok(!line.includes(SECRET_SENTINEL), `a generated secret reached a docker argv: ${line}`);
  }
  assert.ok(!run.output.includes(SECRET_SENTINEL), "no generated secret is printed");
  assert.ok(!run.summaryText.includes(SECRET_SENTINEL), "no generated secret reaches the step summary");
  assert.ok(flagValues(run, run.runOf("source"), "--env").includes("POSTGRES_PASSWORD"));
  assert.ok(flagValues(run, run.runOf("target"), "--env").includes("POSTGRES_PASSWORD"));
  assert.ok(flagValues(run, run.runOf("writer"), "--env").includes("PGPASSWORD"));
  const producerEnv = flagValues(run, run.runOf("producer"), "--env");
  for (const name of [
    "PG_BACKUP_DATABASE_PASSWORD",
    "PG_BACKUP_R2_SECRET_ACCESS_KEY",
    "PG_BACKUP_OFFSITE_R2_SECRET_ACCESS_KEY",
    "PGRT_PRIMARY_SECRET",
    "PGRT_OFFSITE_SECRET",
  ]) {
    assert.ok(producerEnv.includes(name), `the producer receives ${name} by name only`);
  }
  for (const line of run.docker) {
    for (const value of flagValues(run, line, "--env")) {
      assert.doesNotMatch(value, /(PASSWORD|SECRET)[A-Z_]*=/, `a secret is passed by value: ${value}`);
    }
  }
  const seed = run.docker.find((line) => line.startsWith("docker [exec] [-i]"));
  assert.deepEqual(flagValues(run, seed, "--env"), ["PGRT_BACKUP_RO_PASSWORD"], "the seed gets the backup_ro password by name");

  // The producer is the script baked into PRODUCER_IMAGE, run through the
  // image's own entrypoint with no argument, under a bound. Nothing replaces
  // the entrypoint and no script directory is mounted into it. It runs as the
  // host uid, so the host can read and remove what the fake R2 wrote.
  const producer = run.runOf("producer");
  const producerIndex = run.calls.findIndex((line) => line === producer);
  assert.equal(run.calls[producerIndex - 1], "timeout 600 docker");
  assert.equal(run.args(producer).at(-1), PRODUCER_IMAGE, "the image is the last argument: no command, no script path");
  assert.deepEqual(flagValues(run, producer, "--entrypoint"), [], "the producer keeps the baked entrypoint");
  assert.ok(!producer.includes("pg-r2-backup.sh"), "no script path reaches the producer's docker run");
  assert.deepEqual(
    flagValues(run, producer, "--volume").map((volume) => volume.split(":").slice(1).join(":")),
    ["/pgrt-fakebin:ro", "/pgrt-ca:ro", "/r2"],
    "only the fake tools, the throwaway CA and the fake R2 are mounted",
  );
  assert.equal(flagValues(run, producer, "--user").length, 1);
  assert.ok(flagValues(run, producer, "--env").some((value) => value.startsWith("PATH=/pgrt-fakebin:")));

  // The verifier runs with --require-rows and a summary, once per case.
  const verifies = run.docker.filter((line) => line.includes("[/pgb/pg-restore-verify.sh]"));
  assert.deepEqual(
    verifies.map((line) => flagValues(run, line, "--target-db")[0]),
    ["restore_verify", "restore_n1", "restore_n2", "restore_n3"],
  );
  for (const line of verifies) {
    assert.ok(run.args(line).includes("--require-rows"), line);
  }

  assert.match(run.summaryText, /^### PG backup synthetic round trip$/m);
  assert.equal(run.summaryText.split("\n").filter((line) => line.startsWith("- PASS ")).length, 9);
  assertCleanedUp(run);
});

test("synthetic-roundtrip.sh > PRODUCER_IMAGE must be a local pgrt-producer tag or an image id", (t) => {
  for (const image of [
    undefined,
    "",
    "pgrt-producer",
    "pgrt-producer:",
    "pgrt-producer:Upper",
    "pgrt-producer:-lead",
    "pgrt-producer:a;b",
    "ghcr.io/mygogocash/pgrt-producer:x",
    "pgrt-producer@sha256:" + DIGEST,
    PG_IMAGE,
    `sha256:${DIGEST.slice(1)}`,
    `sha256:${DIGEST.toUpperCase()}`,
  ]) {
    const run = runRoundTrip(t, { env: { PRODUCER_IMAGE: image } });
    assert.equal(run.status, 1, `${image}: ${run.output}`);
    assert.match(
      run.stderr,
      /^FAIL PRODUCER_IMAGE must be a local pgrt-producer:<tag> or an image id sha256:<64 lowercase hex>$/m,
    );
    assert.deepEqual(run.docker, [], `${image}: no docker call before PRODUCER_IMAGE is checked`);
  }
  const byId = runRoundTrip(t, { env: { PRODUCER_IMAGE: `sha256:${DIGEST}` } });
  assert.equal(byId.status, 0, byId.output);
  assert.equal(byId.args(byId.runOf("producer")).at(-1), `sha256:${DIGEST}`);
});

test("synthetic-roundtrip.sh > PG_IMAGE must be postgres:17.N pinned by a lowercase sha256 digest", (t) => {
  for (const image of [
    undefined,
    "postgres:17",
    "postgres:17.11",
    "postgres:latest",
    `postgres:17.11@sha256:${DIGEST.slice(1)}`,
    `postgres:17.11@sha256:${DIGEST.toUpperCase()}`,
    `postgres:16.4@sha256:${DIGEST}`,
    `docker.io/library/postgres:17.11@sha256:${DIGEST}`,
    `postgres@sha256:${DIGEST}`,
  ]) {
    const run = runRoundTrip(t, { env: { PG_IMAGE: image } });
    assert.equal(run.status, 1, `${image}: ${run.output}`);
    assert.match(run.stderr, /^FAIL PG_IMAGE must be postgres:17\.N@sha256:<64 lowercase hex>$/m);
    assert.deepEqual(run.docker, [], `${image}: no docker call before the pin is checked`);
  }
});

test("synthetic-roundtrip.sh > refuses to run off Linux or with a malformed run id, before any docker call", (t) => {
  const darwin = runRoundTrip(t, { env: { FAKE_UNAME: "Darwin" } });
  assert.equal(darwin.status, 1, darwin.output);
  assert.match(darwin.stderr, /Linux with Docker only/);
  assert.deepEqual(darwin.docker, []);
  for (const id of ["Upper", "-lead", "a_b", "x".repeat(42)]) {
    const run = runRoundTrip(t, { env: { PGRT_RUN_ID: id } });
    assert.equal(run.status, 1, `${id}: ${run.output}`);
    assert.deepEqual(run.docker, []);
  }
});

for (const [name, env, message] of [
  [
    "a key left under pg/.incoming/",
    { FAKE_RT_PRODUCER: "incoming-left" },
    /^FAIL the primary bucket holds 4 objects, not exactly the 3 final keys$/m,
  ],
  [
    "a delete in the offsite bucket",
    { FAKE_RT_PRODUCER: "offsite-delete" },
    /^FAIL the producer copied or deleted in the offsite bucket$/m,
  ],
  [
    "no write after the snapshot",
    { FAKE_RT_SOURCE_HOT: "20" },
    /^FAIL INCONCLUSIVE: hot_writes source_rows_after=20 is not above manifest_rows=20/m,
  ],
  [
    "a verifier that ignores the checksum",
    { FAKE_RT_VERIFY_SKIP_SHA: "1" },
    /^FAIL N1: a flipped dump byte exited 0, expected 3$/m,
  ],
]) {
  test(`synthetic-roundtrip.sh > fails on ${name}, and still cleans up`, (t) => {
    const run = runRoundTrip(t, { env });
    assert.equal(run.status, 1, run.output);
    assert.match(run.stderr, message);
    assert.doesNotMatch(run.stdout, /all synthetic round-trip checks passed/);
    assert.match(run.summaryText, /^- FAIL /m);
    assertCleanedUp(run);
  });
}

// A wrong or stale producer image fails in seconds, before the network or any
// database container exists, and the run still cleans up.
for (const [name, env, message] of [
  ["an image that runs as root", { FAKE_RT_IMAGE_USER: "0" }, /^FAIL PRODUCER_IMAGE must run as a dedicated non-root USER, not '0'$/m],
  ["an image with no USER", { FAKE_RT_IMAGE_USER: "" }, /^FAIL PRODUCER_IMAGE must run as a dedicated non-root USER, not ''$/m],
  ["an image that runs as postgres", { FAKE_RT_IMAGE_USER: "postgres" }, /^FAIL PRODUCER_IMAGE must run as a dedicated non-root USER, not 'postgres'$/m],
  [
    "an image that keeps the postgres entrypoint",
    { FAKE_RT_IMAGE_ENTRYPOINT: '["docker-entrypoint.sh"]' },
    /^FAIL PRODUCER_IMAGE entrypoint is not \["\/opt\/pg-backup\/pg-r2-backup\.sh"\]$/m,
  ],
  ["an image with a default command", { FAKE_RT_IMAGE_CMD: '["postgres"]' }, /^FAIL PRODUCER_IMAGE must have an empty CMD$/m],
  [
    "aws-cli 2.23 or later",
    { FAKE_RT_SMOKE_AWS: "aws-cli/2.23.0 Python/3.12.6 Linux/6.8.0 exe/x86_64.debian.13" },
    /^FAIL PRODUCER_IMAGE aws-cli is not the Dockerfile pin 2\.22\.35$/m,
  ],
  ["no aws-cli", { FAKE_RT_SMOKE_AWS: "sh: 1: aws: not found" }, /^FAIL PRODUCER_IMAGE aws-cli is not the Dockerfile pin 2\.22\.35$/m],
  [
    "a pg_dump minor other than PG_IMAGE's",
    { FAKE_RT_SMOKE_PG_DUMP: "pg_dump (PostgreSQL) 17.10 (Debian 17.10-1.pgdg13+1)" },
    /^FAIL PRODUCER_IMAGE pg_dump is not PostgreSQL 17\.11, the PG_IMAGE minor$/m,
  ],
  [
    "a pg_dump whose minor only starts like PG_IMAGE's",
    { FAKE_RT_SMOKE_PG_DUMP: "pg_dump (PostgreSQL) 17.110" },
    /^FAIL PRODUCER_IMAGE pg_dump is not PostgreSQL 17\.11, the PG_IMAGE minor$/m,
  ],
  ["no timeout(1)", { FAKE_RT_SMOKE_TIMEOUT: "" }, /^FAIL PRODUCER_IMAGE has no timeout\(1\), so the dump and manifest bounds would not apply$/m],
  ["a smoke container that runs as uid 0", { FAKE_RT_SMOKE_UID: "0" }, /^FAIL PRODUCER_IMAGE smoke ran as uid '0', not a non-root uid$/m],
  ["no CA bundle", { FAKE_RT_SMOKE_CA: "missing" }, /^FAIL PRODUCER_IMAGE has no CA bundle at \/etc\/ssl\/certs\/ca-certificates\.crt$/m],
  [
    "a baked script that differs from the checkout",
    { FAKE_RT_SMOKE_STALE: "1" },
    /^FAIL the pg-r2-backup\.sh baked into PRODUCER_IMAGE differs from this checkout; rebuild the image$/m,
  ],
]) {
  test(`synthetic-roundtrip.sh > fails on ${name} before any database container, and still cleans up`, (t) => {
    const run = runRoundTrip(t, { env });
    assert.equal(run.status, 1, run.output);
    assert.match(run.stderr, message);
    assert.doesNotMatch(run.stdout, /^PASS producer image/m);
    assert.equal(run.runOf("source"), undefined, "no database container starts");
    assert.ok(!run.docker.some((line) => line.startsWith("docker [network] [create]")), "no network is created");
    assert.match(run.summaryText, /^- FAIL /m);
    assertCleanedUp(run);
  });
}
