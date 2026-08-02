// Dependency hygiene contract (issue #61).
//
// Compatible, version-family-scoped root overrides plus the generated lockfile
// enforce the floors below. Never force one package major across incompatible
// consumers, and never hand-edit package-lock.json: regenerate it with npm and
// let this contract catch resolution drift.
//
// Floors map to the repo's Dependabot alerts:
//   #24 postcss  < 8.5.10            (GHSA-qx2v-qp2m-jg93)
//   #25 ws       >= 8.0.0, < 8.20.1  (GHSA-58qx-3vcg-4xpx)
//   #39 js-yaml  >= 4.0.0, < 4.3.0   (merge-key quadratic CPU, dev scope)
//   #68 js-yaml  >= 5.0.0, <= 5.2.1  (flow-collection exponential parse)
//   #73/#74 brace-expansion < 1.1.17 / 2.1.3 (GHSA-mh99-v99m-4gvg)
//   npm audit uuid < 11.1.1 (GHSA-w5hq-g745-h8pq)
//   #43 sharp    < 0.35.0             (libvips CVE-2026-33327/33328/35590/35591)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const lockPath =
  process.env.DEPENDENCY_HYGIENE_LOCKFILE ??
  resolve(repoRoot, "package-lock.json");
const lock = JSON.parse(readFileSync(lockPath, "utf8"));
const manifest = JSON.parse(
  readFileSync(resolve(repoRoot, "package.json"), "utf8"),
);

