/**
 * The sync-bridge image and Railway config contract (#3020 packaging):
 * apps/sync-bridge/Dockerfile and apps/sync-bridge/railway.json.
 *
 * Static only, so it runs in the unit tier without Docker. It pins what the
 * Dockerfile may contain (digest-pinned bases, the hidden-code scan before
 * npm, the exact install closure, the files the runtime ships, a non-root
 * user, the exec-form entry), proves the runtime COPY list covers every file
 * the two entries import or read (so a missing COPY fails here, not at the
 * first deploy), and pins the Railway deploy keys. The image itself is built
 * and smoke-tested by .depot/workflows/sync-bridge-image.yml.
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, posix, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel: string): string => readFileSync(resolve(repoRoot, rel), "utf8");

const DOCKERFILE = "apps/sync-bridge/Dockerfile";
const RAILWAY = "apps/sync-bridge/railway.json";
const BRIDGE_UID = "10001";
const ENTRY = "/app/apps/sync-bridge/bin/sync-bridge.ts";
const WORKSPACES = ["@gogocash/sync-bridge", "@gogocash/data-model", "@gogocash/db"];
/** The runtime's install closure: the drivers and the two package dependencies. */
const ALLOWED_BARE = new Set(["mongodb", "pg", "bson", "ajv"]);

interface Instruction {
  op: string;
  args: string;
}

/**
 * Dockerfile instructions in order, with continuation lines joined and
 * comment lines dropped, as the Docker parser does (the same reader as
 * apps/ops-run/test/image.test.ts and scripts/migration/test/loader-image.test.mjs).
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

/** Repository paths (no leading /app/) the runtime COPY instructions create. */
function runtimePaths(): string[] {
  return ofOp(runtimeStage(dockerfile()), "COPY").map(({ args }) => {
    const destination = words(args).at(-1) ?? "";
    assert.ok(destination.startsWith("/app/"), `COPY ${args} must land under /app`);
    return destination.slice("/app/".length);
  });
}

test("every FROM is the NODE_SLIM_DIGEST image apps/admin/Dockerfile pins; no frontend, ADD, download or mount", () => {
  const admin = /^FROM (node:26\.5\.1-slim@sha256:[0-9a-f]{64})\b/m.exec(read("apps/admin/Dockerfile"));
  assert.ok(admin, "apps/admin/Dockerfile pins node:26.5.1-slim by digest");
  const list = dockerfile();
  const froms = ofOp(list, "FROM");
  assert.equal(froms.length, 2, "a build stage and a runtime stage");
  for (const { args } of froms) assert.equal(fromImage(args), admin[1], `FROM ${args} must be the pinned node:26.5.1-slim digest`);
  assert.match(froms[0]!.args, /\sAS build$/, "the first stage is named build");
  assert.doesNotMatch(froms[1]!.args, /\sAS\s/i, "the runtime stage is the last, unnamed stage");

  const source = read(DOCKERFILE);
  // A `# syntax=` directive pulls a BuildKit frontend image by tag.
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(ofOp(list, "ADD").length, 0, "ADD can fetch a URL; the image uses COPY only");
  for (const { args } of ofOp(list, "RUN")) {
    assert.doesNotMatch(args, /^--/, "no RUN flags: no --mount (a secret or cache mount) and no --network");
    assert.doesNotMatch(args, /\b(?:curl|wget)\b/, "nothing is downloaded outside npm's lockfile-verified install");
    assert.doesNotMatch(args, /\|\s*(?:sudo\s+)?(?:ba|da|z)?sh\b/, "nothing is piped to a shell");
    assert.doesNotMatch(args, /\bapt(?:-get)?\b/, "no system packages are added to the base image");
  }
});

