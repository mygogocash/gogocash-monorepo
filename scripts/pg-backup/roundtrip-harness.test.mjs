// Contract for scripts/pg-backup/synthetic-roundtrip.sh (issue #3023, slice S4).
//
// The real round trip needs Linux and a Docker daemon, and runs only in
// pg-backup-roundtrip.yml. This harness runs the real script against fake
// docker, openssl, timeout and uname on PATH, so its own safety invariants are
// pinned on every machine: the source network is --internal, the target and
// the help container have no network, nothing is published, every password
// reaches a container only as --env NAME, the producer is bounded, and the
// EXIT trap removes every pgrt-<run id>-* container with its volumes and the
// network. It also checks that the script's assertions (exact keys, the
// concurrent-write proof, N1 to N3) fail when the fakes misbehave. No Docker,
// no Postgres, no network.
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
  // One log line per call: docker and every argument in brackets. run and
  // exec refuse an --env NAME whose variable is unset (docker would forward
  // nothing) and any option the script is not known to use.
  docker: `#!/usr/bin/env bash
set -euo pipefail
line=docker
for a in "$@"; do line="$line [$a]"; done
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
case "$sub" in
  network | rm) exit 0 ;;
  ps) printf '%s\\n' fake-container-1 fake-container-2; exit 0 ;;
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
    PG_IMAGE,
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
  for (const suffix of ["target", "help"]) {
    assert.deepEqual(flagValues(run, run.runOf(suffix), "--network"), ["none"], `${suffix} runs with --network none`);
  }
  const runs = run.docker.filter((line) => line.startsWith("docker [run]"));
  assert.equal(runs.length, 5, runs.join("\n"));
  for (const line of runs) {
    for (const flag of ["-p", "-P", "--publish", "--publish-all", "--privileged", "--network=host", "host"]) {
      assert.ok(!run.args(line).includes(flag), `docker run must not use ${flag}: ${line}`);
    }
    assert.ok(flagValues(run, line, "--name")[0].startsWith(`${PREFIX}-`), `every container is named ${PREFIX}-*`);
    assert.ok(run.args(line).includes(PG_IMAGE), "every container runs the digest-pinned image");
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

  // The producer runs the unmodified script, read-only, under a bound.
  const producerIndex = run.calls.findIndex((line) => line === run.runOf("producer"));
  assert.equal(run.calls[producerIndex - 1], "timeout 600 docker");
  assert.ok(run.args(run.runOf("producer")).includes(`/pgb/pg-r2-backup.sh`));
  assert.ok(flagValues(run, run.runOf("producer"), "--volume").some((v) => v.endsWith(":/pgb:ro")));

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
  assert.equal(run.summaryText.split("\n").filter((line) => line.startsWith("- PASS ")).length, 8);
  assertCleanedUp(run);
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
