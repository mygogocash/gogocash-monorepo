/**
 * The migration-compare image and Railway config contract (#3017 K8):
 * apps/migration-compare/Dockerfile and apps/migration-compare/railway.json.
 *
 * Static only, so it runs in the unit tier without Docker. It pins what the
 * Dockerfile may contain (digest-pinned bases, the hidden-code scan before
 * npm, the exact pg-only install closure, aws-cli from the pinned zip in its
 * own stage, the files the runtime ships, a non-root user, the exec-form
 * entry), proves the runtime COPY list covers every file the two entries
 * import or read (so a missing COPY fails here, not at the first deploy), and
 * pins the Railway deploy keys. It also proves on PGlite that the synthetic
 * night the image workflow writes with test/support/night-fixture.ts is
 * COUNTING. The image itself is built, smoke-tested and run on that night
 * against a postgres:18 sidecar by .depot/workflows/migration-compare-image.yml.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, posix, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

import { computeInstallClosure, DENIED_PACKAGES, readNpmConfig } from "../../../scripts/migration/lib/install-closure.mjs";
import { EXIT, main } from "../src/main.ts";
import {
  ARCHIVE_KEY,
  DATABASE,
  HOLD_SQL,
  NIGHT,
  NIGHT_FILES,
  runSqlScript,
  snapshotStandIn,
  SNAPSHOT_ID,
} from "./support/night-fixture.ts";
import { pgliteConnection } from "./support/pglite.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8");

const DOCKERFILE = "apps/migration-compare/Dockerfile";
const RAILWAY = "apps/migration-compare/railway.json";
const README = "apps/migration-compare/README.md";
const COMPARE_UID = "10001";
const ENTRY = "/app/apps/migration-compare/bin/migration-compare-nightly.ts";
/** The workspaces npm installs: the compare (pg) and db (ajv); bson comes through the lockfile. */
const WORKSPACES = ["@gogocash/migration-compare", "@gogocash/db"];
/** The runtime's bare imports: the driver, and what data-model and db load. */
const ALLOWED_BARE = new Set(["pg", "bson", "ajv"]);
/** The aws-cli version and zip pins, the same as scripts/pg-backup/Dockerfile's. */
const AWSCLI_VERSION = "2.22.35";
const AWSCLI_DIR = "/usr/local/aws-cli";
const CA_BUNDLE = "/etc/ssl/certs/ca-certificates.crt";

