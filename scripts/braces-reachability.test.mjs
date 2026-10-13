// CVE-2026-93687 — mechanical re-derivation of the braces Trivy waiver.
//
// WHY THIS EXISTS
//
// braces 3.0.3 can be driven into a stack overflow by a deeply nested brace
// pattern, and no fixed release exists: 3.0.3 is the latest, and micromatch,
// fast-glob and globby (all at their latest) still depend on it.
// .trivyignore.yaml accepts the exact 3.0.3 copy because every caller hands
// it a glob pattern from developer configuration, and because no scanned
// service loads it. Trivy sees it in package-lock.json, through the
// filesystem scan, and in the gogocash-api image, which it reaches only
// through the root devDependency repomix (an AI-agent CLI nobody runs in the
// container); no other image that Trivy scans with that file installs it.
// This suite is that derivation (reviewed 2026-10-03, re-derived 2026-10-13
// across every workspace and every scanned image), rerun on every
// security/Trivy job: if a second copy, a new dependent, a new workspace path,
// a server import, a new scanned image or a new path into the API image
// appears, CI fails before the waiver can hide the new exposure.
//
// Zero-dependency `node:test` so Depot can run it before `npm ci`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// braces and every package between it and a consumer in this tree.
const FAMILY = ["braces", "micromatch", "fast-glob", "globby", "chokidar", "repomix"];

// The one workspace whose own tooling (Metro, Expo CLI) may use them.
const CUSTOMER_APP = "apps/app";

// Every image a Trivy step scans with .trivyignore.yaml, by Dockerfile, and
// how it installs packages. The filesystem scan reads package-lock.json.
const SCANNED_IMAGES = {
  "apps/api/Dockerfile": "root install",
  "apps/app/Dockerfile.web.depot": "static export",
  "apps/migration-compare/Dockerfile": "workspace install",
  "apps/migration-loader/Dockerfile": "workspace install",
  "apps/ops-run/Dockerfile": "workspace install",
  "apps/sync-bridge/Dockerfile": "workspace install",
};

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), "utf8");
}

function isFile(rel) {
  try {
    return statSync(resolve(repoRoot, rel)).isFile();
  } catch {
    return false;
  }
}

function lockPackages() {
  return JSON.parse(read("package-lock.json")).packages ?? {};
}

function copiesOf(packages, name) {
  return Object.entries(packages)
    .filter(
      ([path, pkg]) =>
        path === `node_modules/${name}` ||
        path.endsWith(`/node_modules/${name}`) ||
        pkg?.name === name,
    )
    .map(([path, pkg]) => ({ path, version: pkg.version }));
}

function dependentsOf(packages, name) {
  return Object.entries(packages)
    .filter(([, pkg]) =>
      ["dependencies", "optionalDependencies", "peerDependencies"].some(
        (field) => pkg?.[field]?.[name] !== undefined,
      ),
    )
    .map(([path]) => path)
    .sort();
}

// Node module resolution over lockfile paths. A workspace directory such as
// apps/api falls back to the root; link entries resolve to their workspace.
function resolveFrom(packages, from, name) {
  let base = from;
  for (;;) {
    const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
    const entry = packages[candidate];
    if (entry) return entry.link ? entry.resolved : candidate;
    if (!base) return null;
    const parent = base.lastIndexOf("/node_modules/");
    base = parent === -1 ? "" : base.slice(0, parent);
  }
}

// What `npm ci --legacy-peer-deps --include=dev` installs in the API build
// stage, which sees only the root, apps/api and packages/* manifests: their
// dependencies and devDependencies, then dependencies and
// optionalDependencies transitively. legacy-peer-deps installs no peers.
function apiImageInstallSet(packages) {
  const seeds = [
    "",
    "apps/api",
    ...Object.keys(packages).filter((path) => /^packages\/[^/]+$/.test(path)),
  ];
  const seedSet = new Set(seeds);
  const edges = new Map();
  const seen = new Set();
  const stack = [...seeds];
  while (stack.length) {
    const node = stack.pop();
    if (seen.has(node)) continue;
    seen.add(node);
    const pkg = packages[node] ?? {};
    const fields = ["dependencies", "optionalDependencies"];
    if (seedSet.has(node)) fields.push("devDependencies");
    const out = [];
    for (const field of fields) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        const to = resolveFrom(packages, node, name);
        if (to) {
          out.push(to);
          stack.push(to);
        }
      }
    }
    edges.set(node, out);
  }
  return { nodes: seen, edges };
}

