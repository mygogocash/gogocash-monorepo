// Static contract for the migration-loader image (#3022).
//
// The loader runs next to a restored production archive and, in rehearsal 3,
// holds a loader password for a rehearsal branch. Its image is therefore never
// built or deployed by an agent: this test pins what the Dockerfile, the
// entrypoint, the Railway config and the bake target may contain, so a review
// of the image is a review of these files. Zero npm dependencies.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, posix, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const read = (rel) => readFileSync(resolve(repoRoot, rel), "utf8");

const DOCKERFILE = "apps/migration-loader/Dockerfile";
const ENTRYPOINT = "apps/migration-loader/docker/entrypoint.sh";
const RAILWAY = "apps/migration-loader/railway.json";
const BAKE = "docker-bake.hcl";
const DIGEST_REF = /^[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9._-]+@sha256:[0-9a-f]{64}$/;
const PGDG_FINGERPRINT = "B97B0AFCAA1A47F044F244A07FCC7D46ACCC4CF8";

/**
 * Dockerfile instructions in order, with continuation lines joined and
 * comment lines dropped, as the Docker parser does.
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
/** The image reference of a FROM, without its `AS name`. */
const fromImage = (args) => args.split(/\s+/).filter((part) => !part.startsWith("--"))[0];
const runtimeStage = (list) => {
  const start = list.findLastIndex((item) => item.op === "FROM");
  return list.slice(start);
};

