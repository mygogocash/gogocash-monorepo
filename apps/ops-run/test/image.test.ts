/**
 * The ops-run image contract (#3042 S9): apps/ops-run/Dockerfile and the
 * `ops-run` wrapper it installs at /usr/local/bin/ops-run.
 *
 * ops-run is the only path for Gate-2 database writes, so a review of its
 * image must be a review of these files. The static half pins what the
 * Dockerfile may contain (digest-pinned bases, the hidden-code scan before
 * npm, the exact install closure, the files the runtime ships, the baked
 * build id, a non-root idle container). The behavioural half runs the real
 * wrapper with a stand-in for node, so the cleared environment, the argument
 * pass-through and the refusals are proven, not read. The image itself is
 * built and smoke-tested against a replica set by .depot/workflows/ops-run-rs0.yml.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { G4_FORWARDED_ENV } from "../src/g4-source.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8");

const DOCKERFILE = "apps/ops-run/Dockerfile";
const WRAPPER = "apps/ops-run/docker/ops-run";
const IMAGE_SHA_FILE = "/etc/ops-run/image-sha";
const NODE_BINARY = "/usr/local/bin/node";
const ENTRY = "/app/apps/ops-run/bin/ops-run.ts";
const FORWARDED = [
  "OPS_RUN_MONGO_URI",
  "OPS_RUN_PRE_APPLY_DUMP_PREFIX",
  "OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS",
  ...G4_FORWARDED_ENV,
];
const FIXED_PATH = "/usr/local/bin:/usr/bin:/bin";
const FIXED_HOME = "/nonexistent";
const OPS_RUN_UID = "10001";

interface Instruction {
  op: string;
  args: string;
}

/**
 * Dockerfile instructions in order, with continuation lines joined and
 * comment lines dropped, as the Docker parser does
 * (scripts/migration/test/loader-image.test.mjs reads the loader the same way).
 */
function instructions(source: string): Instruction[] {
  const out: Instruction[] = [];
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
    out.push({ op: (at === -1 ? text : text.slice(0, at)).toUpperCase(), args: at === -1 ? "" : text.slice(at + 1).trim() });
  }
  assert.equal(pending, "", "the Dockerfile must not end inside a continuation");
  return out;
}

const dockerfile = (): Instruction[] => instructions(read(DOCKERFILE));
const ofOp = (list: Instruction[], op: string): Instruction[] => list.filter((item) => item.op === op);
/** The image reference of a FROM, without flags or `AS name`. */
const fromImage = (args: string): string => args.split(/\s+/).filter((part) => !part.startsWith("--"))[0] ?? "";
/** The index of the last FROM (the tsconfig targets ES2022, which has no findLastIndex). */
const lastFromAt = (list: Instruction[]): number => list.map((item) => item.op).lastIndexOf("FROM");
const buildStage = (list: Instruction[]): Instruction[] => list.slice(0, lastFromAt(list));
const runtimeStage = (list: Instruction[]): Instruction[] => list.slice(lastFromAt(list));
const words = (args: string): string[] => args.split(/\s+/).filter(Boolean);