function nodesReaching({ nodes, edges }, target) {
  const reaching = new Set([target]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of nodes) {
      if (reaching.has(node)) continue;
      if ((edges.get(node) ?? []).some((to) => reaching.has(to))) {
        reaching.add(node);
        grew = true;
      }
    }
  }
  return [...reaching].filter((node) => nodes.has(node)).sort();
}

// Every lockfile top (the root "" or a workspace folder) from which `target`
// is reachable over dependencies and optionalDependencies, plus the
// devDependencies of every top on the way. That bounds what any npm ci here
// can install from a top: `npm ci --include=dev` installs devDependencies,
// and `npm ci --omit=dev --workspace` still keeps a package reached only
// through a devDependency when another workspace needs it at runtime, as
// braces is (apps/app reaches it through expo). legacy-peer-deps=true, so
// peers are never installed and are not edges.
function topsReaching(packages, target) {
  const isTop = (path) => !path.includes("node_modules/");
  const dependents = new Map();
  for (const [path, pkg] of Object.entries(packages)) {
    if (pkg?.link) continue;
    const fields = ["dependencies", "optionalDependencies"];
    if (isTop(path)) fields.push("devDependencies");
    for (const field of fields) {
      for (const name of Object.keys(pkg?.[field] ?? {})) {
        const to = resolveFrom(packages, path, name);
        if (!to) continue;
        if (!dependents.has(to)) dependents.set(to, []);
        dependents.get(to).push(path);
      }
    }
  }
  const reaching = new Set([target]);
  const stack = [target];
  while (stack.length) {
    for (const from of dependents.get(stack.pop()) ?? []) {
      if (reaching.has(from)) continue;
      reaching.add(from);
      stack.push(from);
    }
  }
  return [...reaching].filter(isTop).sort();
}

// The workspace folders the root package.json declares, resolved on disk.
function workspaceDirs() {
  const globs = JSON.parse(read("package.json")).workspaces;
  assert.ok(Array.isArray(globs) && globs.length > 0, "the root package.json must list its workspace globs");
  const dirs = [];
  for (const glob of globs) {
    const star = /^([^*?{}[\]!]+)\/\*$/.exec(glob);
    assert.ok(star || !/[*?{}[\]!]/.test(glob), `resolve the workspace glob ${glob} here before trusting this list`);
    const candidates = star
      ? readdirSync(resolve(repoRoot, star[1])).map((entry) => `${star[1]}/${entry}`)
      : [glob];
    dirs.push(...candidates.filter((dir) => isFile(`${dir}/package.json`)));
  }
  return dirs.sort();
}

// Source files under a workspace, without dependencies, build output or
// dot-directories (.next, .open-next, .wrangler, .turbo).
function sourceFiles(rel) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".")) continue;
      if (["node_modules", "dist", "build", "coverage"].includes(entry.name)) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name)) files.push(path);
    }
  };
  walk(resolve(repoRoot, rel));
  return files;
}

// An import, re-export, require or dynamic import of any of `names`.
function importOf(names) {
  const alternatives = names.map((name) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).join("|");
  return new RegExp(
    String.raw`(?:\bfrom\s+|\bimport\s*\(?\s*|\brequire\(\s*)['"](?:${alternatives})(?:\/[^'"]*)?['"]`,
  );
}