function escapeRegExp(raw) {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("npm policy > every project config enforces a seven-day release-age window", () => {
  const npmrcPaths = [
    resolve(repoRoot, ".npmrc"),
    resolve(repoRoot, "apps/admin/.npmrc"),
    resolve(repoRoot, "apps/api/.npmrc"),
  ];
  const missingPolicy = npmrcPaths
    .filter(
      (path) =>
        !/^min-release-age\s*=\s*7\s*$/m.test(readFileSync(path, "utf8")),
    )
    .map((path) => path.slice(repoRoot.length + 1));

  assert.deepEqual(
    missingPolicy,
    [],
    "every npm entry point must delay newly published dependencies for seven days",
  );
  assert.equal(
    manifest.devEngines?.packageManager?.name,
    "npm",
    "devEngines must reject non-npm package managers",
  );
  assert.equal(
    manifest.devEngines?.packageManager?.version,
    ">=11.17.0 <13",
    "devEngines must admit npm 11 and npm 12 while rejecting npm 10 and npm 13",
  );
  assert.equal(
    manifest.devEngines?.packageManager?.onFail,
    "error",
    "the npm version policy must fail closed",
  );
});

test("npm policy > every retained install surface follows the root packageManager", () => {
  assert.match(
    manifest.packageManager,
    /^npm@\d+\.\d+\.\d+$/,
    "root packageManager must pin an exact npm version",
  );
  const npmVersion = manifest.packageManager.slice("npm@".length);
  const npmAtVersion = new RegExp(escapeRegExp(manifest.packageManager));
  const plainVersion = new RegExp(escapeRegExp(npmVersion));
  const npmInstallSurfaces = [
    ".depot/actions/setup-node-monorepo/action.yml",
    ".github/actions/setup-node-monorepo/action.yml",
    "apps/admin/Dockerfile",
    "apps/api/Dockerfile",
    "apps/app/Dockerfile.web.railway",
    "apps/app/Dockerfile.web.depot",
  ];

  for (const path of npmInstallSurfaces) {
    const source = readFileSync(resolve(repoRoot, path), "utf8");
    assert.match(
      source,
      npmAtVersion,
      `${path} must install ${manifest.packageManager}`,
    );
    if (
      path.endsWith("Dockerfile") ||
      path.endsWith("Dockerfile.web.railway") ||
      path.endsWith("Dockerfile.web.depot")
    ) {
      assert.ok(
        source.indexOf(manifest.packageManager) <
          source.indexOf("COPY package.json"),
        `${path} must bootstrap npm before package.json activates devEngines`,
      );
    }
  }
  for (const path of [
    ".depot/actions/setup-node-monorepo/action.yml",
    ".github/actions/setup-node-monorepo/action.yml",
  ]) {
    const source = readFileSync(resolve(repoRoot, path), "utf8");
    const verifyStart = source.indexOf("name: Verify repository npm version");
    const installStart = source.indexOf("run: npm ci");
    const verifyBlock = source.slice(verifyStart, installStart);
    assert.ok(verifyStart >= 0, `${path} must contain an npm verification step`);
    assert.ok(
      installStart > verifyStart,
      `${path} must verify npm before npm ci`,
    );
    assert.match(
      verifyBlock,
      new RegExp(`expected=["']${escapeRegExp(npmVersion)}["']`),
      `${path} must compare against ${manifest.packageManager}`,
    );
    assert.match(
      verifyBlock,
      /actual="\$\(npm --version\)"/,
      `${path} must read the activated npm version`,
    );
    assert.match(
      verifyBlock,
      /if \[ "\$actual" != "\$expected" \]; then[\s\S]*?exit 1[\s\S]*?fi/,
      `${path} must exit nonzero when the exact npm pin is not active`,
    );
    assert.doesNotMatch(
      verifyBlock,
      /\|\|\s*true/,
      `${path} must not suppress npm verification failures`,
    );
  }
  const cloudBuild = readFileSync(
    resolve(repoRoot, "cloudbuild/build-staging.yaml"),
    "utf8",
  );
  assert.match(
    cloudBuild,
    new RegExp(`_NPM_VERSION:\\s*["']${plainVersion.source}["']`),
    "Cloud Build must use the root npm version",
  );
  assert.match(
    cloudBuild,
    /\(cd \/tmp && npm install -g "npm@\$\{_NPM_VERSION\}"\)/,
    "Cloud Build must bootstrap npm outside the devEngines-gated workspace",
  );
  assert.equal(
    JSON.parse(
      readFileSync(resolve(repoRoot, "apps/admin/package.json"), "utf8"),
    ).packageManager,
    manifest.packageManager,
    "admin packageManager must match the root",
  );
  assert.match(
    readFileSync(
      resolve(repoRoot, "apps/app/scripts/gototrack-artifact.mjs"),
      "utf8",
    ),
    /repositoryPackageManager/,
    "GoGoTrack artifact commands must derive npm from the root manifest",
  );
});

test("npm policy > dependency install scripts are explicitly reviewed", () => {
  assert.deepEqual(manifest.allowScripts, {
    "@firebase/util": false,
    "@scarf/scarf": false,
    "@sentry/cli@2.58.4": true,
    "@swc/core@1.15.46": true,
    "bcrypt@6.0.0": true,
    "core-js": false,
    "fsevents@2.3.2 || 2.3.3": true,
    "protobufjs": false,
    "re2@1.26.0": true,
    "unrs-resolver@1.12.2": true,
  });
});

function parseVersion(raw) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(raw ?? "");
  assert.ok(match, `unparseable version ${JSON.stringify(raw)}`);
  return match.slice(1, 4).map(Number);
}

function compareVersions(a, b) {
  const [aa, bb] = [parseVersion(a), parseVersion(b)];
  for (let i = 0; i < 3; i += 1) {
    if (aa[i] !== bb[i]) return aa[i] - bb[i];
  }
  return 0;
}

function lockEntriesFor(packageName) {
  const suffix = `node_modules/${packageName}`;
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => path === suffix || path.endsWith(`/${suffix}`))
    .map(([path, meta]) => ({ path, version: meta.version }));
}

test("lockfile > postcss > every copy is >= 8.5.10 (Dependabot #24)", () => {
  const stale = lockEntriesFor("postcss").filter(
    ({ version }) => compareVersions(version, "8.5.10") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "postcss below the GHSA-qx2v-qp2m-jg93 floor — restore the compatible override and regenerate package-lock.json (see issue #61)",
  );
});