test("no ARG or ENV names a secret or a connection string, and the image sets no SYNC_BRIDGE_ variable", () => {
  // DS-0031 (Trivy) flags a secret-looking ARG or ENV name; a URI or URL name
  // would invite a connection string at build time, where it is baked into
  // the image history.
  const SECRET_LIKE = /(?:^|_)(?:KEY|TOKEN|TKN|SECRET|PASS|PASSWD|PASSWORD|ACCESS|APIKEY|API_KEY|CREDENTIALS?|AUTH|URI|URL)(?:_|$)/i;
  const list = dockerfile();
  for (const { op, args } of list.filter((item) => item.op === "ARG" || item.op === "ENV")) {
    const name = /^([A-Za-z_][A-Za-z0-9_]*)/.exec(args)?.[1] ?? "";
    assert.doesNotMatch(name, SECRET_LIKE, `${op} ${name} names a secret or a connection string`);
    assert.doesNotMatch(args, /\bSYNC_BRIDGE_/, `${op} ${args}: the bridge's variables come from the service only`);
    assert.doesNotMatch(args, /\bNODE_(?:OPTIONS|TLS_REJECT_UNAUTHORIZED|EXTRA_CA_CERTS)\b/, `${op} ${args}: no node flags or TLS override`);
  }
  for (const file of [DOCKERFILE, RAILWAY]) {
    const text = read(file);
    for (const banned of [/(?:mongodb(?:\+srv)?|postgres(?:ql)?):\/\/[^\s"']*@/, /gogocash-prod/, /railway\.(?:app|internal)/, /\.mongodb\.net/, /\.psdb\.cloud/]) {
      assert.doesNotMatch(text, banned, `${file} must not contain ${banned}`);
    }
  }
});

test("the build stage scans for hidden code before npm runs, then installs and proves only the three-workspace closure", () => {
  const build = buildStage(dockerfile());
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
  for (const path of ["package.json", "package-lock.json", ".npmrc", "apps/sync-bridge/package.json", "packages/data-model/package.json", "packages/db/package.json"]) {
    assert.ok(copied.includes(path), `the build stage copies ${path}`);
  }
  for (const path of copied) {
    assert.doesNotMatch(path, /(?:^|\/)(?:test|tsconfig\.json|bench|evidence|ddl\/draft)(?:\/|$)/, `${path} never enters the image`);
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
const IMAGE_WORKSPACES = ["apps/sync-bridge", "packages/data-model", "packages/db", "packages/money"];

test("the build stage copies every workspace manifest before npm ci, so npm installs the closure install-closure computes", () => {
  // npm ci reads the whole lockfile. A workspace whose folder is missing from
  // the build context drops out of npm's tree, and with it the runtime edges
  // that keep packages the selected workspaces reach through devDependencies
  // out of --omit=dev. With only the sync-bridge, data-model, db and money
  // manifests, npm 12.0.1 left out 20 of the 51 packages package-lock.json
  // selects on linux-x64-glibc, and install-closure failed the build
  // (reproduced without Docker in the #3020 packaging review). The closure
  // check models the install with every workspace present, so every manifest
  // is copied; a workspace the image does not run contributes nothing else.
  const build = buildStage(dockerfile());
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
    assert.ok(existsSync(resolve(repoRoot, manifest)), `${manifest} exists, so the COPY cannot fail`);
    const copy = contextCopies.find(({ args }) => words(args).slice(0, -1).includes(manifest));
    assert.deepEqual(words(copy!.args), [manifest, `./${manifest}`], `the manifest keeps its repository path: COPY ${copy!.args}`);
    if (IMAGE_WORKSPACES.includes(dir)) continue;
    const more = sources.filter((path) => path.startsWith(`${dir}/`) && path !== manifest);
    assert.deepEqual(more, [], `${dir} is not run by the image: only its manifest is copied`);
  }
  for (const path of sources) assert.ok(existsSync(resolve(repoRoot, path)), `${path} is copied from the build context but does not exist`);
});

test("the runtime ships only scanned build-stage files: the closure, the bridge and the package sources it imports", () => {
  const runtime = runtimeStage(dockerfile());
  const runs = ofOp(runtime, "RUN");
  assert.equal(runs.length, 1, "the runtime's only RUN creates the user");
  assert.match(runs[0]!.args, /^groupadd /);
  assert.doesNotMatch(runs[0]!.args, /\bnpm\b|\bnpx\b|\bnode\b|\bchown\b|\bchmod\b/, "the runtime runs no npm or node, and changes no file");
  const copies = ofOp(runtime, "COPY");
  for (const { args } of copies) {
    assert.match(args, /^--from=build /, `the runtime copies from the scanned build stage only: COPY ${args}`);
    assert.doesNotMatch(args, /--chown|--chmod/, "copied files stay root-owned, so uid 10001 cannot change them");
    const [source, destination, ...more] = words(args).slice(1);
    assert.equal(more.length, 0, `one source per COPY: ${args}`);
    assert.equal(destination, source, `the runtime keeps the build layout: ${args}`);
  }
  assert.deepEqual(
    runtimePaths(),
    [
      "node_modules",
      // Empty unless the lockfile nests a runtime package under a workspace;
      // the build stage creates them so the COPY never fails.
      "apps/sync-bridge/node_modules",
      "packages/data-model/node_modules",
      "packages/db/node_modules",
      "apps/sync-bridge/package.json",
      "apps/sync-bridge/bin",
      "apps/sync-bridge/src",
      "packages/data-model/package.json",
      "packages/data-model/src",
      "packages/db/package.json",
      "packages/db/src",
      // validateContract reads the schema at import; the transform registry
      // reads every code contract and the domain map at construction.
      "packages/db/contracts/contract.schema.json",
      "packages/db/contracts/code",
      "packages/db/ddl/domains.json",
      "packages/money/package.json",
      "packages/money/src",
      // src/ledger-draft.ts imports validateEntry; src/config.ts imports
      // archiveStampFromKey (which imports the ledger checker's parsers).
      "scripts/check-migration-ledger.mjs",
      "scripts/migration/lib/archive-age.mjs",
    ],
    "no test/, tsconfig, .npmrc, lockfile, scanner, install-closure check or broad copy reaches the runtime",
  );
  const build = buildStage(dockerfile());
  const mkdir = ofOp(build, "RUN").find((item) => /^mkdir -p /.test(item.args));
  assert.ok(mkdir, "the build stage creates the workspace node_modules folders");
  assert.deepEqual(words(mkdir.args), ["mkdir", "-p", "apps/sync-bridge/node_modules", "packages/data-model/node_modules", "packages/db/node_modules"]);
  const ciAt = build.findIndex((item) => item.op === "RUN" && /\bnpm ci\b/.test(item.args));
  assert.ok(build.indexOf(mkdir) > ciAt, "after npm ci, so the closure check sees npm's own tree");
});

// ---------------------------------------------------------------------------
// Import coverage: every repository file the entrypoints reach must be under a
// runtime COPY destination, so a missing COPY fails here without Docker.
// ---------------------------------------------------------------------------

/**
 * `new URL(...)` targets the walk must not follow, each with the reason it is
 * never read by the bridge. Each one is asserted to still exist where named.
 */
const UNREAD_URLS: ReadonlyArray<{ file: string; specifier: string; inside: string }> = [
  // The ledger checker's CLI default root. Only its main() reads it, and only
  // when the file is run as a script; the bridge imports validateEntry and the
  // front-matter parsers, which take text and read no file.
  { file: "scripts/check-migration-ledger.mjs", specifier: "../docs/migration/ledger", inside: "export function main(" },
];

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

/** The body of the top-level function that starts at `head`, up to the next top-level statement. */
function topLevelBody(source: string, head: string): [number, number] {
  const start = source.indexOf(head);
  assert.notEqual(start, -1, `${head} must exist`);
  const after = source.slice(start + head.length).search(/\n(?:export |function |const |let |class |if |\/\/|\/\*)/);
  return [start, after === -1 ? source.length : start + head.length + after];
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
    const raw = readFileSync(abs, "utf8");
    const text = code(raw);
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
        const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]!;
        bare.add(name);
      }
    }

    // new URL("x", import.meta.url), and new URL("y", BASE) where BASE is a
    // const bound to such a URL (the transform registry's ROOT). A URL used
    // only as a base is not read, so it is not reached itself.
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
      const exempt = UNREAD_URLS.find((u) => u.file === rel && u.specifier === m[2]);
      if (exempt !== undefined) {
        const [from, to] = topLevelBody(raw, exempt.inside);
        const at = raw.indexOf(`"${exempt.specifier}"`);
        assert.ok(at > from && at < to, `${rel}: ${exempt.specifier} must stay inside ${exempt.inside}`);
        continue;
      }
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

test("every file the entrypoints import or read sits under a runtime COPY, and only the closure's packages are imported", () => {
  const { files, bare } = walk([
    "apps/sync-bridge/bin/sync-bridge.ts",
    "apps/sync-bridge/bin/export-evidence.ts",
    "apps/sync-bridge/bin/flip.ts",
    "apps/sync-bridge/bin/erasure-replay.ts",
    "apps/sync-bridge/bin/reseed.ts",
  ]);
  const shipped = runtimePaths();
  const under = (path: string) => shipped.some((dest) => path === dest || path.startsWith(`${dest}/`));
  const missing = [...files].map((path) => path.replace(/\/$/, "")).filter((path) => !under(path));
  assert.deepEqual(missing, [], "a reached file is not copied into the runtime");
  for (const path of files) assert.ok(existsSync(resolve(repoRoot, path)), `${path} is reached but does not exist`);

  // The transform registry's contracts and domain map, 4 levels above
  // src/apply, which is why the runtime keeps the /app/<repo path> layout.
  for (const path of ["packages/db/contracts/code/", "packages/db/ddl/domains.json", "packages/db/contracts/contract.schema.json"]) {
    assert.ok(files.has(path), `${path} must be reached through the walk`);
  }
  // The operator commands bin/sync-bridge.ts dispatches (#3020): `status`,
  // `wait-barrier`, and the archive-meta input of `init --archive-meta -`,
  // shipped by the src COPY.
  for (const path of ["status/status.ts", "status/ports.ts", "status/archive-meta-input.ts", "flip/wait-command.ts"].map((file) => `apps/sync-bridge/src/${file}`)) {
    assert.ok(files.has(path), `${path} must be reached through the walk from bin/sync-bridge.ts`);
  }
  assert.deepEqual([...bare].filter((name) => !ALLOWED_BARE.has(name)), [], "bare imports are the closure's packages only");
  for (const name of ALLOWED_BARE) assert.ok(bare.has(name), `${name} is expected in the closure; drop it from ALLOWED_BARE if it is no longer imported`);
  // Each allowed package is a runtime dependency of one of the three workspaces.
  const runtimeDeps = new Set(
    ["apps/sync-bridge", "packages/data-model", "packages/db"].flatMap((dir) => Object.keys(JSON.parse(read(`${dir}/package.json`)).dependencies ?? {})),
  );
  for (const name of bare) assert.ok(runtimeDeps.has(name), `${name} must be a dependencies entry of a workspace the image installs`);

  // No reached file is a test, fixture or ledger entry.
  for (const path of files) assert.doesNotMatch(path, /(?:^|\/)(?:test|docs)\//, `${path} must not be needed at runtime`);
});

test("the image runs the bridge as a fixed non-root user, exec form, with nothing exposed", () => {
  const list = dockerfile();
  const runtime = runtimeStage(list);
  assert.equal(ofOp(list, "EXPOSE").length, 0, "no EXPOSE: the bridge listens on nothing");
  assert.equal(ofOp(list, "HEALTHCHECK").length, 0, "no HEALTHCHECK: the dead-man ping is the liveness signal");
  assert.equal(ofOp(list, "VOLUME").length, 0, "no VOLUME: all state is in Postgres");
  assert.equal(ofOp(list, "STOPSIGNAL").length, 0);
  assert.equal(ofOp(list, "SHELL").length, 0);

  const [create] = ofOp(runtime, "RUN");
  assert.ok(create);
  assert.equal(
    words(create.args).join(" "),
    `groupadd --system --gid ${BRIDGE_UID} syncbridge && useradd --system --uid ${BRIDGE_UID} --gid syncbridge --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin syncbridge`,
    "a system group and user with a fixed id, no home and no login shell",
  );
  const users = ofOp(runtime, "USER");
  assert.equal(users.length, 1);
  assert.equal(users[0]!.args, `${BRIDGE_UID}:${BRIDGE_UID}`);
  const userAt = runtime.indexOf(users[0]!);
  for (const item of runtime.filter((i) => i.op === "COPY" || i.op === "RUN")) {
    assert.ok(runtime.indexOf(item) < userAt, `${item.op} ${item.args} must run as root, before the USER drop`);
  }
  assert.deepEqual(ofOp(runtime, "WORKDIR").map(({ args }) => args), ["/app/apps/sync-bridge"]);
  const entrypoints = ofOp(runtime, "ENTRYPOINT");
  assert.equal(entrypoints.length, 1);
  assert.deepEqual(JSON.parse(entrypoints[0]!.args), ["node", ENTRY], "exec form: node is PID 1 and runs the entry with no flags");
  const cmds = ofOp(runtime, "CMD");
  assert.equal(cmds.length, 1);
  assert.deepEqual(JSON.parse(cmds[0]!.args), ["run"], "exec form: the default command resumes the stream");
  assert.ok(userAt < runtime.indexOf(entrypoints[0]!) && userAt < runtime.indexOf(cmds[0]!), "the USER drop comes before ENTRYPOINT and CMD");
  assert.equal(ofOp(buildStage(list), "USER").length, 0, "the build stage needs no user switch");
});

test("the Dockerfile header records the stop behaviour, the founder's deploy-time commands and that nothing publishes it", () => {
  const header = read(DOCKERFILE)
    .split("\n")
    .filter((line) => line.startsWith("#"))
    .map((line) => line.replace(/^#\s?/, ""))
    .join(" ")
    .replace(/\s+/g, " ");
  for (const required of [
    "SIGTERM",
    "SIGKILL",
    "one transaction",
    "init",
    "clear-halt",
    "export-evidence",
    "#3012",
    "docker-bake.hcl",
    "no GHCR tag",
    ".depot/workflows/sync-bridge-image.yml",
  ]) {
    assert.ok(header.includes(required), `the Dockerfile header must state ${required}`);
  }
});

test("railway.json runs one replica that never sleeps and restarts on failure only, with no build, watch, domain or port", () => {
  const text = read(RAILWAY);
  // JSON.parse rejects comments, so a parse is the comment-free check.
  const config = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(config).sort(), ["$schema", "deploy"]);
  assert.equal(config.$schema, "https://railway.com/railway.schema.json");
  // One replica in steady state (it does not stop a deploy from overlapping
  // the old and new deployment; see below); a sleeping bridge stops streaming
  // while the oplog window keeps moving; a HALTED or RESEED_REQUIRED store
  // refuses on restart (exit 4 or 3) without paging, so ON_FAILURE cannot get
  // past the halt latch.
  assert.deepEqual(config.deploy, {
    numReplicas: 1,
    sleepApplication: false,
    restartPolicyType: "ON_FAILURE",
    restartPolicyMaxRetries: 3,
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
  for (const banned of [/^build$/, /^watchPatterns$/i, /^startCommand$/i, /^cronSchedule$/i, /domain/i, /proxy/i, /^tcp/i, /^port$/i, /healthcheck/i]) {
    assert.ok(!keys.some((key) => banned.test(key)), `railway.json must not set ${banned}`);
  }
});

test("numReplicas 1 is not documented as a single-writer guarantee; the README and the Dockerfile header describe the writer lock and epoch that are", () => {
  // Railway can run the old and the new deployment at the same time during a
  // deploy, and the old one ignores SIGTERM until it is SIGKILLed. The bridge
  // takes a session-level advisory lock and claims a writer epoch with it
  // (#3020, #3012), so the README and the Dockerfile header must say that,
  // and must no longer call the guarantee a deploy blocker or say the bridge
  // takes no lock.
  const flat = (text: string) => text.replace(/\s+/g, " ");
  const readme = flat(read("apps/sync-bridge/README.md"));
  const header = flat(
    read(DOCKERFILE)
      .split("\n")
      .filter((line) => line.startsWith("#"))
      .map((line) => line.replace(/^#\s?/, ""))
      .join(" "),
  );
  for (const [name, text] of [["README.md", readme], ["Dockerfile header", header]] as const) {
    assert.doesNotMatch(text, /because there is one ordered applier/i, `${name} must not claim one replica guarantees one applier`);
    for (const required of ["numReplicas", "does not prevent", "pg_try_advisory_lock", "writer epoch", "Single writer"]) {
      assert.ok(text.includes(required), `${name} must state ${required}`);
    }
    assert.doesNotMatch(text, /deploy blocker/i, `${name} must not call the single-writer guarantee a deploy blocker any more`);
    assert.doesNotMatch(text, /takes no advisory lock/i, `${name} must not say the bridge takes no lock`);
  }
});