// The Dockerfiles of every image a Trivy step scans with .trivyignore.yaml,
// derived from the workflows and docker-bake.hcl.
function scannedDockerfiles() {
  const dir = ".depot/workflows";
  // The Trivy subcommand each --ignorefile belongs to, per workflow.
  const scans = {};
  for (const file of readdirSync(resolve(repoRoot, dir)).filter((name) => /\.ya?ml$/.test(name)).sort()) {
    const text = read(`${dir}/${file}`);
    assert.doesNotMatch(text, /TRIVY_IGNOREFILE/, `${dir}/${file} must pass the ignore file as --ignorefile`);
    const subcommands = [...text.matchAll(/--ignorefile\b/g)].map(
      (match) => /^trivy (\w+)/.exec(text.slice(text.lastIndexOf("trivy ", match.index)))?.[1],
    );
    if (subcommands.length) scans[file] = subcommands;
  }
  assert.deepEqual(
    scans,
    {
      "devsecops.yml": ["fs"],
      "images.yml": ["image"],
      "migration-compare-image.yml": ["image"],
      "migration-image-publish.yml": ["image"],
      "migration-loader-image.yml": ["image"],
      "sync-bridge-image.yml": ["image"],
    },
    "a new Trivy scan reads .trivyignore.yaml; derive what its target installs before the waiver covers it",
  );

  const bake = read("docker-bake.hcl");
  const dockerfileOf = (target) => {
    const block = new RegExp(String.raw`^target "${target}" \{\n([\s\S]*?)^\}`, "m").exec(bake);
    const file = block && /^\s*dockerfile\s*=\s*"([^"]+)"$/m.exec(block[1]);
    assert.ok(file, `docker-bake.hcl target ${target} must name its Dockerfile`);
    return file[1];
  };
  // images.yml scans the app-web and api candidates.
  assert.match(
    read(`${dir}/images.yml`),
    /^ +images=\(gogocash-app-web gogocash-api\)$/m,
    "images.yml must scan exactly the app-web and api candidates this suite derives",
  );
  const found = new Set([dockerfileOf("app-web"), dockerfileOf("api")]);
  // The per-image proofs build their image on the runner.
  for (const file of ["migration-compare-image.yml", "migration-loader-image.yml", "sync-bridge-image.yml"]) {
    for (const build of read(`${dir}/${file}`).matchAll(/\bdocker build --file (\S+)/g)) found.add(build[1]);
  }
  // migration-image-publish.yml bakes the dispatched target.
  const options = /^ {6}target:\n(?: {8}.*\n)*? {8}options:\n((?: {10}- \S+\n)+)/m.exec(
    read(`${dir}/migration-image-publish.yml`),
  );
  assert.ok(options, "migration-image-publish.yml must list its dispatch targets");
  for (const target of options[1].matchAll(/- (\S+)/g)) found.add(dockerfileOf(target[1]));
  return [...found].sort();
}

