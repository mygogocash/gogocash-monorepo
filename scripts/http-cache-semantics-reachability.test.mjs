// CVE-2026-93748 — http-cache-semantics is removed from the gogocash-api
// image, not waived.
//
// WHY THIS EXISTS
//
// http-cache-semantics 4.2.0 is the latest release and has no fix for
// CVE-2026-93748 (information disclosure through max-stale cache-policy
// evaluation). Trivy found it in the gogocash-api image only because the build
// stage installs every devDependency and the runtime stage copies node_modules
// wholesale. Its single path there is the apps/api devDependency @swc/cli,
// whose `swcx` binary downloader (@xhmikosr/bin-wrapper -> @xhmikosr/downloader
// -> got -> cacheable-request) is the only consumer. The `swc` bin that
// `npm run build` uses never loads that chain, and nothing in the runtime image
// runs it.
//
// apps/api/Dockerfile therefore deletes the chain in the BUILD stage, after
// the build has used `swc`. The runtime stage keeps its wholesale copy, so
// @swc/core (scripts/register-swc-runtime.cjs) and the dev-flagged runtime
// imports such as @nestjs/config are untouched. This suite re-derives, from
// package-lock.json and the Dockerfile, that the deletion removes every copy of
// the vulnerable package and cannot break a surviving package: if a new
// consumer of any deleted directory appears, CI fails before the image is
// baked.
//
// Zero-dependency `node:test` so Depot can run it before `npm ci`.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// The review record. Every directory here is deleted from /app/node_modules
// in the build stage of apps/api/Dockerfile.
const REMOVED = [
  "node_modules/@swc/cli",
  "node_modules/@xhmikosr",
  "node_modules/got",
  "node_modules/cacheable-request",
  "node_modules/http-cache-semantics",
  "node_modules/@types/http-cache-semantics",
];

const REMOVED_NAMES = [
  "@swc/cli",
  "@xhmikosr",
  "got",
  "cacheable-request",
  "http-cache-semantics",
];

