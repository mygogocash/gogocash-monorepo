// CVE-2026-93687 — mechanical re-derivation of the braces Trivy waiver.
//
// WHY THIS EXISTS
//
// braces 3.0.3 can be driven into a stack overflow by a deeply nested brace
// pattern, and no fixed release exists: 3.0.3 is the latest, and micromatch,
// fast-glob and globby (all at their latest) still depend on it.
// .trivyignore.yaml accepts the exact 3.0.3 copy because every caller hands
// it a glob pattern from developer configuration, and because the API never
// loads it: the copy reaches the gogocash-api image only through the root
// devDependency repomix (an AI-agent CLI nobody runs in the container). This
// suite is that derivation, rerun on every security/Trivy job: if a second
// copy, a new dependent, an API import or a new path into the API image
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

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), "utf8");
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

function sourceFiles(rel) {
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      if (entry === "node_modules" || entry === "dist") continue;
      const path = join(dir, entry);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(?:[cm]?js|tsx?)$/.test(entry)) files.push(path);
    }
  };
  walk(resolve(repoRoot, rel));
  return files;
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
  assert.deepEqual(
    dependentsOf(packages, "micromatch"),
    [
      "node_modules/@expo/metro-file-map",
      "node_modules/fast-glob",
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

test("API and workspace manifests do not declare braces or its consumers", () => {
  const manifests = [
    "apps/api/package.json",
    ...readdirSync(resolve(repoRoot, "packages")).map((dir) => `packages/${dir}/package.json`),
  ].filter((rel) => {
    try {
      return statSync(resolve(repoRoot, rel)).isFile();
    } catch {
      return false;
    }
  });
  for (const rel of manifests) {
    const pkg = JSON.parse(read(rel));
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
      "peerDependencies",
    ]) {
      for (const name of FAMILY) {
        assert.equal(pkg[field]?.[name], undefined, `${rel} ${field} must not depend on ${name}`);
      }
    }
  }
});

test("no apps/api or workspace package source imports braces or its consumers", () => {
  const specifier = new RegExp(
    String.raw`(?:from\s+|require\(\s*|import\(\s*)['"](?:${FAMILY.join("|")})(?:\/[^'"]*)?['"]`,
  );
  const offenders = ["apps/api/src", "apps/api/scripts", "packages"]
    .flatMap(sourceFiles)
    .filter((file) => specifier.test(readFileSync(file, "utf8")))
    .map((file) => file.slice(repoRoot.length + 1));
  assert.deepEqual(offenders, [], "API code that matches globs must not reach braces under the waiver");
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
    Date.parse(entry[2]) <= Date.parse("2026-10-17"),
    "extending the waiver past 2026-10-17 needs a fresh reachability review in the statement and here",
  );
});