test("lockfile > ws > no copy in the vulnerable 8.0.0–8.20.0 range (Dependabot #25)", () => {
  const vulnerable = lockEntriesFor("ws").filter(
    ({ version }) =>
      compareVersions(version, "8.0.0") >= 0 &&
      compareVersions(version, "8.20.1") < 0,
  );
  assert.deepEqual(
    vulnerable,
    [],
    "ws inside the GHSA-58qx-3vcg-4xpx range — restore the package-lock.json resolution (see issue #61)",
  );
});

// js-yaml has two independent advisories on two release lines, so the floor is
// per-line: 4.x must reach 4.3.0 and 5.x must reach 5.2.2. A single ">= 4.3.0"
// check would wrongly pass a vulnerable 5.2.1.
test("lockfile > js-yaml > no 4.x copy below 4.3.0 (Dependabot #39)", () => {
  const stale = lockEntriesFor("js-yaml").filter(
    ({ version }) =>
      compareVersions(version, "4.0.0") >= 0 &&
      compareVersions(version, "4.3.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "js-yaml 4.x below the 4.3.0 merge-key floor — restore the compatible override and regenerate package-lock.json (see issue #61)",
  );
});

test("lockfile > js-yaml > no 5.x copy in the vulnerable 5.0.0–5.2.1 range (Dependabot #68)", () => {
  const vulnerable = lockEntriesFor("js-yaml").filter(
    ({ version }) =>
      compareVersions(version, "5.0.0") >= 0 &&
      compareVersions(version, "5.2.2") < 0,
  );
  assert.deepEqual(
    vulnerable,
    [],
    "js-yaml 5.x below 5.2.2 (flow-collection exponential parse) — restore the package-lock.json pin (see issue #61)",
  );
});

// The transitive tree spans three incompatible API generations. Keep each on
// its patched line: forcing 5.x globally makes minimatch 3 call an ESM namespace
// as a function and crashes ESLint before linting begins.
test("lockfile > brace-expansion > every API line is on its patched floor", () => {
  const stale = lockEntriesFor("brace-expansion").filter(({ version }) => {
    const [major] = parseVersion(version);
    if (major === 1) return compareVersions(version, "1.1.17") < 0;
    if (major === 2) return compareVersions(version, "2.1.3") < 0;
    if (major === 5) return compareVersions(version, "5.0.8") < 0;
    return major === 3 || major === 4;
  });
  assert.deepEqual(
    stale,
    [],
    "brace-expansion is below a compatible patched floor — preserve the 1.1.17 / 2.1.3 / 5.0.8 family pins",
  );
});

test("manifest > brace-expansion > never force one incompatible major globally", () => {
  assert.equal(
    Object.hasOwn(manifest.overrides ?? {}, "brace-expansion"),
    false,
    "minimatch 3, 9, and 10 require different brace-expansion APIs; patch compatible lines instead of forcing one global major",
  );
  assert.deepEqual(
    {
      v1: manifest.overrides?.["brace-expansion@<2"],
      v2: manifest.overrides?.["brace-expansion@>=2 <3"],
      v5: manifest.overrides?.["brace-expansion@>=5 <6"],
    },
    {
      v1: "1.1.17",
      v2: "2.1.3",
      v5: "5.0.8",
    },
    "brace-expansion security floors must stay within each minimatch generation's compatible API line",
  );
});

test("lockfile > uuid > every copy is >= 11.1.1", () => {
  const stale = lockEntriesFor("uuid").filter(
    ({ version }) => compareVersions(version, "11.1.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "uuid below 11.1.1 has an unchecked output-buffer write in v3/v5/v6",
  );
});

test("manifest > uuid > vulnerable legacy parents use narrow compatible overrides", () => {
  assert.equal(
    Object.hasOwn(manifest.overrides ?? {}, "uuid"),
    false,
    "scope uuid upgrades to the audited legacy parents instead of forcing every future consumer",
  );
  assert.deepEqual(
    {
      gaxios: manifest.overrides?.["gaxios@6.7.1"]?.uuid,
      teenyRequest: manifest.overrides?.["teeny-request@9.0.0"]?.uuid,
      xcode: manifest.overrides?.["xcode@3.0.1"]?.uuid,
    },
    {
      gaxios: "11.1.1",
      teenyRequest: "11.1.1",
      xcode: "11.1.1",
    },
  );
});

test("lockfile > @hono/node-server > MCP HTTP transport is on all published security fixes", () => {
  const stale = lockEntriesFor("@hono/node-server").filter(
    ({ version }) => compareVersions(version, "2.0.11") < 0,
  );
  assert.deepEqual(stale, []);
  assert.equal(manifest.overrides?.["@hono/node-server"], "2.0.11");
});

// sharp reaches libvips, so the floor covers BOTH the wrapper and its @img/*
// platform binaries — bumping sharp alone would leave the vulnerable libvips
// binaries installed. next pins sharp as an optionalDependency at ^0.34.5, so the
// root copy is held here by a lockfile pin until next widens the range (its
// canary already requires ^0.35.3).
test("lockfile > sharp > every copy is >= 0.35.0 (Dependabot #43)", () => {
  const stale = lockEntriesFor("sharp").filter(
    ({ version }) => compareVersions(version, "0.35.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "sharp below the libvips-CVE floor — restore the compatible override and regenerate package-lock.json (see issue #61 and #778)",
  );
});

test("lockfile > @img/sharp-libvips-* > every copy is >= 1.3.2 (Dependabot #43)", () => {
  const stale = Object.entries(lock.packages ?? {})
    .filter(([path]) => /node_modules\/@img\/sharp-libvips-/.test(path))
    .map(([path, meta]) => ({ path, version: meta.version }))
    .filter(({ version }) => compareVersions(version, "1.3.2") < 0);
  assert.deepEqual(
    stale,
    [],
    "@img/sharp-libvips-* below 1.3.2 — the vulnerable libvips binaries would still be installed even with sharp bumped (see #778)",
  );
});

// COHERENCE, not just floors (#790).
//
// The floors above only read `version` fields, so they pass on a lockfile that
// is internally contradictory. #785 hand-edited the pins: it bumped
// version/resolved/integrity but left the NESTED specs behind, so
// @img/sharp-linux-x64@0.35.3 still demanded @img/sharp-libvips-linux-x64
// exactly "1.2.4" while the tree carried 1.3.2.
//
// npm skips an unsatisfiable OPTIONAL subtree silently — no install error — so
// the api image (which installs with `--ignore-scripts` and therefore depends
// entirely on these prebuilt platform packages) resolved 6 fewer packages and
// crashed at runtime with `Cannot find module 'sharp'`. CI never saw it: CI runs
// a bare `npm ci`, so sharp's install script runs and papers over the gap.
//
// Rule: when a package pins an optional dependency to an EXACT version and that
// dependency IS present in the tree, the versions must agree. A dependency that
// is absent entirely is left alone — that is npm's normal "skip this platform"
// behaviour, not a contradiction.
test("lockfile > exact optional-dependency pins agree with the tree (#790)", () => {
  const packages = Object.entries(lock.packages ?? {});
  const versionsByName = new Map();
  for (const [path, meta] of packages) {
    const at = path.lastIndexOf("node_modules/");
    if (at === -1 || !meta?.version) continue;
    const name = path.slice(at + "node_modules/".length);
    if (!versionsByName.has(name)) versionsByName.set(name, new Set());
    versionsByName.get(name).add(meta.version);
  }

  const contradictions = [];
  for (const [path, meta] of packages) {
    for (const [dep, spec] of Object.entries(
      meta?.optionalDependencies ?? {},
    )) {
      if (!/^\d+\.\d+\.\d+$/.test(spec)) continue; // exact pins only
      const present = versionsByName.get(dep);
      if (!present || present.has(spec)) continue; // absent => legitimately skipped
      contradictions.push({
        requiredBy: path || "(root)",
        dependency: dep,
        wants: spec,
        treeHas: [...present].sort().join(", "),
      });
    }
  }

  assert.deepEqual(
    contradictions,
    [],
    "a package pins an optional dependency to an exact version the tree does not provide — npm will SILENTLY skip that subtree, so the binary goes missing only at runtime in the --ignore-scripts api image. Regenerate the affected subtree with npm instead of editing package-lock.json by hand (see #785, #788, #790)",
  );
});