function escapeRegExp(raw) {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function read(rel) {
  return readFileSync(resolve(repoRoot, rel), "utf8");
}

function lockPackages() {
  return JSON.parse(read("package-lock.json")).packages ?? {};
}

function isRemoved(path) {
  return REMOVED.some((dir) => path === dir || path.startsWith(`${dir}/`));
}

function copiesOf(packages, name) {
  return Object.entries(packages)
    .filter(
      ([path, pkg]) =>
        path === `node_modules/${name}` ||
        path.endsWith(`/node_modules/${name}`) ||
        pkg?.name === name,
    )
    .map(([path, pkg]) => ({ path, version: pkg.version, dev: pkg.dev === true }));
}

// Node module resolution over lockfile paths: the requester's own
// node_modules, then each ancestor's, then the root. A workspace directory
// such as apps/api falls back to the root. Link entries resolve to their
// workspace directory.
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

function isWorkspaceOrRoot(path) {
  return path === "" || !path.includes("node_modules/");
}

// Every edge from a package that survives the deletion into a deleted
// directory. devDependencies only install for the root and workspaces.
function edgesIntoRemoved(packages) {
  const edges = [];
  for (const [from, pkg] of Object.entries(packages)) {
    if (isRemoved(from) || pkg?.link) continue;
    const fields = ["dependencies", "optionalDependencies", "peerDependencies"];
    if (isWorkspaceOrRoot(from)) fields.push("devDependencies");
    for (const field of fields) {
      for (const name of Object.keys(pkg?.[field] ?? {})) {
        const to = resolveFrom(packages, from, name);
        if (to && isRemoved(to)) edges.push({ from, field, name, to });
      }
    }
  }
  return edges.sort((a, b) =>
    `${a.from} ${a.name}`.localeCompare(`${b.from} ${b.name}`),
  );
}

// Dockerfile instructions with comments dropped and continuation lines joined.
function instructions(source) {
  const out = [];
  let current = "";
  for (const line of source.split("\n")) {
    if (/^\s*#/.test(line)) continue;
    if (line.trimEnd().endsWith("\\")) {
      current += `${line.trimEnd().slice(0, -1)} `;
      continue;
    }
    current += line;
    if (current.trim()) out.push(current.trim());
    current = "";
  }
  return out;
}

function dockerStages() {
  const source = read("apps/api/Dockerfile");
  const runtimeStart = source.lastIndexOf("\nFROM node:26.5.1-alpine");
  assert.ok(runtimeStart > 0, "apps/api/Dockerfile must keep a separate runtime stage");
  return {
    build: instructions(source.slice(0, runtimeStart)),
    runtime: instructions(source.slice(runtimeStart)),
  };
}

function words(instruction) {
  return instruction.split(/\s+/).filter(Boolean);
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

test("every http-cache-semantics copy sits inside the deleted dev-only chain", () => {
  const copies = copiesOf(lockPackages(), "http-cache-semantics");
  assert.deepEqual(
    copies.map(({ path, dev }) => ({ path, dev })),
    [{ path: "node_modules/http-cache-semantics", dev: true }],
    "a second or non-dev http-cache-semantics copy survives the build-stage deletion; review CVE-2026-93748 for it",
  );
  for (const { path } of copies) {
    assert.ok(isRemoved(path), `${path} must be inside the deleted set`);
  }
});

test("only the swcx downloader chain depends on http-cache-semantics", () => {
  const packages = lockPackages();
  const chain = [
    ["http-cache-semantics", "node_modules/cacheable-request"],
    ["cacheable-request", "node_modules/got"],
    ["got", "node_modules/@xhmikosr/downloader"],
    ["@xhmikosr/downloader", "node_modules/@xhmikosr/bin-wrapper"],
    ["@xhmikosr/bin-wrapper", "node_modules/@swc/cli"],
  ];
  for (const [name, parent] of chain) {
    const dependents = Object.entries(packages)
      .filter(([, pkg]) =>
        ["dependencies", "optionalDependencies", "peerDependencies"].some(
          (field) => pkg?.[field]?.[name] !== undefined,
        ),
      )
      .map(([path]) => path);
    assert.deepEqual(
      dependents,
      [parent],
      `${name} has a dependent outside the swcx downloader chain; re-derive the build-stage deletion before keeping it`,
    );
  }
});

test("no surviving package resolves into a deleted directory, except the build tool edge", () => {
  assert.deepEqual(
    edgesIntoRemoved(lockPackages()),
    [
      {
        from: "apps/api",
        field: "devDependencies",
        name: "@swc/cli",
        to: "node_modules/@swc/cli",
      },
    ],
    "a package left in the image would require a directory the build stage deletes; widen the review or stop deleting it",
  );
});

test("@swc/core stays, and the in-container require hook needs only @swc/core", () => {
  const packages = lockPackages();
  assert.ok(packages["node_modules/@swc/core"], "@swc/core must stay installed");
  assert.equal(isRemoved("node_modules/@swc/core"), false);
  const hook = read("apps/api/scripts/register-swc-runtime.cjs");
  assert.match(hook, /require\(['"]@swc\/core['"]\)/);
  assert.doesNotMatch(hook, /@swc\/cli|@xhmikosr|\bgot\b|cacheable-request|http-cache-semantics/);
});

test("no apps/api or workspace package source imports a deleted package", () => {
  const specifier = new RegExp(
    String.raw`(?:from\s+|require\(\s*|import\(\s*)['"](?:${REMOVED_NAMES.map(escapeRegExp).join("|")})(?:\/[^'"]*)?['"]`,
  );
  const offenders = ["apps/api/src", "apps/api/scripts", "packages"]
    .flatMap(sourceFiles)
    .filter((file) => specifier.test(readFileSync(file, "utf8")))
    .map((file) => file.slice(repoRoot.length + 1));
  assert.deepEqual(offenders, [], "runtime code must not load the deleted swcx downloader chain");
});

test("the build stage deletes the chain after the swc build, and the runtime stage does not", () => {
  const { build, runtime } = dockerStages();
  const buildIndex = build.findIndex((line) => /\bnpm run build -w gogocash-api\b/.test(line));
  assert.ok(buildIndex >= 0, "the build stage must still compile the API with `npm run build -w gogocash-api`");

  const bins = Object.keys(lockPackages()["node_modules/@swc/cli"]?.bin ?? {});
  assert.ok(bins.includes("swc"), "@swc/cli must still provide the swc bin the build uses");
  const targets = [
    ...REMOVED.map((dir) => `/app/${dir}`),
    ...bins.map((bin) => `/app/node_modules/.bin/${bin}`),
  ];

  for (const target of targets) {
    const at = build.findIndex(
      (line, index) =>
        index >= buildIndex && /\brm -rf\b/.test(line) && words(line).includes(target),
    );
    assert.ok(at >= 0, `the build stage must delete ${target} after the API build`);
    if (at === buildIndex) {
      const line = build[at];
      assert.ok(
        line.indexOf(target) > line.indexOf("npm run build -w gogocash-api"),
        `${target} must be deleted after swc has built dist, not before`,
      );
    }
  }

  // Railway drops overlay whiteouts, so a runtime-stage deletion would ship
  // the files anyway (see the note above COPY --from=build /app/apps/api/src).
  for (const line of runtime) {
    for (const dir of REMOVED) {
      assert.equal(
        words(line).some((word) => word.endsWith(dir)),
        false,
        `the runtime stage must not delete ${dir}; delete it in the build stage so COPY --from=build stays additive`,
      );
    }
  }

  for (const line of [...build, ...runtime]) {
    if (/\brm -rf\b/.test(line)) {
      assert.doesNotMatch(line, /@swc\/core/, "@swc/core runs the in-container .ts scripts and must survive");
    }
  }
});

test("Trivy does not waive http-cache-semantics", () => {
  assert.doesNotMatch(
    read(".trivyignore.yaml"),
    /pkg:npm\/http-cache-semantics@/,
    "the image no longer contains http-cache-semantics; a waiver would silently widen the gate if a new consumer reintroduced it",
  );
});