/** The wrapper's code: comment-only lines dropped, so prose cannot satisfy or trip a pin. */
const wrapperCode = (): string =>
  read(WRAPPER)
    .split("\n")
    .filter((line) => !/^\s*#/.test(line))
    .join("\n");

test("every FROM is the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins; no frontend, ADD or download", () => {
  const admin = /^FROM (node:26\.5\.1-slim@sha256:[0-9a-f]{64})\b/m.exec(read("apps/admin/Dockerfile"));
  assert.ok(admin, "apps/admin/Dockerfile pins node:26.5.1-slim by digest");
  const list = dockerfile();
  const froms = ofOp(list, "FROM");
  assert.equal(froms.length, 2, "a build stage and a runtime stage");
  for (const { args } of froms) assert.equal(fromImage(args), admin[1], `FROM ${args} must be the pinned node:26.5.1-slim digest`);
  assert.match(froms[0]!.args, /\sAS build$/, "the first stage is named build");

  const source = read(DOCKERFILE);
  // A `# syntax=` directive pulls a BuildKit frontend image by tag.
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(ofOp(list, "ADD").length, 0, "ADD can fetch a URL; the image uses COPY only");
  for (const { args } of ofOp(list, "RUN")) {
    assert.doesNotMatch(args, /\b(?:curl|wget)\b/, "nothing is downloaded outside npm's lockfile-verified install");
    assert.doesNotMatch(args, /\|\s*(?:sudo\s+)?(?:ba|da|z)?sh\b/, "nothing is piped to a shell");
    assert.doesNotMatch(args, /\bapt(?:-get)?\b/, "no system packages are added to the base image");
  }
});

test("the build stage scans for hidden code before npm runs, then installs and proves only the ops-run closure", () => {
  const build = buildStage(dockerfile());
  const runs = ofOp(build, "RUN");
  const scanAt = build.findIndex((item) => item.op === "RUN" && /\bnode scripts\/check-hidden-code\.mjs\b/.test(item.args));
  assert.notEqual(scanAt, -1, "the build stage runs scripts/check-hidden-code.mjs");
  const scan = words(build[scanAt]!.args);
  assert.deepEqual(scan, ["node", "scripts/check-hidden-code.mjs", "--dir", "apps/ops-run", "--dir", "scripts", "--dir", "docs"]);
  // Everything taken from the build context is in place before the scan, so
  // every file the runtime later copies out of this stage has been scanned.
  const contextCopies = build.map((item, at) => ({ item, at })).filter(({ item }) => item.op === "COPY" && !item.args.startsWith("--from="));
  assert.ok(contextCopies.length > 0);
  for (const { item, at } of contextCopies) assert.ok(at < scanAt, `COPY ${item.args} must come before the hidden-code scan`);

  const ci = runs.filter((item) => /\bnpm ci\b/.test(item.args));
  assert.equal(ci.length, 1, "exactly one npm ci");
  const ciAt = build.indexOf(ci[0]!);
  assert.ok(ciAt > scanAt, "npm ci runs after the hidden-code scan");
  const [install, closure, ...rest] = ci[0]!.args.split("&&").map((part) => words(part).join(" "));
  assert.equal(rest.length, 0, "npm ci and the closure check are the whole RUN");
  assert.equal(install, "npm ci --ignore-scripts --omit=dev --no-audit --no-fund --workspace @gogocash/ops-run");
  assert.equal(closure, "node scripts/migration/install-closure.mjs --workspace @gogocash/ops-run");
  assert.doesNotMatch(read(DOCKERFILE), /--include=dev|include-workspace-root/);
  // The only other npm command bootstraps the packageManager npm, before any
  // repository file is present (the root devEngines gate).
  const npmRuns = runs.filter((item) => /\bnpm\b/.test(item.args) && item !== ci[0]);
  assert.deepEqual(
    npmRuns.map((item) => item.args),
    [`npm install --global npm@${JSON.parse(read("package.json")).packageManager.replace(/^npm@/, "")}`],
  );
  assert.ok(build.indexOf(npmRuns[0]!) < build.findIndex((item) => item.op === "COPY"), "npm is bootstrapped before any COPY");

  const copied = contextCopies.flatMap(({ item }) => words(item.args).slice(0, -1));
  for (const path of ["package.json", "package-lock.json", ".npmrc", "apps/ops-run/package.json"]) {
    assert.ok(copied.includes(path), `the build stage copies ${path}`);
  }
});

test("the runtime ships only scanned build-stage files: the closure, the workspace sources, the ledger checker, the G6 generator and lock, and the wrapper", () => {
  const runtime = runtimeStage(dockerfile());
  assert.equal(ofOp(runtime, "RUN").filter((item) => /\bnpm\b|\bnpx\b/.test(item.args)).length, 0, "the runtime runs no npm");
  const copies = ofOp(runtime, "COPY");
  for (const { args } of copies) {
    assert.match(args, /^--from=build /, `the runtime copies from the scanned build stage only: COPY ${args}`);
    assert.doesNotMatch(args, /--chown|--chmod/, "copied files stay root-owned; modes are set in a RUN");
  }
  assert.deepEqual(
    copies.map(({ args }) => words(args).slice(1)),
    [
      ["/app/node_modules", "/app/node_modules"],
      ["/app/apps/ops-run/package.json", "/app/apps/ops-run/package.json"],
      ["/app/apps/ops-run/bin", "/app/apps/ops-run/bin"],
      ["/app/apps/ops-run/src", "/app/apps/ops-run/src"],
      ["/app/apps/ops-run/manifests", "/app/apps/ops-run/manifests"],
      // src/ledger-rules.ts imports ../../../scripts/check-migration-ledger.mjs.
      ["/app/scripts/check-migration-ledger.mjs", "/app/scripts/check-migration-ledger.mjs"],
      // src/steps/g6-roles-drift.ts imports the generator, the ops grants and
      // the plan lock; g6-roles-drift.test.ts pins that the two modules import
      // only node builtins and each other, so nothing else is needed.
      ["/app/scripts/migration/lib/g6-roles.mjs", "/app/scripts/migration/lib/g6-roles.mjs"],
      ["/app/scripts/migration/lib/g6-ops-grants.mjs", "/app/scripts/migration/lib/g6-ops-grants.mjs"],
      ["/app/docs/migration/g6-plan.lock.json", "/app/docs/migration/g6-plan.lock.json"],
      ["/app/apps/ops-run/docker/ops-run", "/usr/local/bin/ops-run"],
    ],
    "no test/, tsconfig, .npmrc, lockfile or broad copy reaches the runtime",
  );
  const workdir = ofOp(runtime, "WORKDIR");
  assert.deepEqual(workdir.map(({ args }) => args), ["/app/apps/ops-run"]);
  assert.ok(
    ofOp(runtime, "RUN").some((item) => /\bchmod 0555 \/usr\/local\/bin\/ops-run\b/.test(item.args)),
    "the wrapper is read-only and executable",
  );
});

test("the image bakes its build commit into a read-only, root-owned file, never an ENV a runtime variable could override", () => {
  const list = dockerfile();
  const runtime = runtimeStage(list);
  assert.equal(ofOp(buildStage(list), "ARG").filter((item) => item.args.startsWith("OPS_RUN_")).length, 0);
  const args = ofOp(runtime, "ARG");
  assert.deepEqual(args.map((item) => item.args), ["OPS_RUN_IMAGE_SHA"], "one build arg, with no default");
  const writer = ofOp(runtime, "RUN").find((item) => item.args.includes(IMAGE_SHA_FILE));
  assert.ok(writer, `a RUN writes ${IMAGE_SHA_FILE}`);
  const script = writer.args;
  // Only 40 lower-case hex characters pass: a case pattern rejects any other
  // character (a newline included) and the length must be exactly 40.
  assert.match(script, /case "\$sha" in \*\[!0-9a-f\]\*\|''\)/);
  assert.match(script, /\[ "\$\{#sha\}" -eq 40 \]/);
  assert.match(script, /printf '%s\\n' "\$sha" > \/etc\/ops-run\/image-sha/);
  assert.match(script, /chown root:root \/etc\/ops-run\/image-sha/);
  assert.match(script, /chmod 0444 \/etc\/ops-run\/image-sha/);
  assert.ok(runtime.indexOf(args[0]!) < runtime.indexOf(writer), "the ARG is declared before the RUN reads it");
  const user = ofOp(runtime, "USER").at(-1);
  assert.ok(user && runtime.indexOf(writer) < runtime.indexOf(user), "the file is written as root, before the USER drop");
  assert.equal(
    ofOp(list, "ENV").filter((item) => /OPS_RUN_/.test(item.args)).length,
    0,
    "no ENV sets an OPS_RUN_ variable: the build id comes from the baked file only",
  );
});