// The lockfile tops whose packages a scanned image can hold.
function installTops(packages, dockerfile, kind) {
  const docker = read(dockerfile);
  if (kind === "static export") {
    // Only the last stage is the image: nginx and the exported bundle.
    const stage = docker.slice(docker.lastIndexOf("\nFROM ") + 1);
    assert.match(stage, /^FROM nginx:/, `${dockerfile} must serve the export from nginx`);
    assert.deepEqual(
      [...stage.matchAll(/^COPY (.+)$/gm)].map((match) => match[1]),
      [
        "--from=build /tmp/nginx.conf.template /etc/nginx/templates/default.conf.template",
        "--from=build /app/apps/app/dist /usr/share/nginx/html",
      ],
      `${dockerfile}'s runtime stage must copy only the static export, never node_modules`,
    );
    return [];
  }
  const installs = (
    docker
      .replace(/^\s*#.*$/gm, "")
      .replace(/\\\n/g, " ")
      .match(/\bnpm (?:ci|install|i|add|update)\b[^&;\n]*/g) ?? []
  )
    .map((command) => command.trim().replace(/\s+/g, " "))
    .filter((command) => !/^npm install --global npm@\d+\.\d+\.\d+$/.test(command));
  assert.equal(installs.length, 1, `${dockerfile} must install packages exactly once`);
  const [install] = installs;
  if (kind === "root install") {
    assert.equal(install, "npm ci --legacy-peer-deps --ignore-scripts --include=dev");
    const before = docker.slice(0, docker.indexOf(`\nRUN ${install}\n`));
    assert.deepEqual(
      [...before.matchAll(/^COPY (.+)$/gm)].map((match) => match[1]),
      [
        "package.json package-lock.json .npmrc ./",
        "apps/api/package.json ./apps/api/package.json",
        "packages ./packages",
      ],
      `${dockerfile} installs from the root, apps/api and packages/* manifests; a new manifest changes the install set`,
    );
    return ["", "apps/api", ...Object.keys(packages).filter((path) => /^packages\/[^/]+$/.test(path))];
  }
  assert.equal(kind, "workspace install");
  assert.match(install, /^npm ci .*--omit=dev\b/, `${dockerfile} must install with npm ci --omit=dev`);
  assert.doesNotMatch(
    install,
    /\s(?:--include[= ]dev|--include-workspace-root|--workspaces|-ws|-iwr)\b/,
    `${dockerfile} must install named workspaces only, never the root or every workspace`,
  );
  const names = [...install.matchAll(/\s(?:--workspace[= ]|-w )(\S+)/g)].map((match) => match[1]);
  assert.ok(names.length > 0, `${dockerfile} must name the workspaces it installs`);
  return names.map((name) => {
    const link = packages[`node_modules/${name}`];
    assert.ok(
      link?.link && typeof link.resolved === "string" && !link.resolved.includes("node_modules/"),
      `${dockerfile} installs ${name}, which is not a workspace in package-lock.json`,
    );
    return link.resolved;
  });
}

test("the lockfile holds exactly the waived braces 3.0.3 copy", () => {
  assert.deepEqual(
    copiesOf(lockPackages(), "braces"),
    [{ path: "node_modules/braces", version: "3.0.3" }],
    "a different or second braces copy needs its own review; do not widen the CVE-2026-93687 waiver to it",
  );
});

test("only glob tooling depends on braces", () => {
  const packages = lockPackages();
  assert.deepEqual(
    dependentsOf(packages, "braces"),
    ["node_modules/chokidar", "node_modules/micromatch"],
    "a new braces dependent may expand request data; re-derive reachability before keeping the waiver",
  );
  // globby 16.2.4 (repomix 1.18.1 requires ^16.2.4, #3458) also imports
  // micromatch directly: its ignore-file pruning calls micromatch.isMatch on
  // the caller's ignore patterns. globby already reached braces through
  // fast-glob, and its only dependent is still repomix (asserted below), so
  // the set of callers that can hand braces a pattern is unchanged.
  assert.deepEqual(
    dependentsOf(packages, "micromatch"),
    [
      "node_modules/@expo/metro-file-map",
      "node_modules/fast-glob",
      "node_modules/globby",
      "node_modules/metro-file-map",
    ],
    "a new micromatch dependent changes who can hand braces a pattern",
  );
  assert.deepEqual(dependentsOf(packages, "fast-glob"), ["node_modules/globby"]);
  assert.deepEqual(dependentsOf(packages, "globby"), ["node_modules/repomix"]);
  assert.deepEqual(
    dependentsOf(packages, "repomix"),
    [],
    "repomix must stay a leaf developer tool",
  );
  assert.ok(
    JSON.parse(read("package.json")).devDependencies?.repomix,
    "repomix is expected as a root devDependency; if it moved, re-derive the API image path",
  );
});

test("only the 3.6.0 chokidar copy uses braces, and it serves developer tooling", () => {
  const packages = lockPackages();
  assert.deepEqual(copiesOf(packages, "chokidar"), [
    { path: "node_modules/chokidar", version: "3.6.0" },
    { path: "node_modules/repomix/node_modules/chokidar", version: "5.0.0" },
  ]);
  assert.equal(
    packages["node_modules/repomix/node_modules/chokidar"].dependencies?.braces,
    undefined,
    "repomix's nested chokidar 5 must stay braces-free",
  );
  assert.deepEqual(dependentsOf(packages, "chokidar"), [
    "node_modules/@swc/cli",
    "node_modules/firebase-tools",
    "node_modules/repomix",
  ]);
  const swcCli = packages["node_modules/@swc/cli"];
  assert.equal(swcCli.dependencies?.chokidar, undefined);
  assert.equal(swcCli.optionalDependencies?.chokidar, undefined);
  assert.equal(
    swcCli.peerDependenciesMeta?.chokidar?.optional,
    true,
    "@swc/cli must keep chokidar as an optional peer, which legacy-peer-deps does not install",
  );
});

test("only the root, the admin app and the customer app reach braces, even through devDependencies", () => {
  assert.deepEqual(
    topsReaching(lockPackages(), "node_modules/braces"),
    ["", "apps/admin", CUSTOMER_APP],
    "another workspace now reaches braces, which can put it in a scanned image or a server; re-derive reachability before keeping the waiver",
  );
});

test("in the API image, only the root repomix devDependency reaches braces", () => {
  assert.match(read(".npmrc"), /^legacy-peer-deps=true$/m, "the install model below skips peers");
  const docker = read("apps/api/Dockerfile");
  const install = docker.indexOf("\nRUN npm ci --legacy-peer-deps --ignore-scripts --include=dev\n");
  assert.ok(install > 0, "the API build stage install is what this model reproduces");
  const copies = [...docker.slice(0, install).matchAll(/^COPY (.+)$/gm)].map((m) => m[1]);
  assert.deepEqual(
    copies,
    [
      "package.json package-lock.json .npmrc ./",
      "apps/api/package.json ./apps/api/package.json",
      "packages ./packages",
    ],
    "the API install sees only the root, apps/api and packages/* manifests; a new manifest changes the install set",
  );

  const packages = lockPackages();
  const installSet = apiImageInstallSet(packages);
  assert.deepEqual(
    nodesReaching(installSet, "node_modules/braces"),
    [
      "",
      "node_modules/braces",
      "node_modules/fast-glob",
      "node_modules/globby",
      "node_modules/micromatch",
      "node_modules/repomix",
    ],
    "a new path to braces inside the API image; apps/api or a workspace may now load it",
  );
  for (const absent of [
    "node_modules/chokidar",
    "node_modules/metro-file-map",
    "node_modules/@expo/metro-file-map",
    "node_modules/firebase-tools",
  ]) {
    assert.equal(installSet.nodes.has(absent), false, `${absent} must not be installed in the API image`);
  }
});

test("no image Trivy scans with the ignore file installs braces, except the API through the root", () => {
  assert.match(read(".npmrc"), /^legacy-peer-deps=true$/m, "the reachability model skips peers");
  assert.deepEqual(
    scannedDockerfiles(),
    Object.keys(SCANNED_IMAGES).sort(),
    "a scanned image without a derivation here would hide braces under the waiver",
  );
  const packages = lockPackages();
  const reaching = new Set(topsReaching(packages, "node_modules/braces"));
  for (const [dockerfile, kind] of Object.entries(SCANNED_IMAGES)) {
    assert.deepEqual(
      installTops(packages, dockerfile, kind).filter((top) => reaching.has(top)),
      // The API image's root path is the repomix chain pinned above.
      dockerfile === "apps/api/Dockerfile" ? [""] : [],
      `${dockerfile} installs from a workspace that reaches braces, so the waiver would hide it in that image`,
    );
  }
});

test("no workspace manifest outside the customer app declares braces or its consumers", () => {
  const workspaces = workspaceDirs();
  assert.deepEqual(
    workspaces,
    Object.keys(lockPackages())
      .filter((path) => path !== "" && !path.includes("node_modules/"))
      .sort(),
    "the workspace globs must resolve to exactly the lockfile's workspaces, or this check would skip one",
  );
  const fields = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"];
  const root = JSON.parse(read("package.json"));
  assert.deepEqual(
    fields.flatMap((field) => FAMILY.filter((name) => root[field]?.[name] !== undefined).map((name) => `${field}:${name}`)),
    ["devDependencies:repomix"],
    "the root may reach braces only through the repomix devDependency the API image derivation pins",
  );
  for (const dir of workspaces.filter((workspace) => workspace !== CUSTOMER_APP)) {
    const pkg = JSON.parse(read(`${dir}/package.json`));
    for (const field of fields) {
      for (const name of FAMILY) {
        assert.equal(pkg[field]?.[name], undefined, `${dir}/package.json ${field} must not depend on ${name}`);
      }
    }
  }
});

test("no workspace source outside the customer app imports braces or its consumers", () => {
  const specifier = importOf(FAMILY);
  const offenders = workspaceDirs()
    .filter((workspace) => workspace !== CUSTOMER_APP)
    .flatMap(sourceFiles)
    .filter((file) => specifier.test(readFileSync(file, "utf8")))
    .map((file) => file.slice(repoRoot.length + 1));
  assert.deepEqual(offenders, [], "server code that matches globs must not reach braces under the waiver");
});

test("the API runtime starts node directly and ships no npm to run repomix", () => {
  const docker = read("apps/api/Dockerfile");
  assert.match(
    docker,
    /^CMD \["node", "-r", "\.\/dist\/analytics\/tracing\.bootstrap\.js", "dist\/main"\]$/m,
  );
  assert.match(docker, /^RUN rm -rf \/usr\/local\/lib\/node_modules\/npm \/usr\/local\/bin\/npm \/usr\/local\/bin\/npx$/m);
});

test("the waiver is exact and expires no later than its reviewed date", () => {
  const policy = read(".trivyignore.yaml");
  const entry =
    /^ {2}- id: CVE-2026-93687\n {4}purls:\n((?: {6}- "[^"]+"\n)+) {4}expired_at: (\S+)$/m.exec(
      policy,
    );
  assert.ok(entry, "the CVE-2026-93687 entry must stay in canonical form");
  assert.deepEqual(
    [...entry[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    ["pkg:npm/braces@3.0.3"],
    "the waiver must stay scoped to the exact reviewed version",
  );
  assert.ok(
    Date.parse(entry[2]) <= Date.parse("2026-10-27"),
    "extending the waiver past 2026-10-27 needs a fresh reachability review in the statement and here",
  );
});