test("every FROM in the loader Dockerfile is pinned by sha256 digest", () => {
  const source = read(DOCKERFILE);
  const froms = ofOp(dockerfile(), "FROM");
  assert.ok(froms.length >= 2, "the loader image is a multi-stage build");
  for (const { args } of froms) {
    assert.match(fromImage(args), DIGEST_REF, `FROM ${args} must be pinned by @sha256`);
    assert.match(args, /@sha256:[0-9a-f]{64}/);
  }
  // A `# syntax=` directive pulls a BuildKit frontend image by tag.
  assert.doesNotMatch(source, /^#\s*syntax\s*=/im, "no unpinned dockerfile frontend");
  assert.equal(ofOp(dockerfile(), "ADD").length, 0, "ADD can fetch a URL; the loader uses COPY only");
});

test("the loader runs on the mongo:8.0.28 digest that the e2e stack and the probes pin", () => {
  const e2e = /image: (mongo:8\.0\.28@sha256:[0-9a-f]{64})/.exec(read("docker-compose.e2e.yml"));
  assert.ok(e2e, "docker-compose.e2e.yml pins mongo:8.0.28 by digest");
  assert.ok(
    read(".depot/workflows/capture-probes.yml").includes(e2e[1]),
    "capture-probes.yml pins the same mongo digest",
  );
  const runtime = runtimeStage(dockerfile());
  assert.equal(fromImage(runtime[0].args), e2e[1], "the runtime stage is the pinned mongo image");
});

test("node comes from the NODE_SLIM_DIGEST image that apps/admin/Dockerfile pins", () => {
  const admin = /^FROM (node:26\.5\.1-slim@sha256:[0-9a-f]{64})\b/m.exec(read("apps/admin/Dockerfile"));
  assert.ok(admin, "apps/admin/Dockerfile pins node:26.5.1-slim by digest");
  const list = dockerfile();
  const nodeStage = ofOp(list, "FROM").find((item) => / AS node$/i.test(item.args));
  assert.ok(nodeStage, "a stage named node");
  assert.equal(fromImage(nodeStage.args), admin[1]);
  const runtime = runtimeStage(list);
  assert.ok(
    ofOp(runtime, "COPY").some((item) => /^--from=node \/usr\/local\/bin\/node \/usr\/local\/bin\/node$/.test(item.args)),
    "the runtime copies /usr/local/bin/node from the node stage",
  );
  // Node 26's linux binary needs libatomic.so.1. The mongo base does not
  // ship it, so the dynamic linker exits 127 and the shell reports node as
  // not found. The library is copied from the digest-pinned node stage.
  const build = list.slice(0, list.findLastIndex((item) => item.op === "FROM"));
  assert.ok(
    ofOp(build, "RUN").some((item) => /ldd \/usr\/local\/bin\/node/.test(item.args) && /libatomic\.so\.1/.test(item.args)),
    "the node stage exports libatomic.so.1 from ldd of the pinned node binary",
  );
  assert.ok(
    ofOp(runtime, "COPY").some((item) => /^--from=node \/export\/node-libs\/libatomic\.so\.1 \/usr\/lib\/libatomic\.so\.1$/.test(item.args)),
    "the runtime copies libatomic.so.1 onto the dynamic linker's built-in path",
  );
  const libatomicCopy = ofOp(runtime, "COPY").find((item) => /libatomic\.so\.1/.test(item.args));
  assert.ok(
    ofOp(runtime, "RUN").some((item) => item.args === "ldconfig" && runtime.indexOf(item) > runtime.indexOf(libatomicCopy)),
    "ldconfig runs after libatomic.so.1 is copied",
  );
});

test("the build stage installs only the loader closure, without lifecycle scripts", () => {
  const list = dockerfile();
  const build = list.slice(0, list.findLastIndex((item) => item.op === "FROM"));
  const ci = ofOp(build, "RUN").filter((item) => /\bnpm ci\b/.test(item.args));
  assert.equal(ci.length, 1, "exactly one npm ci");
  assert.match(ci[0].args, /npm ci --ignore-scripts --omit=dev\b/);
  assert.match(ci[0].args, /--workspace @gogocash\/migration-loader\b/);
  assert.doesNotMatch(ci[0].args, /--include=dev|include-workspace-root/);
  for (const manifest of ["package.json", "package-lock.json"]) {
    assert.ok(
      ofOp(build, "COPY").some((item) => item.args.split(/\s+/).includes(manifest)),
      `the build stage copies ${manifest}`,
    );
  }
  const runtime = runtimeStage(list);
  assert.equal(
    ofOp(runtime, "RUN").filter((item) => /\bnpm\b/.test(item.args)).length,
    0,
    "the runtime runs no npm",
  );
  assert.ok(
    ofOp(runtime, "COPY").some((item) => /^--from=node \/app\/node_modules\b/.test(item.args)),
    "the runtime copies the installed closure from the build stage",
  );
});

/** The repository paths the runtime stage copies from the build context, in order. */
const runtimeCopies = () =>
  ofOp(runtimeStage(dockerfile()), "COPY")
    .filter((item) => !item.args.startsWith("--from="))
    .map((item) => item.args.split(/\s+/).filter((part) => !part.startsWith("--"))[0]);

test("the runtime copies the loader and the pinned inputs it reads", () => {
  const copies = runtimeCopies();
  for (const path of [
    // The loader's runtime files only: the entry, its sources, the
    // entrypoint and the manifest that makes the .ts sources ES modules.
    "apps/migration-loader/package.json",
    "apps/migration-loader/bin",
    "apps/migration-loader/src",
    "apps/migration-loader/docker",
    "packages/data-model/src",
    "packages/data-model/bin/archive-meta.ts",
    "packages/db/src",
    "packages/db/contracts",
    "packages/db/ddl",
    "docs/migration/disposition-register.json",
    "docs/migration/ledger",
    "scripts/migration/lib/archive-age.mjs",
    // The census evaluators of I6 (uniqueMembership), of the orphans check
    // (referencesScan) and of the anomaly reconciliation (moneyRulesScan),
    // and their imports, one file each.
    "scripts/migration/lib/uniqueness.mjs",
    "scripts/migration/lib/references.mjs",
    "scripts/migration/lib/money-rules.mjs",
    "apps/api/scripts/money-field-inventory.ts",
    "scripts/migration/lib/engine.mjs",
    "scripts/migration/lib/hmac-ids.mjs",
    "scripts/migration/lib/walker.mjs",
    "scripts/migration/lib/reporter.mjs",
    "scripts/migration/lib/archive-identity.mjs",
    "scripts/migration/lib/types.mjs",
    "scripts/check-migration-ledger.mjs",
  ]) {
    assert.ok(copies.includes(path), `the runtime copies ${path}`);
  }
  for (const path of copies) {
    assert.doesNotMatch(path, /^(?:\.|\.\/|\*|apps\/?$|packages\/?$|docs\/?$|scripts\/?$)/, `${path} copies too much`);
    assert.doesNotMatch(path, /\.env|\.npmrc/, `${path} must not ship configuration`);
  }
});

test("the runtime holds none of the loader's tests, benches or build files", () => {
  // The workspace as a whole would bring test/ (PGlite tests and the
  // synthetic-archive support), bench/, tsconfig.json, the README, this
  // Dockerfile and railway.json into the image. The image proof
  // (.depot/workflows/migration-loader-image.yml) checks the built image for
  // the same paths.
  const copies = runtimeCopies();
  assert.ok(!copies.includes("apps/migration-loader"), "the runtime copies the loader's runtime files, not the whole workspace");
  for (const path of copies.filter((copy) => copy.startsWith("apps/migration-loader/"))) {
    assert.match(
      path,
      /^apps\/migration-loader\/(?:package\.json|bin|src|docker)$/,
      `${path} is not a loader runtime file`,
    );
  }
  for (const path of copies) {
    assert.doesNotMatch(path, /(?:^|\/)(?:test|tests|bench|fixtures)(?:\/|$)|\.(?:test|spec)\.[cm]?[jt]s$/, `${path} is a test or bench path`);
  }
});

/**
 * Source without its comment lines, so prose cannot add a specifier (read as
 * apps/sync-bridge/test/image.test.ts reads it).
 */
const code = (source) =>
  source
    .split("\n")
    .filter((line) => !/^\s*(?:\/\/|\/\*|\*)/.test(line))
    .join("\n");

/** The repository files that relative imports reach from `entries`, and the bare packages imported. */
function reach(entries) {
  const files = new Set();
  const bare = new Map();
  const queue = [...entries];
  while (queue.length > 0) {
    const rel = queue.shift();
    if (files.has(rel)) continue;
    files.add(rel);
    const abs = resolve(repoRoot, rel);
    assert.ok(existsSync(abs) && statSync(abs).isFile(), `${rel} is imported but does not exist`);
    const text = code(readFileSync(abs, "utf8"));
    assert.doesNotMatch(text, /\brequire\s*\(|\bcreateRequire\b/, `${rel}: CommonJS loading cannot be followed`);
    assert.doesNotMatch(text, /\bimport\s*\(\s*[^"'\s]/, `${rel}: a computed import() cannot be followed`);
    const specifiers = [
      ...text.matchAll(/\bfrom\s*["']([^"']+)["']/g),
      ...text.matchAll(/\bimport\s*\(\s*["']([^"']+)["']\s*\)/g),
      ...text.matchAll(/^\s*import\s+["']([^"']+)["']/gm),
    ].map((match) => match[1]);
    for (const specifier of specifiers) {
      if (specifier.startsWith(".")) {
        queue.push(posix.normalize(posix.join(posix.dirname(rel), specifier)));
      } else if (!specifier.startsWith("node:")) {
        const name = specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0];
        const importers = bare.get(name) ?? [];
        // One file can import a package twice (the package and a subpath).
        if (!importers.includes(rel)) bare.set(name, [...importers, rel]);
      }
    }
  }
  return { files, bare };
}

test("every module the loader entry imports sits under a runtime COPY, and every package is in the installed closure", () => {
  // The runtime copies named paths, not the workspace, so a new import of a
  // file outside them would fail only in the built image. Commands are
  // imported when chosen (src/cli.ts), and import() with a literal is
  // followed, so every command's modules are reached.
  const { files, bare } = reach(["apps/migration-loader/bin/migration-loader.ts"]);
  const copies = runtimeCopies();
  const missing = [...files].filter((path) => !copies.some((copy) => path === copy || path.startsWith(`${copy}/`)));
  assert.deepEqual(missing, [], "a module the loader imports is not copied into the runtime");
  for (const path of [
    "load-command.ts",
    "verify-command.ts",
    "runbook-command.ts",
    "archive-meta-command.ts",
    "apply-uniques-command.ts",
    "ports/psql.ts",
  ]) {
    assert.ok(files.has(`apps/migration-loader/src/${path}`), `src/${path} must be reached from the entry`);
  }
  for (const path of files) assert.doesNotMatch(path, /(?:^|\/)(?:test|bench)\//, `${path} must not be needed at runtime`);

  // The build stage installs the three workspaces' dependencies with
  // --omit=dev. PGlite is a devDependency, imported only by the pglite
  // adapter, which loads only for --target pglite
  // (apps/migration-loader/test/cli-production-closure.test.ts).
  assert.deepEqual(bare.get("@electric-sql/pglite"), ["apps/migration-loader/src/ports/pglite.ts"]);
  const installed = new Set(
    ["apps/migration-loader", "packages/data-model", "packages/db"].flatMap((dir) =>
      Object.keys(JSON.parse(read(`${dir}/package.json`)).dependencies ?? {}),
    ),
  );
  for (const name of [...bare.keys()].filter((name) => name !== "@electric-sql/pglite")) {
    assert.ok(installed.has(name), `${name} is imported but is not a dependency the build stage installs`);
  }
});

test("every download is checksum-verified and nothing is piped to a shell", () => {
  for (const { args } of ofOp(dockerfile(), "RUN")) {
    if (/\b(?:curl|wget)\b/.test(args)) {
      assert.match(args, /sha256sum -c/, `a RUN that downloads must verify with sha256sum -c: ${args.slice(0, 80)}`);
    }
    assert.doesNotMatch(args, /\|\s*(?:sudo\s+)?(?:ba|da|z)?sh\b/, "no download piped to a shell");
    assert.doesNotMatch(args, /--allow-unauthenticated|--force-yes|trusted=yes|AllowInsecureRepositories/i);
  }
  assert.doesNotMatch(read(ENTRYPOINT), /\b(?:curl|wget)\b/, "the entrypoint downloads nothing");
});

test("psql 18 is the PGDG client at an exact version, behind a fingerprint-checked key", () => {
  const list = dockerfile();
  const runs = ofOp(list, "RUN").map((item) => item.args);
  const args = Object.fromEntries(
    ofOp(list, "ARG")
      .map((item) => /^([A-Z0-9_]+)=(\S+)$/.exec(item.args))
      .filter(Boolean)
      .map((match) => [match[1], match[2]]),
  );
  const install = runs.find((run) => /\bpostgresql-client-18=/.test(run));
  assert.ok(install, "postgresql-client-18 is installed with an exact version");
  const pin = /postgresql-client-18=("?)(\$\{?([A-Z0-9_]+)\}?|[^\s"]+)\1/.exec(install);
  const version = pin[3] ? args[pin[3]] : pin[2];
  assert.match(version ?? "", /^18\.\d+-\d+\.pgdg\d+\.\d+\+\d+$/, "an exact 18.x PGDG package version");
  assert.match(install, /\/etc\/os-release/, "the codename comes from /etc/os-release");
  assert.match(install, /VERSION_CODENAME/);
  assert.match(install, /signed-by=\/usr\/share\/postgresql-common\/pgdg\/apt\.postgresql\.org\.asc/);
  assert.match(install, /https:\/\/apt\.postgresql\.org\/pub\/repos\/apt\b/);
  // The key is not fetched from the web: it comes from Ubuntu's signed
  // postgresql-common package, and its fingerprint must be PGDG's.
  const fingerprint = /\$\{?([A-Z0-9_]+)\}?/.exec(/\[ "\$fpr" = "([^"]+)" \]/.exec(install)?.[1] ?? "");
  assert.ok(fingerprint, "the key fingerprint is compared");
  assert.equal(args[fingerprint[1]], PGDG_FINGERPRINT);
  assert.match(install, /apt-get download postgresql-common/);
  assert.match(install, /rm -rf [^;]*\/var\/lib\/apt\/lists/);
});

test("the entrypoint starts mongod on loopback with the TTL monitor off, then the loader", () => {
  const script = read(ENTRYPOINT);
  assert.match(script, /^#!\/bin\/sh\n/);
  assert.match(script, /^set -eu$/m);
  const mongod = script.split("\n").filter((line) => /^\s*mongod --bind_ip/.test(line));
  assert.equal(mongod.length, 1, "one mongod start");
  assert.match(
    script,
    /mongod --bind_ip 127\.0\.0\.1 --port 27017 --dbpath \/data\/db --setParameter ttlMonitorEnabled=false --fork\b/,
  );
  assert.doesNotMatch(script, /bind_ip_all|0\.0\.0\.0|::\/0|--bind_ip\s+(?!127\.0\.0\.1\b)/);
  assert.match(script, /getParameter: 1, ttlMonitorEnabled: 1/, "the TTL monitor state is asserted");
  assert.match(script, /^\s*node \/app\/apps\/migration-loader\/bin\/migration-loader\.ts "\$@"$/m);
  assert.match(script, /\[ "\$\{1-\}" = "archive-meta" \]/, "archive-meta skips mongod");
  assert.match(script, /^trap [^\n]+ EXIT$/m, "mongod is shut down on exit");
  assert.match(script, /mongod --dbpath \/data\/db --shutdown|shutdown: 1/);
  assert.doesNotMatch(script, /\b(?:cat|tail|head)\b[^\n]*mongod\.log/, "the mongod log can quote values");
  assert.ok((statSync(resolve(repoRoot, ENTRYPOINT)).mode & 0o111) !== 0, "the entrypoint is executable");
});

test("the image exposes no port, runs as a non-root user and enters through the entrypoint", () => {
  const list = dockerfile();
  assert.equal(ofOp(list, "EXPOSE").length, 0, "no EXPOSE");
  const runtime = runtimeStage(list);
  const users = ofOp(runtime, "USER");
  assert.ok(users.length > 0, "the runtime sets a USER");
  assert.doesNotMatch(users.at(-1).args, /^(?:root|0)(?::|$)/, "the final USER is not root");
  const entry = ofOp(runtime, "ENTRYPOINT");
  assert.equal(entry.length, 1);
  assert.equal(entry[0].args, '["/app/apps/migration-loader/docker/entrypoint.sh"]');
  assert.ok(
    runtime.indexOf(users.at(-1)) < runtime.indexOf(entry[0]),
    "the USER drop comes before the ENTRYPOINT",
  );
  assert.equal(ofOp(list, "HEALTHCHECK").length, 0);
});

test("the Railway config deploys nothing on its own: no watch, no cron, no domain, never restarts", () => {
  const text = read(RAILWAY);
  // JSON.parse rejects comments, so a parse is the comment-free check.
  const config = JSON.parse(text);
  const keys = [];
  const walk = (value) => {
    if (value === null || typeof value !== "object") return;
    for (const [key, inner] of Object.entries(value)) {
      keys.push(key);
      walk(inner);
    }
  };
  walk(config);
  for (const banned of [/^watchPatterns$/i, /^cronSchedule$/i, /domain/i, /proxy/i, /^tcp/i, /^port$/i, /healthcheck/i]) {
    assert.ok(!keys.some((key) => banned.test(key)), `railway.json must not set ${banned}`);
  }
  assert.equal(config.deploy?.restartPolicyType, "NEVER");
  assert.equal(config.deploy?.numReplicas, 1);
  assert.equal(config.build, undefined, "the service source is a digest-pinned image, not a repo build");
});

test("the bake target builds the loader in no group and pushes nowhere", () => {
  const bake = read(BAKE);
  const block = /^target "migration-loader" \{\n([\s\S]*?)^\}/m.exec(bake);
  assert.ok(block, 'docker-bake.hcl declares target "migration-loader"');
  const body = block[1];
  assert.match(body, /^\s+context\s+= "\."$/m);
  assert.match(body, /^\s+dockerfile\s+= "apps\/migration-loader\/Dockerfile"$/m);
  assert.match(body, /^\s+platforms\s+= \["linux\/amd64"\]$/m);
  assert.match(body, /^\s+tags\s+= \["gogocash-migration-loader-depot"\]$/m);
  assert.doesNotMatch(body, /ghcr|GHCR_PREFIX|inherits|secret|args/);
  for (const group of bake.matchAll(/^group "([^"]+)" \{\n([\s\S]*?)^\}/gm)) {
    assert.doesNotMatch(group[2], /"migration-loader"/, `the loader must not be in group ${group[1]}`);
  }
  // The raw-zone spike's own target (#3019) carries the loader's name and
  // path; apps/migration-loader/test/spike-raw-zone.test.ts pins that block.
  const spike = /^target "migration-loader-spike" \{\n[\s\S]*?^\}/m.exec(bake);
  const code = bake
    .replace(block[0], "")
    .replace(spike?.[0] ?? "", "")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("#"))
    .join("\n");
  assert.doesNotMatch(code, /migration-loader/, "nothing else names the loader target");
});

test("images.yml and docker-cache.yml never build the loader", () => {
  for (const file of [".depot/workflows/images.yml", ".depot/workflows/docker-cache.yml"]) {
    assert.doesNotMatch(read(file), /migration-loader/, `${file} must not mention migration-loader`);
  }
});

test("the loader README records that the Railway service source is the image by digest, so no repository auto-deploy applies", () => {
  const readme = read("apps/migration-loader/README.md");
  const at = readme.indexOf("\n## Image and Railway\n");
  assert.notEqual(at, -1, "the README must have an 'Image and Railway' section");
  const section = readme.slice(at + 1, readme.indexOf("\n## ", at + 1) === -1 ? undefined : readme.indexOf("\n## ", at + 1));
  // Prose wraps, so any run of whitespace stands for one space.
  const prose = section.replace(/\s+/g, " ");
  for (const required of [
    "`depot bake migration-loader`",
    "image by digest",
    "no repository auto-deploy",
    "watch path",
    "`restartPolicyType` `NEVER`",
    "`numReplicas` 1",
    "no domain or TCP proxy",
    "UNVERIFIED",
  ]) {
    assert.ok(prose.includes(required), `the README's Railway section must state ${required}`);
  }
});

test("no credential or production name appears in the image files", () => {
  for (const file of [DOCKERFILE, ENTRYPOINT, RAILWAY]) {
    const text = read(file);
    for (const banned of [
      /DATABASE_URL/,
      /PGPASSWORD\s*=/,
      /NEON_/,
      /PLANETSCALE_/,
      /gogocash-prod/,
      /railway\.app/,
      /MONGO_BACKUP_R2_/,
      /postgres(?:ql)?:\/\/[^\s"]*@/,
      /mongodb(?:\+srv)?:\/\/[^\s"]*@/,
    ]) {
      assert.doesNotMatch(text, banned, `${file} must not contain ${banned}`);
    }
  }
});

test("no ARG or ENV name reads as a secret to the DevSecOps Trivy misconfig scan", () => {
  // Trivy's DS-0031 flags an ARG or ENV whose name looks like a credential as
  // CRITICAL, which fails DevSecOps even for a public value such as the PGDG
  // signing-key fingerprint. Names stay clear of the words the rule matches.
  const SECRET_LIKE = /(?:^|_)(?:KEY|TOKEN|TKN|SECRET|PASS|PASSWD|PASSWORD|ACCESS|APIKEY|API_KEY|CREDENTIALS?|AUTH)(?:_|$)/i;
  const names = read(DOCKERFILE)
    .split("\n")
    .map((line) => /^\s*(?:ARG|ENV)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(line)?.[1])
    .filter(Boolean);
  assert.ok(names.length > 0, "the Dockerfile declares ARG or ENV names");
  for (const name of names) assert.doesNotMatch(name, SECRET_LIKE, `${name} would be flagged by DS-0031`);
});