test("the image runs as a non-root user, exposes nothing and idles: no ENTRYPOINT or CMD runs ops-run", () => {
  const list = dockerfile();
  const runtime = runtimeStage(list);
  assert.equal(ofOp(list, "EXPOSE").length, 0, "no EXPOSE");
  assert.equal(ofOp(list, "HEALTHCHECK").length, 0, "no HEALTHCHECK: nothing listens");
  assert.equal(ofOp(list, "VOLUME").length, 0, "the dump volume is the service's mount, not the image's");
  const users = ofOp(runtime, "USER");
  assert.equal(users.length, 1);
  assert.equal(users[0]!.args, `${OPS_RUN_UID}:${OPS_RUN_UID}`, "a fixed non-root uid, so the founder can own the dump volume");
  assert.ok(
    ofOp(runtime, "RUN").some(
      (item) =>
        item.args.includes(`groupadd --system --gid ${OPS_RUN_UID} opsrun`) &&
        item.args.includes(`useradd --system --uid ${OPS_RUN_UID} --gid opsrun`),
    ),
    "the runtime creates the opsrun user with that uid",
  );
  // The node base image's ENTRYPOINT (docker-entrypoint.sh) would run
  // `node <arg>` for an unknown first argument; it is cleared.
  const entrypoints = ofOp(runtime, "ENTRYPOINT");
  assert.deepEqual(entrypoints.map((item) => item.args), ["[]"]);
  const cmds = ofOp(runtime, "CMD");
  assert.equal(cmds.length, 1);
  const cmd = JSON.parse(cmds[0]!.args) as unknown;
  assert.ok(Array.isArray(cmd) && cmd.every((part) => typeof part === "string"), "CMD is exec form");
  assert.deepEqual((cmd as string[]).slice(0, 2), ["/bin/sh", "-c"]);
  const idle = (cmd as string[])[2] ?? "";
  assert.match(idle, /^trap 'exit 0' TERM INT; /, "the idle process exits 0 on SIGTERM");
  assert.doesNotMatch(idle, /ops-run|node/, "the main process never runs ops-run or node");
  assert.ok(runtime.indexOf(users[0]!) < runtime.indexOf(cmds[0]!), "the USER drop comes before CMD");
});