const scratch = mkdtempSync(join(tmpdir(), "migration-compare-image-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

interface Instruction {
  op: string;
  args: string;
}

/**
 * Dockerfile instructions in order, with continuation lines joined and
 * comment lines dropped, as the Docker parser does (the same reader as
 * apps/sync-bridge/test/image.test.ts).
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
const words = (args: string): string[] => args.split(/\s+/).filter(Boolean);

interface Stage {
  /** The `AS` name, or null for the unnamed runtime stage. */
  readonly name: string | null;
  readonly from: Instruction;
  readonly body: Instruction[];
}

/** The instructions before the first FROM (global ARGs), and each stage. */
function stages(list: Instruction[]): { preamble: Instruction[]; stages: Stage[] } {
  const firstFrom = list.findIndex((item) => item.op === "FROM");
  const out: Stage[] = [];
  for (let at = firstFrom; at < list.length; at += 1) {
    const item = list[at]!;
    if (item.op === "FROM") {
      out.push({ name: /\sAS\s+(\S+)$/i.exec(item.args)?.[1] ?? null, from: item, body: [] });
    } else {
      out.at(-1)!.body.push(item);
    }
  }
  return { preamble: list.slice(0, firstFrom), stages: out };
}

function stage(name: string | null): Stage {
  const found = stages(dockerfile()).stages.find((item) => item.name === name);
  assert.ok(found, `the Dockerfile has a ${name ?? "runtime"} stage`);
  return found;
}

/** Repository paths (no leading /app/) the runtime copies from the build stage. */
function runtimePaths(): string[] {
  return ofOp(stage(null).body, "COPY")
    .filter(({ args }) => args.startsWith("--from=build "))
    .map(({ args }) => {
      const destination = words(args).at(-1) ?? "";
      assert.ok(destination.startsWith("/app/"), `COPY ${args} must land under /app`);
      return destination.slice("/app/".length);
    });
}

/** The install closure package-lock.json selects for the image's workspaces on linux-x64-glibc. */
function imageClosure(): { packages: Record<string, string> } {
  const lock = JSON.parse(read("package-lock.json"));
  const { legacyPeerDeps } = readNpmConfig(read(".npmrc"));
  return computeInstallClosure(lock, { workspaces: WORKSPACES, platform: { os: "linux", cpu: "x64", libc: "glibc" }, legacyPeerDeps });
}

test("three stages on the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins; no frontend, ADD or mount", () => {
  const admin = /^FROM (node:26\.5\.1-slim@sha256:[0-9a-f]{64})\b/m.exec(read("apps/admin/Dockerfile"));
  assert.ok(admin, "apps/admin/Dockerfile pins node:26.5.1-slim by digest");
  const list = dockerfile();
  const { preamble, stages: all } = stages(list);
  assert.deepEqual(
    all.map((item) => item.name),
    ["build", "awscli", null],
    "a build stage, an aws-cli stage and the unnamed runtime stage, last",
  );
  for (const { from } of all) assert.equal(fromImage(from.args), admin[1], `FROM ${from.args} must be the pinned node:26.5.1-slim digest`);
  // The only instruction before the first FROM is the aws-cli version, shared
  // by the stage that installs it and the runtime that checks it.
  assert.deepEqual(preamble, [{ op: "ARG", args: `AWSCLI_VERSION=${AWSCLI_VERSION}` }]);

  const source = read(DOCKERFILE);
  // A `# syntax=` directive pulls a BuildKit frontend image by tag.
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(ofOp(list, "ADD").length, 0, "ADD can fetch a URL; the image uses COPY only");
  for (const { args } of ofOp(list, "RUN")) {
    assert.doesNotMatch(args, /^--/, "no RUN flags: no --mount (a secret or cache mount) and no --network");
    assert.doesNotMatch(args, /\|\s*(?:sudo\s+)?(?:ba|da|z)?sh\b/, "nothing is piped to a shell");
  }
  // Only the aws-cli stage downloads or installs a system package.
  for (const { name, body } of all.filter((item) => item.name !== "awscli")) {
    for (const { args } of ofOp(body, "RUN")) {
      assert.doesNotMatch(args, /\b(?:curl|wget)\b/, `the ${name ?? "runtime"} stage downloads nothing outside npm's lockfile-verified install`);
      assert.doesNotMatch(args, /\bapt(?:-get)?\b|\bdpkg\b/, `the ${name ?? "runtime"} stage adds no system package`);
    }
  }
});

test("no ARG or ENV names a secret or a connection string, and the image sets no COMPARE_ variable", () => {
  // DS-0031 (Trivy) flags a secret-looking ARG or ENV name; a URI or URL name
  // would invite a connection string at build time, where it is baked into
  // the image history.
  const SECRET_LIKE = /(?:^|_)(?:KEY|TOKEN|TKN|SECRET|PASS|PASSWD|PASSWORD|ACCESS|APIKEY|API_KEY|CREDENTIALS?|AUTH|URI|URL)(?:_|$)/i;
  const list = dockerfile();
  assert.equal(ofOp(list, "ENV").length, 0, "no ENV: every value comes from the service environment");
  for (const { op, args } of list.filter((item) => item.op === "ARG" || item.op === "ENV")) {
    const name = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(args)?.[1] ?? "";
    assert.doesNotMatch(name, SECRET_LIKE, `${op} ${name} names a secret or a connection string`);
    assert.match(name, /^AWSCLI_/, `${op} ${name}: the only build arguments are the aws-cli pins`);
  }
  const source = read(DOCKERFILE);
  for (const banned of [/\bCOMPARE_[A-Z_]+=/, /\bAWS_(?:ACCESS_KEY_ID|SECRET_ACCESS_KEY|ENDPOINT_URL)\b/, /\bNODE_(?:OPTIONS|TLS_REJECT_UNAUTHORIZED|EXTRA_CA_CERTS)\b/]) {
    assert.doesNotMatch(
      ofOp(list, "RUN").map(({ args }) => args).join("\n"),
      banned,
      `no RUN sets ${banned}: the runner's variables come from the service only`,
    );
  }
  for (const file of [DOCKERFILE, RAILWAY]) {
    const text = read(file);
    for (const banned of [/(?:mongodb(?:\+srv)?|postgres(?:ql)?):\/\/[^\s"']*@/, /gogocash-prod/, /railway\.(?:app|internal)/, /\.mongodb\.net/, /\.psdb\.cloud/, /\.r2\.cloudflarestorage\.com/]) {
      assert.doesNotMatch(text, banned, `${file} must not contain ${banned}`);
    }
  }
  assert.doesNotMatch(source, /COMPARE_CANARY_SIGNING_KEY_FILE|BEGIN [A-Z ]*PRIVATE KEY/, "no signing key or its variable reaches the image");
});

test("the build stage scans for hidden code before npm runs, then installs and proves only the compare and db closure", () => {
  const build = stage("build").body;
  const runs = ofOp(build, "RUN");
  const scanAt = build.findIndex((item) => item.op === "RUN" && /\bnode scripts\/check-hidden-code\.mjs\b/.test(item.args));
  assert.notEqual(scanAt, -1, "the build stage runs scripts/check-hidden-code.mjs");
  // apps/ and packages/ hold only what the build stage copied (every
  // workspace manifest, and the sources of the workspaces the image runs).
  assert.deepEqual(words(build[scanAt]!.args), ["node", "scripts/check-hidden-code.mjs", "--dir", "apps", "--dir", "packages", "--dir", "scripts"]);
  // Everything taken from the build context is in place before the scan, so
  // every file the runtime later copies out of this stage has been scanned.
  const contextCopies = build.map((item, at) => ({ item, at })).filter(({ item }) => item.op === "COPY" && !item.args.startsWith("--from="));
  assert.ok(contextCopies.length > 0);
  for (const { item, at } of contextCopies) {
    assert.ok(at < scanAt, `COPY ${item.args} must come before the hidden-code scan`);
    assert.doesNotMatch(item.args, /--chown|--chmod/, "context files keep the builder's root ownership");
  }
  // Every context path sits under a scanned directory, apart from the three
  // install inputs at the root, which the scan of the repository covers in CI.
  const scanned = ["apps", "packages", "scripts"];
  const copied = contextCopies.flatMap(({ item }) => words(item.args).slice(0, -1));
  for (const path of copied) {
    if (["package.json", "package-lock.json", ".npmrc"].includes(path)) continue;
    assert.ok(scanned.some((dir) => path === dir || path.startsWith(`${dir}/`)), `${path} is copied but not scanned`);
  }
  for (const path of ["package.json", "package-lock.json", ".npmrc", "apps/migration-compare/package.json", "packages/db/package.json"]) {
    assert.ok(copied.includes(path), `the build stage copies ${path}`);
  }
  for (const path of copied) {
    assert.doesNotMatch(path, /(?:^|\/)(?:test|spike|tsconfig\.json|bench|evidence|ddl\/draft)(?:\/|$)/, `${path} never enters the image`);
  }
  // No other stage reads the build context.
  for (const { name, body } of stages(dockerfile()).stages.filter((item) => item.name !== "build")) {
    for (const { args } of ofOp(body, "COPY")) assert.match(args, /^--from=(?:build|awscli) /, `the ${name ?? "runtime"} stage copies from a stage only: COPY ${args}`);
  }

  const ci = runs.filter((item) => /\bnpm ci\b/.test(item.args));
  assert.equal(ci.length, 1, "exactly one npm ci");
  assert.ok(build.indexOf(ci[0]!) > scanAt, "npm ci runs after the hidden-code scan");
  const [install, closure, ...rest] = ci[0]!.args.split("&&").map((part) => words(part).join(" "));
  assert.equal(rest.length, 0, "npm ci and the closure check are the whole RUN");
  const flags = WORKSPACES.map((name) => `--workspace ${name}`).join(" ");
  assert.equal(install, `npm ci --ignore-scripts --omit=dev --no-audit --no-fund ${flags}`);
  assert.equal(closure, `node scripts/migration/install-closure.mjs ${flags}`);
  assert.doesNotMatch(read(DOCKERFILE), /--include=dev|include-workspace-root/);
  // The only other npm command bootstraps the packageManager npm, before any
  // repository file is present (the root devEngines gate).
  const npmRuns = runs.filter((item) => /\bnpm\b/.test(item.args) && item !== ci[0]);
  assert.deepEqual(
    npmRuns.map((item) => item.args),
    [`npm install --global npm@${JSON.parse(read("package.json")).packageManager.replace(/^npm@/, "")}`],
  );
  assert.ok(build.indexOf(npmRuns[0]!) < build.findIndex((item) => item.op === "COPY"), "npm is bootstrapped before any COPY");
});

/** The workspace folders package-lock.json records (apps/x, packages/y): every location outside node_modules but the root. */
function lockfileWorkspaces(): string[] {
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, unknown> };
  return Object.keys(lock.packages)
    .filter((location) => location !== "" && !location.startsWith("node_modules/") && !location.includes("/node_modules/"))
    .sort();
}

/** The workspaces whose sources the image runs; every other workspace contributes its manifest only. */
const IMAGE_WORKSPACES = ["apps/migration-compare", "packages/data-model", "packages/db", "packages/money"];

test("the build stage copies every workspace manifest before npm ci, so npm installs the closure install-closure computes", () => {
  // npm ci reads the whole lockfile: a workspace folder missing from the build
  // context drops out of npm's tree, and with it the edges that keep packages
  // out of --omit=dev, so install-closure (which models the install with
  // every workspace present) would fail the build. The sync-bridge image hit
  // exactly this (#3020 packaging review); every manifest is copied, and a
  // workspace the image does not run contributes nothing else.
  const build = stage("build").body;
  const scanAt = build.findIndex((item) => item.op === "RUN" && /\bnode scripts\/check-hidden-code\.mjs\b/.test(item.args));
  const ciAt = build.findIndex((item) => item.op === "RUN" && /\bnpm ci\b/.test(item.args));
  assert.ok(scanAt !== -1 && ciAt > scanAt, "the hidden-code scan runs, then npm ci");
  const contextCopies = build.filter((item, at) => item.op === "COPY" && !item.args.startsWith("--from=") && at < scanAt);
  const sources = contextCopies.flatMap(({ args }) => words(args).slice(0, -1));

  const workspaces = lockfileWorkspaces();
  assert.ok(workspaces.length > IMAGE_WORKSPACES.length, "the lockfile records the repository's workspaces");
  for (const dir of IMAGE_WORKSPACES) assert.ok(workspaces.includes(dir), `${dir} is a workspace in package-lock.json`);
  const missing = workspaces.map((dir) => `${dir}/package.json`).filter((manifest) => !sources.includes(manifest));
  assert.deepEqual(missing, [], "every workspace manifest in package-lock.json is copied into the build stage before the scan and npm ci");
  for (const dir of workspaces) {
    const manifest = `${dir}/package.json`;
    const copy = contextCopies.find(({ args }) => words(args).slice(0, -1).includes(manifest));
    assert.deepEqual(words(copy!.args), [manifest, `./${manifest}`], `the manifest keeps its repository path: COPY ${copy!.args}`);
    if (IMAGE_WORKSPACES.includes(dir)) continue;
    const more = sources.filter((path) => path.startsWith(`${dir}/`) && path !== manifest);
    assert.deepEqual(more, [], `${dir} is not run by the image: only its manifest is copied`);
  }
  for (const path of sources) assert.ok(existsSync(resolve(repoRoot, path)), `${path} is copied from the build context but does not exist`);
});

test("the closure is pg-only: pg, bson and ajv at the versions their workspaces declare, and no mongodb driver, compiler, test runner or PGlite", () => {
  const { packages } = imageClosure();
  const installed = new Map(Object.entries(packages).map(([location, version]) => [location.replace(/^node_modules\//, ""), version]));
  // The night's only driver is pg; data-model loads bson and db loads ajv.
  // bson is installed because package-lock.json does not mark it dev (data-model
  // needs it at runtime), so this pins that the lockfile keeps it that way.
  const declared: ReadonlyArray<[string, string]> = [
    ["pg", "apps/migration-compare"],
    ["bson", "packages/data-model"],
    ["ajv", "packages/db"],
  ];
  for (const [name, workspace] of declared) {
    const want = JSON.parse(read(`${workspace}/package.json`)).dependencies?.[name];
    assert.ok(want, `${workspace} declares ${name} as a runtime dependency`);
    assert.equal(installed.get(name), want, `the closure installs ${name}@${want}, the version ${workspace} declares`);
  }
  for (const name of ["mongodb", "@electric-sql/pglite", "typescript", "vitest"]) {
    assert.ok(![...installed.keys()].some((path) => path === name || path.endsWith(`/node_modules/${name}`)), `${name} must not be in the closure`);
  }
  for (const denied of DENIED_PACKAGES) assert.ok(!installed.has(denied), `${denied} is on install-closure's deny-list`);
  for (const location of Object.keys(packages)) {
    assert.ok(location.startsWith("node_modules/") && !location.includes("/node_modules/@gogocash/"), `${location}: the closure is hoisted packages only`);
  }

  // data-model and money run from source but are not installed, so a package
  // the lockfile nested under them would be missing from the image and their
  // imports would silently resolve to the hoisted copy instead.
  const lock = JSON.parse(read("package-lock.json")) as { packages: Record<string, { dev?: boolean }> };
  for (const [location, entry] of Object.entries(lock.packages)) {
    if (!/^packages\/(?:data-model|money)\/node_modules\//.test(location)) continue;
    assert.equal(entry.dev, true, `${location} is nested under a workspace the image runs but does not install`);
  }
});

test("aws-cli comes from the official zip, checked against scripts/pg-backup/Dockerfile's pins, in its own stage", () => {
  const awscli = stage("awscli").body;
  const pgBackup = instructions(read("scripts/pg-backup/Dockerfile"));
  // The same version and zip digests as the pg-backup producer: 2.23.0 sends
  // CRC checksums R2 rejects (aws/aws-cli#9214), and the digests were taken
  // after each zip's signature verified against the AWS CLI Team key.
  assert.deepEqual(
    ofOp(awscli, "ARG").map(({ args }) => args),
    ["AWSCLI_VERSION", ...ofOp(pgBackup, "ARG").map(({ args }) => args).filter((args) => args.startsWith("AWSCLI_SHA256_"))],
    "the stage reads the shared version and pins the two zip digests pg-backup pins",
  );
  assert.ok(ofOp(pgBackup, "ARG").some(({ args }) => args === `AWSCLI_VERSION=${AWSCLI_VERSION}`), "pg-backup pins the same version");
  const runs = ofOp(awscli, "RUN");
  assert.equal(runs.length, 1, "one RUN installs aws-cli");
  // Continuation lines joined with single spaces; the sha256sum line is read
  // from the source as written, because its two spaces are the format.
  const install = runs[0]!.args.replace(/\s+/g, " ");
  assert.match(install, /^set -eu; /);
  assert.match(install, /apt-get install -y --no-install-recommends ca-certificates curl unzip;/, "only the CA bundle, curl and unzip, no recommends");
  assert.match(install, /curl -fsSL --proto '=https' --tlsv1\.2 -o "\$work\/awscli\.zip" "https:\/\/awscli\.amazonaws\.com\/awscli-exe-linux-\$\{zip_arch\}-\$\{AWSCLI_VERSION\}\.zip";/);
  const source = read(DOCKERFILE);
  const checkLine = `    printf '%s  %s\\n' "\${zip_sha256}" "$work/awscli.zip" | sha256sum -c -; \\\n`;
  assert.ok(source.includes(checkLine), "the zip is checked against its pinned digest, in sha256sum's two-space format");
  assert.ok(source.indexOf(checkLine) < source.indexOf('unzip -q "$work/awscli.zip"'), "before it is unpacked");
  assert.ok(install.indexOf("sha256sum -c -;") < install.indexOf("unzip -q"));
  assert.match(install, /"\$work\/aws\/install" --install-dir \/usr\/local\/aws-cli --bin-dir \/usr\/local\/bin;/);
  assert.match(install, /aws --version 2>&1 \| grep -q "\^aws-cli\/\$\{AWSCLI_VERSION\} "$/, "the installed version is the pinned one");
  assert.equal((install.match(/https:\/\//g) ?? []).length, 1, "one download, from awscli.amazonaws.com");

  // The runtime takes only the install directory and the CA bundle from it:
  // no curl, unzip or apt list reaches the runtime.
  const fromAwscli = ofOp(stage(null).body, "COPY").filter(({ args }) => args.startsWith("--from=awscli "));
  assert.deepEqual(
    fromAwscli.map(({ args }) => words(args).slice(1)),
    [
      [AWSCLI_DIR, AWSCLI_DIR],
      [CA_BUNDLE, CA_BUNDLE],
    ],
  );
});

test("the runtime ships only stage files: the closure, the runner and CLI, the package sources they import, and aws-cli", () => {
  const runtime = stage(null).body;
  const runs = ofOp(runtime, "RUN");
  assert.equal(runs.length, 1, "the runtime's only RUN creates the user and links aws");
  assert.doesNotMatch(runs[0]!.args, /\bnpm\b|\bnpx\b|\bnode\b|\bchown\b|\bchmod\b|\bapt/, "the runtime runs no npm or node, installs nothing and changes no file mode");
  for (const { args } of ofOp(runtime, "COPY")) {
    assert.match(args, /^--from=(?:build|awscli) /, `the runtime copies from a stage only: COPY ${args}`);
    assert.doesNotMatch(args, /--chown|--chmod/, "copied files stay root-owned, so uid 10001 cannot change them");
    const [source, destination, ...more] = words(args).slice(1);
    assert.equal(more.length, 0, `one source per COPY: ${args}`);
    assert.equal(destination, source, `the runtime keeps the stage layout: ${args}`);
  }
  assert.deepEqual(
    runtimePaths(),
    [
      "node_modules",
      // Empty unless the lockfile nests a runtime package under a workspace;
      // the build stage creates them so the COPY never fails.
      "apps/migration-compare/node_modules",
      "packages/db/node_modules",
      "apps/migration-compare/package.json",
      "apps/migration-compare/bin",
      "apps/migration-compare/src",
      "packages/data-model/package.json",
      "packages/data-model/src",
      // src/point/history.ts reads T0 through archiveMeta.
      "packages/data-model/bin/archive-meta.ts",
      "packages/db/package.json",
      "packages/db/src",
      // validateContract reads the schema at import; the typed reader reads
      // every code contract and the domain map.
      "packages/db/contracts/contract.schema.json",
      "packages/db/contracts/code",
      "packages/db/ddl/domains.json",
      "packages/money/package.json",
      "packages/money/src",
    ],
    "no test/, spike/, tsconfig, .npmrc, lockfile, scanner, install-closure check or broad copy reaches the runtime",
  );
  const build = stage("build").body;
  const mkdir = ofOp(build, "RUN").find((item) => /^mkdir -p /.test(item.args));
  assert.ok(mkdir, "the build stage creates the workspace node_modules folders");
  assert.deepEqual(words(mkdir.args), ["mkdir", "-p", "apps/migration-compare/node_modules", "packages/db/node_modules"]);
  const ciAt = build.findIndex((item) => item.op === "RUN" && /\bnpm ci\b/.test(item.args));
  assert.ok(build.indexOf(mkdir) > ciAt, "after npm ci, so the closure check sees npm's own tree");
});

// ---------------------------------------------------------------------------
// Import coverage: every repository file the two entries reach must be under a
// runtime COPY destination, so a missing COPY fails here without Docker.
// ---------------------------------------------------------------------------

/**
 * Source without its comment lines (`//`, `/*` and JSDoc `*` lines), so prose
 * cannot add a specifier. Line by line on purpose: a string such as "a/*" can
 * never swallow the code after it, and a comment line this misses can only
 * add a path, which fails loud rather than hiding one.
 */
function code(source: string): string {
  return source
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
    .join("\n");
}

interface Reach {
  /** Repository-relative files and directories the entries import or read. */
  files: Set<string>;
  /** Bare package names imported. */
  bare: Set<string>;
}

function walk(entries: readonly string[]): Reach {
  const files = new Set<string>();
  const bare = new Set<string>();
  const queue = [...entries];
  const builtins = new Set(builtinModules);
  while (queue.length > 0) {
    const rel = queue.shift()!;
    if (files.has(rel)) continue;
    files.add(rel);
    if (!/\.(?:ts|mjs|js)$/.test(rel)) continue;
    const abs = resolve(repoRoot, rel);
    assert.ok(existsSync(abs) && statSync(abs).isFile(), `${rel} is imported but does not exist`);
    const text = code(readFileSync(abs, "utf8"));
    const here = dirname(rel);

    assert.doesNotMatch(text, /\brequire\s*\(|\bcreateRequire\b/, `${rel}: CommonJS loading cannot be followed`);
    assert.doesNotMatch(text, /\bimport\s*\(\s*[^"'\s]/, `${rel}: a computed import() cannot be followed`);

    const specifiers = [
      ...[...text.matchAll(/\bfrom\s*["']([^"']+)["']/g)].map((m) => m[1]!),
      ...[...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]!),
      ...[...text.matchAll(/^\s*import\s+["']([^"']+)["']/gm)].map((m) => m[1]!),
    ];
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        queue.push(posix.normalize(posix.join(here, specifier)));
      } else if (specifier.startsWith("node:")) {
        assert.ok(builtins.has(specifier.slice(5)) || builtins.has(specifier), `${rel}: ${specifier} is not a builtin`);
      } else {
        bare.add(specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!);
      }
    }

    // new URL("x", import.meta.url), and new URL("y", BASE) where BASE is a
    // const bound to such a URL. A URL used only as a base is not read, so it
    // is not reached itself.
    const bases = new Map<string, string>();
    for (const m of text.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*,?\s*\)/g)) {
      bases.set(m[1]!, posix.join(here, m[2]!));
    }
    const usedAsBase = new Set<string>();
    for (const m of text.matchAll(/new URL\(\s*["']([^"']+)["']\s*,\s*([A-Za-z_$][\w$]*)\s*,?\s*\)/g)) {
      const base = bases.get(m[2]!);
      if (base === undefined) continue;
      usedAsBase.add(m[2]!);
      queue.push(posix.normalize(posix.join(base, m[1]!)));
    }
    for (const m of text.matchAll(/(?:\bconst\s+([A-Za-z_$][\w$]*)\s*=\s*)?new URL\(\s*["']([^"']+)["']\s*,\s*import\.meta\.url\s*,?\s*\)/g)) {
      if (m[1] !== undefined && usedAsBase.has(m[1])) continue;
      queue.push(posix.normalize(posix.join(here, m[2]!)));
    }
    // Any other URL built from import.meta.url would escape the patterns above.
    const handled = [...text.matchAll(/new URL\(\s*["'][^"']+["']\s*,\s*import\.meta\.url\s*,?\s*\)/g)].length;
    const all = [...text.matchAll(/import\.meta\.url/g)].length;
    const fileUrlUses = [...text.matchAll(/fileURLToPath\(\s*import\.meta\.url\s*\)/g)].length;
    assert.equal(all, handled + fileUrlUses, `${rel}: every import.meta.url use must be a literal new URL(...) or fileURLToPath(import.meta.url)`);
  }
  return { files, bare };
}

const ENTRIES = ["apps/migration-compare/bin/migration-compare-nightly.ts", "apps/migration-compare/bin/migration-compare.ts"];

test("every file the runner and the CLI import or read sits under a runtime COPY, and only the closure's packages are imported", () => {
  const { files, bare } = walk(ENTRIES);
  const shipped = runtimePaths();
  const under = (path: string) => shipped.some((dest) => path === dest || path.startsWith(`${dest}/`));
  const missing = [...files].map((path) => path.replace(/\/$/, "")).filter((path) => !under(path));
  assert.deepEqual(missing, [], "a reached file is not copied into the runtime");
  for (const path of files) assert.ok(existsSync(resolve(repoRoot, path)), `${path} is reached but does not exist`);
  for (const path of ["packages/db/contracts/code/", "packages/db/ddl/domains.json", "packages/db/contracts/contract.schema.json"]) {
    assert.ok(files.has(path), `${path} must be reached through the walk`);
  }
  for (const path of ["src/service/runner.ts", "src/service/r2.ts", "src/main.ts", "src/point/local-snapshot.ts"].map((file) => `apps/migration-compare/${file}`)) {
    assert.ok(files.has(path), `${path} must be reached through the walk`);
  }
  assert.deepEqual([...bare].sort(), [...ALLOWED_BARE].sort(), "bare imports are exactly the closure's runtime packages");
  const { packages } = imageClosure();
  for (const name of bare) assert.ok(`node_modules/${name}` in packages, `${name} must be in the image's install closure`);
  // No reached file is a test, fixture, spike or ledger entry.
  for (const path of files) assert.doesNotMatch(path, /(?:^|\/)(?:test|spike|docs)\//, `${path} must not be needed at runtime`);
});

test("the image workflow's synthetic night needs only the image and the two fixture directories it mounts read-only", () => {
  // .depot/workflows/migration-compare-image.yml runs night-fixture.ts inside
  // the image (its closure has bson and ajv; the runner has no npm), with
  // test/support and data-model's test/fixtures mounted at their /app paths.
  const MOUNTED = ["apps/migration-compare/test/support", "packages/data-model/test/fixtures"];
  const { files, bare } = walk(["apps/migration-compare/test/support/night-fixture.ts"]);
  const shipped = [...runtimePaths(), ...MOUNTED];
  const under = (path: string) => shipped.some((dest) => path === dest || path.startsWith(`${dest}/`));
  assert.deepEqual([...files].map((path) => path.replace(/\/$/, "")).filter((path) => !under(path)), []);
  const { packages } = imageClosure();
  for (const name of bare) assert.ok(`node_modules/${name}` in packages, `the fixture imports ${name}, which the image must hold`);
});

test("the image runs the nightly runner as a fixed non-root user, exec form, with no argument and nothing exposed", () => {
  const list = dockerfile();
  const runtime = stage(null).body;
  assert.equal(ofOp(list, "EXPOSE").length, 0, "no EXPOSE: the compare listens on nothing");
  assert.equal(ofOp(list, "HEALTHCHECK").length, 0, "no HEALTHCHECK: the dead-man ping after a recorded night is the signal");
  assert.equal(ofOp(list, "VOLUME").length, 0, "no VOLUME: the night's files live in a private temporary directory");
  assert.equal(ofOp(list, "STOPSIGNAL").length, 0);
  assert.equal(ofOp(list, "SHELL").length, 0);
  assert.equal(ofOp(list, "CMD").length, 0, "no CMD: the runner refuses any argument");

  const [create] = ofOp(runtime, "RUN");
  assert.ok(create);
  assert.equal(
    words(create.args).join(" "),
    `groupadd --system --gid ${COMPARE_UID} compare && useradd --system --uid ${COMPARE_UID} --gid compare --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin compare` +
      ` && ln -s ${AWSCLI_DIR}/v2/current/bin/aws /usr/local/bin/aws && aws --version 2>&1 | grep -q "^aws-cli/\${AWSCLI_VERSION} "`,
    "a system user with a fixed id, no home and no login shell; aws on PATH, proven to run from the copied install",
  );
  assert.deepEqual(ofOp(runtime, "ARG").map(({ args }) => args), ["AWSCLI_VERSION"], "the runtime reads the shared version for its check");
  const awsCopyAt = runtime.findIndex((item) => item.op === "COPY" && item.args.startsWith(`--from=awscli ${AWSCLI_DIR} `));
  assert.ok(awsCopyAt !== -1 && awsCopyAt < runtime.indexOf(create), "aws-cli is in place before the RUN checks it");
  const users = ofOp(runtime, "USER");
  assert.equal(users.length, 1);
  assert.equal(users[0]!.args, `${COMPARE_UID}:${COMPARE_UID}`);
  const userAt = runtime.indexOf(users[0]!);
  for (const item of runtime.filter((i) => i.op === "COPY" || i.op === "RUN")) {
    assert.ok(runtime.indexOf(item) < userAt, `${item.op} ${item.args} must run as root, before the USER drop`);
  }
  assert.deepEqual(ofOp(runtime, "WORKDIR").map(({ args }) => args), ["/app/apps/migration-compare"]);
  const entrypoints = ofOp(runtime, "ENTRYPOINT");
  assert.equal(entrypoints.length, 1);
  assert.deepEqual(JSON.parse(entrypoints[0]!.args), ["node", ENTRY], "exec form: node is PID 1 and runs the runner with no flags");
  assert.ok(userAt < runtime.indexOf(entrypoints[0]!), "the USER drop comes before ENTRYPOINT");
  for (const { name, body } of stages(list).stages.filter((item) => item.name !== null)) {
    assert.equal(ofOp(body, "USER").length, 0, `the ${name} stage needs no user switch`);
  }
});

test("the Dockerfile header records what runs, the provider limit, the UNVERIFIED cron and that only the publish dispatch publishes it", () => {
  const header = read(DOCKERFILE)
    .split("\n")
    .filter((line) => line.startsWith("#"))
    .map((line) => line.replace(/^#\s?/, ""))
    .join(" ")
    .replace(/\s+/g, " ");
  for (const required of [
    "#3017",
    "bin/migration-compare-nightly.ts",
    "docker-bake.hcl",
    "no GHCR tag",
    "migration-image-publish.yml",
    ".depot/workflows/migration-compare-image.yml",
    "K16",
    "UNVERIFIED",
    "cronSchedule",
    "restartPolicyType NEVER",
    `aws-cli ${AWSCLI_VERSION}`,
    "scripts/pg-backup/Dockerfile",
    "install-closure",
    "no mongodb",
  ]) {
    assert.ok(header.includes(required), `the Dockerfile header must state ${required}`);
  }
});

test("railway.json runs one replica on a cron schedule that never restarts, with no build, watch, start command, domain or port", () => {
  const text = read(RAILWAY);
  // JSON.parse rejects comments, so a parse is the comment-free check.
  const config = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(config).sort(), ["$schema", "deploy"]);
  assert.equal(config.$schema, "https://railway.com/railway.schema.json");
  // One night per run: a failed or refused night stays failed and the
  // dead-man pages, so nothing restarts it; the cron starts the next night.
  assert.deepEqual(config.deploy, {
    numReplicas: 1,
    restartPolicyType: "NEVER",
    cronSchedule: "30 18 * * *",
  });
  const keys: string[] = [];
  const collect = (value: unknown) => {
    if (value === null || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      keys.push(key);
      collect(inner);
    }
  };
  collect(config);
  for (const banned of [/^build$/, /^watchPatterns$/i, /^startCommand$/i, /^sleepApplication$/i, /domain/i, /proxy/i, /^tcp/i, /^port$/i, /healthcheck/i]) {
    assert.ok(!keys.some((key) => banned.test(key)), `railway.json must not set ${banned}`);
  }
});

test("the README documents the image, the Railway cron as UNVERIFIED, and no longer lists the Dockerfile as not built", () => {
  const readme = read(README).replace(/\s+/g, " ");
  const section = /## Service image (.*?) ## /.exec(readme)?.[1] ?? "";
  assert.notEqual(section, "", "the README has a Service image section");
  for (const required of ["`Dockerfile`", "`railway.json`", "`30 18 * * *`", "UNVERIFIED", "migration-compare-image.yml", "migration-image-publish.yml", "K16"]) {
    assert.ok(section.includes(required), `the Service image section must state ${required}`);
  }
  const notBuilt = /## Not built (.*)$/.exec(readme)?.[1] ?? "";
  assert.notEqual(notBuilt, "");
  assert.doesNotMatch(notBuilt, /The Dockerfile, the Railway service/, "the Dockerfile is built now");
  assert.doesNotMatch(notBuilt, /it runs only the local provider until/, "K16 planetscale provider is wired");
  assert.match(notBuilt, /canary-plant\.mjs/);
  assert.match(notBuilt, /COMPARE_CANARY_MONGO_URI/);
});

// ---------------------------------------------------------------------------
// The synthetic night the image workflow writes and runs through the image.
// ---------------------------------------------------------------------------

test("night-fixture.ts writes the workflow's night into an absolute directory, and refuses anything else", () => {
  const fixture = resolve(repoRoot, "apps/migration-compare/test/support/night-fixture.ts");
  const dir = join(scratch, "written");
  const ran = spawnSync(process.execPath, [fixture, dir], { encoding: "utf8" });
  assert.equal(ran.status, 0, ran.stderr);
  assert.equal(ran.stdout, "", "nothing on stdout");
  assert.match(ran.stderr, /^night-fixture: wrote 8 files for mongo\/gogocash-preview-2026-10-02T170000Z\.archive\.gz\n$/);
  assert.deepEqual(readdirSync(dir).sort(), Object.values(NIGHT_FILES).sort());
  for (const name of readdirSync(dir)) assert.equal(statSync(join(dir, name)).mode & 0o777, 0o644, `${name} is readable by the image user and the runner`);
  assert.doesNotMatch(readdirSync(dir).map((name) => readFileSync(join(dir, name), "latin1")).join("\n"), /PRIVATE KEY/, "the signing key is never written");

  for (const args of [[], ["relative/dir"], [dir, "extra"]]) {
    const refused = spawnSync(process.execPath, [fixture, ...args], { encoding: "utf8" });
    assert.equal(refused.status, 2, `night-fixture.ts ${args.join(" ")} must exit 2`);
    assert.match(refused.stderr, /^usage: night-fixture\.ts <absolute output directory>\n$/);
  }
});

test("the written night is COUNTING through main, read from its files as the image workflow passes them", async () => {
  const fixture = resolve(repoRoot, "apps/migration-compare/test/support/night-fixture.ts");
  const dir = join(scratch, "night");
  assert.equal(spawnSync(process.execPath, [fixture, dir], { encoding: "utf8" }).status, 0);
  const file = (role: keyof typeof NIGHT_FILES) => join(dir, NIGHT_FILES[role]);

  // The workflow's order: the seed, the held snapshot, then group 2. PGlite
  // has one session, so snapshotStandIn hides group 2 inside the point's
  // transaction, as the snapshot exported before it does on postgres:18.
  const conn = await pgliteConnection();
  try {
    await runSqlScript(conn, readFileSync(file("seed"), "utf8"));
    await runSqlScript(conn, readFileSync(file("nextGroup"), "utf8"));
    const evidence = join(scratch, `compare-night-preview-${NIGHT}.json`);
    const stdout: string[] = [];
    const stderr: string[] = [];
    const code = await main(
      [
        "night",
        "--archive",
        file("archive"),
        "--archive-key",
        ARCHIVE_KEY,
        "--sha256-file",
        file("sha256"),
        "--manifest",
        file("manifest"),
        "--signature",
        file("signature"),
        "--out",
        join(scratch, "outcome.json"),
        "--provider",
        "local",
        "--snapshot",
        SNAPSHOT_ID,
        "--database",
        DATABASE,
        "--evidence-out",
        evidence,
        "--environment",
        "preview",
      ],
      {
        COMPARE_PG_URL: "postgres://u:SENTINEL_PW@127.0.0.1:1/db?sslmode=verify-full",
        COMPARE_CANARY_PUBLIC_KEY_FILE: file("publicKey"),
        COMPARE_RUN_ID: "migration-compare-image-smoke",
      },
      { stdout: (line) => stdout.push(line), stderr: (line) => stderr.push(line) },
      { connect: snapshotStandIn(conn) },
    );
    assert.equal(code, EXIT.COUNTING, stderr.join("\n"));
    const outcome = JSON.parse(stdout.at(-1)!);
    assert.equal(outcome.schema, "migration-compare-night/v1");
    assert.equal(outcome.verdict.kind, "COUNTING");
    const record = JSON.parse(readFileSync(evidence, "utf8"));
    assert.equal(record.schema, "d4-compare-night/v1");
    assert.equal(record.verdict, "EXACT");
    assert.equal(record.canaries_planted, 2);
    assert.equal(record.canaries_found, 2);
    assert.equal(record.unplanned_diffs, 0);
    assert.ok(![...stdout, ...stderr].join("\n").includes("SENTINEL"), "nothing echoes the connection string");
  } finally {
    await conn.end();
  }
});

test("the hold script exports the snapshot, writes its id for the workflow, and commits once the night is done or after 600 s", () => {
  assert.equal(
    HOLD_SQL,
    [
      "BEGIN ISOLATION LEVEL REPEATABLE READ;",
      "SELECT pg_export_snapshot() AS snapshot \\gset",
      "\\o /tmp/compare-snapshot",
      "\\qecho :snapshot",
      "\\o",
      '\\! i=0; while [ ! -e /tmp/compare-night-done ] && [ "$i" -lt 600 ]; do sleep 1; i=$((i + 1)); done',
      "COMMIT;",
      "",
    ].join("\n"),
  );
});