test("no ARG or ENV name reads as a secret to Trivy DS-0031, and no credential or production name is in the image files", () => {
  const SECRET_LIKE = /(?:^|_)(?:KEY|TOKEN|TKN|SECRET|PASS|PASSWD|PASSWORD|ACCESS|APIKEY|API_KEY|CREDENTIALS?|AUTH)(?:_|$)/i;
  for (const { op, args } of dockerfile().filter((item) => item.op === "ARG" || item.op === "ENV")) {
    const name = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(args)?.[1] ?? "";
    assert.doesNotMatch(name, SECRET_LIKE, `${op} ${name} would be flagged by DS-0031`);
  }
  for (const file of [DOCKERFILE, WRAPPER]) {
    const text = read(file);
    for (const banned of [/mongodb(?:\+srv)?:\/\/[^\s"']*@/, /gogocash-prod/, /railway\.(?:app|internal)/, /\.mongodb\.net/]) {
      assert.doesNotMatch(text, banned, `${file} must not contain ${banned}`);
    }
  }
});

test("there is no railway.json: the private service and its config are the founder's deploy step", () => {
  assert.equal(existsSync(resolve(repoRoot, "apps/ops-run/railway.json")), false);
});

test("the wrapper is POSIX sh that clears the environment and starts node with no flags, values never on a command line", () => {
  const source = read(WRAPPER);
  assert.ok((statSync(resolve(repoRoot, WRAPPER)).mode & 0o111) !== 0, "the wrapper is executable");
  assert.ok(source.startsWith("#!/bin/sh\n"), "a plain #!/bin/sh shebang, with no flags");
  const code = wrapperCode();
  assert.match(code, /^set -eu$/m);
  assert.doesNotMatch(code, /set -[a-z]*x|xtrace|set -o verbose/, "no tracing: a trace would print values");
  assert.doesNotMatch(code, /\bNODE_[A-Z_]+/, "the wrapper never names a NODE_ variable, so it can forward none");
  assert.doesNotMatch(code, /\beval\b/);

  // One `env -i`, which sets only the fixed values and the build id read
  // from the baked file, then a cleared shell reads the forwarded values on
  // file descriptor 3.
  const cleared = /^exec \/usr\/bin\/env -i (.*) \\$/m.exec(code);
  assert.ok(cleared, "exactly one `exec /usr/bin/env -i ...` line");
  assert.equal(code.split("env -i").length - 1, 1);
  assert.equal(cleared[1], `PATH=${FIXED_PATH} HOME=${FIXED_HOME} OPS_RUN_IMAGE_SHA="$image_sha"`);
  assert.match(code, /^ {2}\/bin\/sh -c '$/m, "the cleared process is /bin/sh, named by absolute path");
  assert.match(code, new RegExp(`^IFS= read -r image_sha 2>/dev/null < ${IMAGE_SHA_FILE.replaceAll("/", "\\/")} \\|\\| :$`, "m"));
  assert.doesNotMatch(code, /\$\{?OPS_RUN_IMAGE_SHA\b/, "a variable named OPS_RUN_IMAGE_SHA in the environment is never read");

  // The hand-off: one here-document line per forwarded variable, `1<value>`
  // when set and empty when unset, read back in the same order.
  const handoff = /^exec 3<<HANDOFF\n([\s\S]*?)\nHANDOFF$/m.exec(code);
  assert.ok(handoff, "the values go to file descriptor 3 through a here-document");
  assert.deepEqual(
    handoff[1]!.split("\n"),
    FORWARDED.map((name) => `\${${name}+1}\${${name}-}`),
  );
  assert.match(code, new RegExp(`^ {4}for name in ${FORWARDED.join(" ")}; do$`, "m"));
  assert.match(code, /^ {6}IFS= read -r line <&3 \|\| :$/m);
  assert.match(code, /^ {8}1\*\) export "\$name=\$\{line#1\}" ;;$/m);
  assert.match(code, /^ {4}exec 3<&-$/m, "descriptor 3 is closed before node starts");
  // Only the env -i line and the final exec start programs, and neither
  // carries a forwarded value.
  for (const line of code.split("\n").filter((l) => /\bexec \/usr\/bin\/env\b/.test(l))) {
    for (const name of FORWARDED) assert.ok(!line.includes(name), `a value would reach a command line: ${line.trim()}`);
  }
  const node = code.split("\n").filter((line) => line.includes(NODE_BINARY));
  assert.deepEqual(
    node.map((line) => line.trim()),
    [`exec /usr/bin/env -u PWD -u OLDPWD -u SHLVL -u _ ${NODE_BINARY} ${ENTRY} "$@"`],
    "node runs the entry directly, with no node flags; env -u drops only what the shell itself exported",
  );
  assert.match(code, /^ {2}' ops-run "\$@"$/m, "the operator's arguments pass through untouched");
  assert.match(code, /^umask 077$/m, "files node creates are private by default");
});

/** A runnable copy of the wrapper whose absolute paths point at a stand-in node and a test build id. */
function standIn(t: { after: (fn: () => void) => void }): { wrapper: string; shaFile: string; run: (args: string[], env: NodeJS.ProcessEnv, input?: string) => ReturnType<typeof spawnSync> } {
  const dir = mkdtempSync(join(tmpdir(), "ops-run-wrapper-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const shaFile = join(dir, "image-sha");
  const dump = join(dir, "dump.mjs");
  writeFileSync(
    dump,
    [
      'import { readFileSync } from "node:fs";',
      'const exit = process.argv.find((arg) => arg.startsWith("--exit="));',
      "process.stdout.write(JSON.stringify({ env: process.env, argv: process.argv.slice(2), execArgv: process.execArgv, stdin: readFileSync(0, \"utf8\") }));",
      "if (exit) process.exitCode = Number(exit.slice(7));",
      "",
    ].join("\n"),
  );
  for (const path of [process.execPath, dump, shaFile]) {
    assert.match(path, /^[A-Za-z0-9._/-]+$/, `the stand-in path must be shell-safe: ${path}`);
  }
  const source = read(WRAPPER);
  for (const literal of [NODE_BINARY, ENTRY, IMAGE_SHA_FILE]) {
    assert.ok(wrapperCode().includes(literal), `the wrapper names ${literal}`);
  }
  const wrapper = join(dir, "ops-run");
  writeFileSync(
    wrapper,
    source.replaceAll(NODE_BINARY, process.execPath).replaceAll(ENTRY, dump).replaceAll(IMAGE_SHA_FILE, shaFile),
  );
  chmodSync(wrapper, 0o755);
  return {
    wrapper,
    shaFile,
    run: (args, env, input) => spawnSync(wrapper, args, { env, encoding: "utf8", input: input ?? "" }),
  };
}

const SHA = "0123456789abcdef0123456789abcdef01234567";
/**
 * The stand-in's report. On macOS the system adds __CF_USER_TEXT_ENCODING to
 * every process's environment, after any `env -i`; it is dropped from the
 * report there only. The image is Linux, and CI runs this file on Linux.
 */
const parse = (stdout: string | Buffer) => {
  const seen = JSON.parse(String(stdout)) as { env: Record<string, string>; argv: string[]; execArgv: string[]; stdin: string };
  if (process.platform === "darwin") delete seen.env.__CF_USER_TEXT_ENCODING;
  return seen;
};

test("the wrapper hands node exactly the allowed environment, the operator's arguments and stdin untouched", (t) => {
  const { shaFile, run } = standIn(t);
  writeFileSync(shaFile, `${SHA}\n`);
  const uri = "mongodb://synthetic-user:synthetic-pass@127.0.0.1:27017/synthetic?replicaSet=rs0";
  // Shell syntax in a value must arrive verbatim: the here-document expands
  // the variable once and never re-reads what it substituted.
  const prefix = "/var/lib/ops-run/dumps with $HOME `id` \\n and a trailing space ";
  const args = ["images-on", "--environment", "preview", "two words", "it's \"quoted\"", "$HOME", "*", "", "line\nbreak"];
  const result = run(
    args,
    {
      // A hostile environment: no PATH entry exists, so any command the
      // wrapper looked up by name would fail.
      PATH: "/nonexistent-ops-run-path",
      HOME: "/tmp/elsewhere",
      NODE_OPTIONS: "--require=/nonexistent/preload.cjs",
      NODE_PATH: "/nonexistent/modules",
      NODE_TLS_REJECT_UNAUTHORIZED: "0",
      LD_LIBRARY_PATH: "/nonexistent/lib",
      OPS_RUN_IMAGE_SHA: "f".repeat(40),
      OPS_RUN_MONGO_URI: uri,
      OPS_RUN_PRE_APPLY_DUMP_PREFIX: prefix,
      OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS: "30",
      MULTI_LINE: "first\nSECOND=line",
      "DOTTED.NAME": "x",
    },
    "synthetic stdin\n",
  );
  assert.equal(result.status, 0, String(result.stderr));
  const seen = parse(result.stdout);
  assert.deepEqual(seen.env, {
    PATH: FIXED_PATH,
    HOME: FIXED_HOME,
    OPS_RUN_IMAGE_SHA: SHA,
    OPS_RUN_MONGO_URI: uri,
    OPS_RUN_PRE_APPLY_DUMP_PREFIX: prefix,
    OPS_RUN_PRE_APPLY_DUMP_RETENTION_DAYS: "30",
  });
  assert.deepEqual(seen.argv, args);
  assert.deepEqual(seen.execArgv, [], "node is started with no flags");
  assert.equal(seen.stdin, "synthetic stdin\n", "stdin reaches node (the S6 role steps read passwords from it)");
  assert.equal(String(result.stderr), "");
});

test("the wrapper forwards a dump variable only when it is set, and an empty one as empty", (t) => {
  const { shaFile, run } = standIn(t);
  writeFileSync(shaFile, `${SHA}\n`);
  const unset = run(["images-on"], { PATH: "/usr/bin:/bin" });
  assert.equal(unset.status, 0, String(unset.stderr));
  assert.deepEqual(parse(unset.stdout).env, { PATH: FIXED_PATH, HOME: FIXED_HOME, OPS_RUN_IMAGE_SHA: SHA });

  const empty = run(["images-on"], { OPS_RUN_PRE_APPLY_DUMP_PREFIX: "", OPS_RUN_MONGO_URI: "mongodb://127.0.0.1/synthetic" });
  assert.equal(empty.status, 0, String(empty.stderr));
  assert.deepEqual(parse(empty.stdout).env, {
    PATH: FIXED_PATH,
    HOME: FIXED_HOME,
    OPS_RUN_IMAGE_SHA: SHA,
    OPS_RUN_MONGO_URI: "mongodb://127.0.0.1/synthetic",
    OPS_RUN_PRE_APPLY_DUMP_PREFIX: "",
  });
});

test("the wrapper forwards G4 evidence-source variables when set, and drops them when unset", (t) => {
  const { shaFile, run } = standIn(t);
  writeFileSync(shaFile, `${SHA}\n`);
  const unset = run(["images-on"], { PATH: "/usr/bin:/bin" });
  assert.equal(unset.status, 0, String(unset.stderr));
  for (const name of G4_FORWARDED_ENV) {
    assert.equal(name in parse(unset.stdout).env, false, name);
  }

  const set = run(["images-on"], {
    OPS_RUN_G4_SOURCE: "depot",
    OPS_RUN_G4_DEPOT_TOKEN: "synthetic-depot-read",
    OPS_RUN_G4_GITHUB_TOKEN: "synthetic-github-read",
    OPS_RUN_G4_GITHUB_RUN_ID: "41234567890",
    OPS_RUN_G4_BUCKET_ACCOUNT: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    OPS_RUN_G4_BUCKET_NAME: "gogocash-mongo-backups",
    OPS_RUN_G4_BUCKET_OBJECT: "g4/mongo-restore-drill.json",
    OPS_RUN_G4_BUCKET_ACCESS_ID: "synthetic-access-id",
    OPS_RUN_G4_BUCKET_ACCESS_KEY: "synthetic-access-key",
  });
  assert.equal(set.status, 0, String(set.stderr));
  const env = parse(set.stdout).env;
  assert.equal(env.OPS_RUN_G4_SOURCE, "depot");
  assert.equal(env.OPS_RUN_G4_DEPOT_TOKEN, "synthetic-depot-read");
  assert.equal(env.OPS_RUN_G4_GITHUB_TOKEN, "synthetic-github-read");
  assert.equal(env.OPS_RUN_G4_GITHUB_RUN_ID, "41234567890");
  assert.equal(env.OPS_RUN_G4_BUCKET_ACCOUNT, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(env.OPS_RUN_G4_BUCKET_NAME, "gogocash-mongo-backups");
  assert.equal(env.OPS_RUN_G4_BUCKET_OBJECT, "g4/mongo-restore-drill.json");
  assert.equal(env.OPS_RUN_G4_BUCKET_ACCESS_ID, "synthetic-access-id");
  assert.equal(env.OPS_RUN_G4_BUCKET_ACCESS_KEY, "synthetic-access-key");
});

test("the wrapper passes node's exit code through, so a refused apply still exits 4", (t) => {
  const { shaFile, run } = standIn(t);
  writeFileSync(shaFile, SHA); // no trailing newline: still read
  for (const code of [0, 2, 3, 4, 5]) {
    const result = run(["images-on", `--exit=${code}`], {});
    assert.equal(result.status, code, String(result.stderr));
  }
});

test("the wrapper refuses a missing or malformed build id, and a multi-line value, without starting node or echoing a value", (t) => {
  const { shaFile, run } = standIn(t);
  const missing = run(["images-on"], {});
  assert.equal(missing.status, 2);
  assert.equal(String(missing.stdout), "", "node never started");
  assert.match(String(missing.stderr), /^ops-run: refusing to start: \/.*image-sha does not hold the 40-hex commit the image was built from\.\n$/);

  for (const bad of ["local", SHA.slice(1), `${SHA}0`, SHA.toUpperCase(), `sha256:${"a".repeat(64)}`, `${SHA} extra`, ""]) {
    writeFileSync(shaFile, `${bad}\n`);
    const result = run(["images-on"], {});
    assert.equal(result.status, 2, `build id ${JSON.stringify(bad)} must be refused`);
    assert.equal(String(result.stdout), "");
  }

  writeFileSync(shaFile, `${SHA}\n`);
  for (const name of FORWARDED) {
    const result = run(["images-on"], { [name]: "mongodb://127.0.0.1/synthetic\nsecret-tail" });
    assert.equal(result.status, 2, `${name} with a newline must be refused`);
    assert.equal(String(result.stdout), "");
    assert.ok(!String(result.stderr).includes("secret-tail"), "the value is not echoed");
    assert.match(String(result.stderr), /^ops-run: refusing to start: .* must each be one line \(values not echoed\)\.\n$/);
  }
});

test("the README records the image: the wrapper command form, the build id file, the uid and the unpublished bake target", () => {
  const readme = read("apps/ops-run/README.md");
  const at = readme.indexOf("\n### In the container\n");
  assert.notEqual(at, -1, "the README must have an 'In the container' section");
  const end = readme.indexOf("\n## ", at + 1);
  assert.ok(readme.slice(at, end).includes("\n### The image\n"), "followed by a 'The image' section");
  const prose = readme.slice(at, end === -1 ? undefined : end).replace(/\s+/g, " ");
  for (const required of [
    "'ops-run images-on --environment preview'",
    "`/usr/local/bin/ops-run`",
    "`env -i`",
    "`/etc/ops-run/image-sha`",
    "`OPS_RUN_IMAGE_SHA`",
    "uid 10001",
    "`/app/apps/ops-run`",
    "`depot bake ops-run`",
    "no GHCR tag",
    ".depot/workflows/ops-run-rs0.yml",
  ]) {
    assert.ok(prose.includes(required), `the README's image section must state ${required}`);
  }
  assert.doesNotMatch(readme, /railway ssh[^\n]*\n?[^\n]*'node bin\/ops-run\.ts/, "operators run the wrapper, never node directly");
});
