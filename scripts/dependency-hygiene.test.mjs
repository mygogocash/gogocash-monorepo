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
//   #86 js-yaml  >= 4.0.0, < 4.3.1   (GHSA-5p4m-2wfm-xmqj / CVE-2026-59870,
//                                     !!omap quadratic CPU; supersedes #39)
//   #105 js-yaml >= 4.0.0, < 4.3.2   (GHSA-2883-xcg3-v3hh / CVE-2026-84375,
//                                     empty merge-source CPU; supersedes #86)
//   #68 js-yaml  >= 5.0.0, <= 5.2.1  (flow-collection exponential parse)
//   #73/#74 brace-expansion < 1.1.17 / 2.1.3 (GHSA-mh99-v99m-4gvg)
//   npm audit uuid < 11.1.1 (GHSA-w5hq-g745-h8pq)
//   #43 sharp    < 0.35.0             (libvips CVE-2026-33327/33328/35590/35591)
//   #82/#83/#84 undici < 6.28.0       (CVE-2026-16728/-16729/-15157)
//   #87 re2      < 1.26.1             (GHSA-j4r3-hg7j-8chg / CVE-2026-71498)
//   multer   < 2.3.0                  (CVE-2026-77078 / CVE-2026-82333)
//   #99 csv-parse < 7.0.2             (GHSA-8cw4-87c7-c6xx / CVE-2026-85063)
//   #100/#101 svgo < 3.3.5            (GHSA-w27v-7q3p-w38r / GHSA-4vpr-x523-8j87)
//   #102–104 hono < 4.13.5            (GHSA-gqvv-2mrq-wpjv / GHSA-g6gw-c38x-mqfc /
//                                     GHSA-crvj-82cr-hjcx)
//   #106 morgan < 1.12.1              (GHSA-jxfw-x594-9x9m / GHSA-9f6g-j8ch-79g4)
//   Trivy 2026-10-01 (CRITICAL/HIGH, blocks Release readiness):
//     next < 16.3.6                   (GHSA-vcvr-r3jv-pc5j, next/og RCE)
//     brace-expansion < 1.1.20 / 2.1.6 / 5.0.11 (CVE-2026-102276/-102278)
//     undici < 6.28.1                 (CVE-2026-19534)
//     @grpc/grpc-js < 1.14.5          (CVE-2026-101916)
//   Trivy 2026-10-03 (gogocash-api image, HIGH, blocks Images.yml):
//     @fastify/busboy < 3.2.1         (CVE-2026-19481 / CVE-2026-19484)
//   Trivy 2026-10-06 (fresh trivy-db on Images.yml; HIGH/CRITICAL):
//     compression < 1.8.2             (CVE-2026-87776)
//     proxy-addr < 2.0.8              (CVE-2026-90711)
//     source-map-js < 1.2.2           (CVE-2026-93749)
//   Trivy 2026-10-06 (gogocash-api image; CRITICAL, omit-dev hides on fs):
//     tinypool < 2.1.2                (CVE-2026-104848 / CVE-2026-104849)
//   Trivy 2026-10-06 (fresh trivy-db on DevSecOps fs; HIGH/CRITICAL):
//     sharp < 0.35.5                  (GHSA-wq5f-xc86-pv6w / librsvg CVE-2026-96889)
//     shell-quote < 1.11.0            (CVE-2026-102422)
//     @modelcontextprotocol/sdk < 1.31.0 (CVE-2026-104850)
//   Dependabot 2026-10-01:
//     #122 piscina < 4.9.4            (GHSA-67c8-pqhq-4rmx / CVE-2026-102992)
//     #121 basic-ftp < 6.2.1          (GHSA-c475-qrg2-pj4r / CVE-2026-102990)
//     #113 @xhmikosr/decompress < 11.1.4 (GHSA-hrh2-vp3x-79xf / CVE-2026-101894)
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
  // @swc/core moved 1.16.2 -> 1.16.13 in #3458. Its postinstall is still
  // `node postinstall.js`, and that file is byte-identical in both tarballs,
  // so the approval moves with the version.
  assert.deepEqual(manifest.allowScripts, {
    "@firebase/util": false,
    "@scarf/scarf": false,
    "@swc/core@1.16.13": true,
    "bcrypt@6.0.0": true,
    "core-js": false,
    "fsevents@2.3.2 || 2.3.3": true,
    "protobufjs": false,
    "re2@1.26.1": true,
    "tesseract.js": false,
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

test("lockfile > csv-parse > no copy below 7.0.2 (Dependabot #99)", () => {
  const stale = lockEntriesFor("csv-parse").filter(
    ({ version }) => compareVersions(version, "7.0.2") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "csv-parse below 7.0.2 (GHSA-8cw4-87c7-c6xx prototype replacement) — restore the override and regenerate package-lock.json (see Dependabot #99)",
  );
});

test("manifest > csv-parse > override pins the patched floor", () => {
  assert.equal(
    manifest.overrides?.["csv-parse"],
    "$csv-parse",
    "csv-parse must be overridden from the root pin so firebase-tools cannot keep 5.6.0",
  );
  // 7.0.2 is the GHSA-8cw4-87c7-c6xx fix; #3458 moved the exact pin to the
  // 7.0.3 patch on the same fixed line. The lockfile floor above stays 7.0.2.
  assert.equal(
    manifest.devDependencies?.["csv-parse"],
    "7.0.3",
    "root csv-parse pin must stay on the GHSA-8cw4-87c7-c6xx patched release",
  );
});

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
// per-line: 4.x must reach 4.3.2 and 5.x must reach 5.2.2. A single ">= 4.3.2"
// check would wrongly pass a vulnerable 5.2.1.
test("lockfile > js-yaml > no 4.x copy below 4.3.2 (Dependabot #105)", () => {
  const stale = lockEntriesFor("js-yaml").filter(
    ({ version }) =>
      compareVersions(version, "4.0.0") >= 0 &&
      compareVersions(version, "4.3.2") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "js-yaml 4.x below the 4.3.2 empty-merge CPU floor — the overrides block pins this line, so bump it there and regenerate package-lock.json (see Dependabot #105)",
  );
});

test("manifest > js-yaml 4.x override pins the patched floor", () => {
  assert.equal(
    manifest.overrides?.["js-yaml@>=4 <5"],
    "$js-yaml",
    "js-yaml 4.x must be overridden from the root pin so firebase-tools cannot keep 4.3.1",
  );
  assert.equal(
    manifest.devDependencies?.["js-yaml"],
    "4.3.2",
    "root js-yaml pin must stay on the GHSA-2883-xcg3-v3hh patched 4.x release",
  );
});

test("lockfile > svgo > no copy below 3.3.5 (Dependabot #100/#101)", () => {
  const stale = lockEntriesFor("svgo").filter(
    ({ version }) => compareVersions(version, "3.3.5") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "svgo below 3.3.5 — restore the override and regenerate package-lock.json (see Dependabot #100/#101)",
  );
});

test("manifest > svgo > override pins the patched floor", () => {
  assert.equal(
    manifest.overrides?.svgo,
    "$svgo",
    "svgo must be overridden from the root pin so @svgr/plugin-svgo cannot keep 3.3.4",
  );
  assert.equal(
    manifest.devDependencies?.svgo,
    "3.3.5",
    "root svgo pin must stay on the GHSA-w27v-7q3p-w38r patched release",
  );
});

test("lockfile > hono > no copy below 4.13.5 (Dependabot #102/#103/#104)", () => {
  const stale = lockEntriesFor("hono").filter(
    ({ version }) => compareVersions(version, "4.13.5") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "hono below 4.13.5 — restore the override and regenerate package-lock.json (see Dependabot #102/#103/#104)",
  );
});

test("manifest > hono > override pins the patched floor", () => {
  // Any exact version at or above the floor: the override exists so
  // @modelcontextprotocol/sdk cannot keep 4.13.0, and upgrading past the
  // floor (to the newest release past min-release-age) must not need this
  // test changed.
  const pinned = manifest.overrides?.hono;
  assert.match(pinned ?? "", /^\d+\.\d+\.\d+$/, "hono must be overridden to an exact version");
  assert.ok(
    compareVersions(pinned, "4.13.5") >= 0,
    "hono must be overridden so @modelcontextprotocol/sdk cannot keep 4.13.0",
  );
});

test("lockfile > morgan > no copy below 1.12.1 (Dependabot #106)", () => {
  const stale = lockEntriesFor("morgan").filter(
    ({ version }) => compareVersions(version, "1.12.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "morgan below 1.12.1 — restore the override and regenerate package-lock.json (see Dependabot #106)",
  );
});

test("manifest > morgan > override pins the patched floor", () => {
  assert.equal(
    manifest.overrides?.morgan,
    "$morgan",
    "morgan must be overridden from the root pin so firebase-tools cannot keep 1.11.0",
  );
  assert.equal(
    manifest.devDependencies?.morgan,
    "1.12.1",
    "root morgan pin must stay on the GHSA-9f6g-j8ch-79g4 patched release",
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
    if (major === 1) return compareVersions(version, "1.1.20") < 0;
    if (major === 2) return compareVersions(version, "2.1.6") < 0;
    if (major === 5) return compareVersions(version, "5.0.11") < 0;
    return major === 3 || major === 4;
  });
  assert.deepEqual(
    stale,
    [],
    "brace-expansion is below a compatible patched floor — preserve the 1.1.20 / 2.1.6 / 5.0.11 family pins (CVE-2026-69152, CVE-2026-102276/-102278)",
  );
});

test("manifest > brace-expansion > never force one incompatible major globally", () => {
  assert.equal(
    Object.hasOwn(manifest.overrides ?? {}, "brace-expansion"),
    false,
    "minimatch 3, 9, and 10 require different brace-expansion APIs; patch compatible lines instead of forcing one global major",
  );
  // Each line is asserted as a FLOOR, not a literal.
  //
  // These were pinned to exact strings, which made the guard block its own
  // purpose: CVE-2026-69152 patched all three lines, and bumping 1.1.17 -> 1.1.18
  // (etc.) failed this test even though it preserved every property the test
  // exists to protect. A floor still forbids going backwards, still forbids a
  // missing pin, and still forbids collapsing the lines — while letting a
  // security patch inside a compatible API line through.
  const pins = {
    v1: { floor: "1.1.20", max: "2.0.0", pin: manifest.overrides?.["brace-expansion@<2"] },
    v2: { floor: "2.1.6", max: "3.0.0", pin: manifest.overrides?.["brace-expansion@>=2 <3"] },
    v5: { floor: "5.0.11", max: "6.0.0", pin: manifest.overrides?.["brace-expansion@>=5 <6"] },
  };
  for (const [line, { floor, max, pin }] of Object.entries(pins)) {
    assert.ok(
      typeof pin === "string" && pin.length > 0,
      `brace-expansion ${line} pin is missing — each minimatch generation needs its own compatible line`,
    );
    assert.ok(
      compareVersions(pin, floor) >= 0,
      `brace-expansion ${line} pin ${pin} is below the patched floor ${floor} (CVE-2026-69152, CVE-2026-102276/-102278)`,
    );
    // The upper bound is the actual safety property: a pin that crosses into the
    // next major is what makes minimatch 3 call an ESM namespace as a function.
    assert.ok(
      compareVersions(pin, max) < 0,
      `brace-expansion ${line} pin ${pin} crosses into ${max} — incompatible API for that minimatch generation`,
    );
  }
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
      exceljs: manifest.overrides?.["exceljs@4.4.0"]?.uuid,
      gaxios: manifest.overrides?.["gaxios@6.7.1"]?.uuid,
      xcode: manifest.overrides?.["xcode@3.0.1"]?.uuid,
    },
    {
      exceljs: "11.1.1",
      gaxios: "11.1.1",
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
test("lockfile > sharp > every copy is >= 0.35.5 (GHSA-wq5f-xc86-pv6w)", () => {
  // Floor raised from 0.35.0 (Dependabot #43 libvips CVEs) to 0.35.5 after
  // Trivy HIGH GHSA-wq5f-xc86-pv6w (librsvg CVE-2026-96889) landed in the
  // DevSecOps filesystem gate. next / apps/api declare ^0.35.4; the root
  // override holds the tree on the fixed wrapper.
  assert.equal(manifest.overrides?.sharp, "0.35.5");
  const stale = lockEntriesFor("sharp").filter(
    ({ version }) => compareVersions(version, "0.35.5") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "sharp below 0.35.5 — GHSA-wq5f-xc86-pv6w (librsvg CVE-2026-96889). Keep the root override and regenerate package-lock.json with npm",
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

// ROT DETECTION — the entry that quietly stopped doing its job (#1568).
//
// This repo has now shipped the same class of bug three times: b94c861d9
// (undici), 412c6a0a (brace-expansion/postcss) and #1568 (js-yaml/undici/re2).
// Every time, our own overrides block was holding the vulnerable version, and
// `npm audit fix` was powerless because the override beat everything downstream.
//
// The floors above catch a bad VERSION. They cannot catch a pin that has gone
// inert — and an inert pin looks exactly like a healthy one until an advisory
// lands. These four tests catch the inert case.

function installedVersions() {
  const byName = new Map();
  for (const [path, meta] of Object.entries(lock.packages ?? {})) {
    const at = path.lastIndexOf("node_modules/");
    if (at === -1 || !meta?.version) continue;
    const name = path.slice(at + "node_modules/".length);
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(meta.version);
  }
  return byName;
}

// An override key shaped "name@1.2.3" only fires while that exact parent version
// is installed. Bump the parent and npm applies NOTHING — no warning, no error,
// no log line. "@nestjs/swagger@11.4.5" sat dead that way while swagger moved to
// 11.4.6, which is how its js-yaml pin silently stopped applying and #86 stayed
// open. Range keys ("brace-expansion@<2", "js-yaml@>=4 <5") are deliberately
// version-independent and cannot rot, so they are not checked.
//
// Do not mis-generalise this test: npm's real matcher (OverrideSet.getEdgeRule)
// intersects the key spec against the DECLARED edge spec, not against the
// installed version. "@nestjs/swagger@11.4.5" was dead because
// intersects("^11.4.6", "11.4.5") is false, not because 11.4.6 was installed.
// Checking installed versions is a sound rot DETECTOR with no false positives on
// this tree, but it is a proxy for npm's rule, not a reimplementation of it.
test("manifest > no override key pins a parent version that is not installed", () => {
  const installed = installedVersions();
  const rotted = [];
  const walk = (node) => {
    for (const [key, value] of Object.entries(node)) {
      const exact = /^(.+)@(\d+\.\d+\.\d+)$/.exec(key);
      if (exact) {
        const [, name, version] = exact;
        const present = installed.get(name);
        if (!present?.has(version)) {
          rotted.push({
            key,
            treeHas: present ? [...present].sort().join(", ") : "(absent)",
          });
        }
      }
      if (value && typeof value === "object") walk(value);
    }
  };
  walk(manifest.overrides ?? {});

  assert.deepEqual(
    rotted,
    [],
    "an override key names a parent version that is no longer installed, so npm applies nothing and the pin is silently inert — re-key it to the installed version, or delete it if the parent now resolves correctly on its own",
  );
});

// Same rot, different field, and this one fails CLOSED in a way that hides.
//
// Under npm 12 an install script that is not covered by allowScripts is BLOCKED,
// not merely warned about (@npmcli/arborist rebuild.js: scriptsAllowed gates the
// run). For an OPTIONAL native package that produces no error at all — just a
// missing binary. Observed live in #1568: the key still read "re2@1.26.0" while
// the tree carried 1.26.1, npm printed "install scripts blocked", and re2 shipped
// without build/Release/re2.node. A version-only check passes in that state.
test("manifest > every approved install-script key matches an installed version", () => {
  const installed = installedVersions();
  const rotted = [];
  for (const [key, approved] of Object.entries(manifest.allowScripts ?? {})) {
    if (approved !== true) continue; // deny entries are bare names by design
    const at = key.lastIndexOf("@");
    if (at <= 0) continue; // bare name: not version-pinned, cannot rot
    const name = key.slice(0, at);
    const wanted = key
      .slice(at + 1)
      .split("||")
      .map((part) => part.trim());
    const present = installed.get(name);
    if (wanted.some((version) => present?.has(version))) continue;
    rotted.push({
      key,
      treeHas: present ? [...present].sort().join(", ") : "(absent)",
    });
  }

  assert.deepEqual(
    rotted,
    [],
    "an allowScripts key names a version that is not installed — under npm 12 the install script is BLOCKED rather than warned about, and for an optional native package (re2) that fails silently: no error, just a missing binary. Move the key in the same commit as the version",
  );
});

// COHERENCE for required dependencies, widening the #790 rule beyond optional.
//
// #790 covers optionalDependencies because npm skips those subtrees silently.
// Required deps fail louder, but an exact pin that disagrees with the tree is
// still a landmine: the edge is invalid, so the NEXT regeneration is free to
// "fix" it by pulling the version back down. That is precisely how retiring the
// js-yaml 5.x override would have reopened #68 while closing #86.
//
// Every entry below is an override we applied deliberately, on purpose, to move
// a parent off a version its own manifest pins exactly. The allowlist IS the
// review record: an entry here says "we know this edge is incoherent and we made
// it so." An entry that cannot state why does not belong here.
const OVERRIDE_EXPLAINED = [
  {
    requiredBy: "apps/admin/node_modules/next",
    dependency: "postcss",
    wants: "8.5.19",
    reason:
      "next pins postcss to exactly 8.5.19, which is inside CVE-2026-69153. The root override forces ^8.5.24 so it dedupes onto the patched copy already in the tree. Deleting the override silently reopens the CVE (the 8.5.10 floor above stays green).",
  },
  {
    requiredBy: "node_modules/next",
    dependency: "postcss",
    wants: "8.5.23",
    reason:
      "next 16.3.x pins postcss to exactly 8.5.23, below the patched override floor. The root override keeps the root web toolchain on patched 8.5.24+ copies so a lockfile regeneration cannot silently reintroduce the vulnerable exact edge.",
  },
  {
    requiredBy: "node_modules/@nestjs/swagger",
    dependency: "js-yaml",
    wants: "5.4.2",
    reason:
      "@nestjs/swagger 12.0.2 pins js-yaml to exactly 5.4.2 (12.0.1 pinned 5.4.1). The root override keeps the 5.x line on ^5.2.2 so a regeneration cannot drop below the Dependabot #68 floor (5.2.1 flow-collection exponential parse). Deleting the override lets swagger's exact pin drive the tree.",
  },
  {
    requiredBy: "node_modules/miniflare",
    dependency: "sharp",
    wants: "0.35.4",
    reason:
      "miniflare (wrangler's local runtime, admin dev tooling only) pins sharp to exactly 0.35.4, inside GHSA-wq5f-xc86-pv6w. The root sharp override keeps every copy on patched 0.35.5; deleting it would install the vulnerable libvips/librsvg build under wrangler.",
  },
];

test("lockfile > exact dependency pins agree with the tree, or are explained (#1568)", () => {
  const installed = installedVersions();
  const contradictions = [];
  for (const [path, meta] of Object.entries(lock.packages ?? {})) {
    for (const [dep, spec] of Object.entries(meta?.dependencies ?? {})) {
      if (!/^\d+\.\d+\.\d+$/.test(spec)) continue; // exact pins only
      const present = installed.get(dep);
      if (!present || present.has(spec)) continue;
      const explained = OVERRIDE_EXPLAINED.some(
        (entry) =>
          entry.requiredBy === (path || "(root)") &&
          entry.dependency === dep &&
          entry.wants === spec,
      );
      if (explained) continue;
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
    "a package pins a required dependency to an exact version the tree does not provide. If our overrides block did this on purpose, add it to OVERRIDE_EXPLAINED with the reason — that list is the review record. If not, the lockfile is incoherent and the next regeneration may quietly undo the pin",
  );
});

// Floors for the packages #1568 closed. Neither had ANY assertion before, in
// either direction, which is why three moderate alerts sat open behind a caret
// that already admitted the fix.
test("lockfile > undici > every copy is >= 6.28.1 (Dependabot #82/#83/#84, CVE-2026-19534)", () => {
  const stale = lockEntriesFor("undici").filter(
    ({ version }) => compareVersions(version, "6.28.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "undici below 6.28.1 — CVE-2026-19534 (unrequested WebSocket subprotocol DoS), on top of CVE-2026-16728/-16729/-15157 fixed in 6.28.0. Raise the floor in the root overrides block; a caret that already admits the fix will NOT move it",
  );
});

test("lockfile > next > every copy is >= 16.3.6 (GHSA-vcvr-r3jv-pc5j)", () => {
  const stale = lockEntriesFor("next").filter(
    ({ version }) => compareVersions(version, "16.3.6") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "next below 16.3.6 — GHSA-vcvr-r3jv-pc5j (CRITICAL remote code execution in next/og ImageResponse). Bump apps/admin's exact pin",
  );
});

test("lockfile > @grpc/grpc-js > every copy is >= 1.14.5 (CVE-2026-101916)", () => {
  // @firebase/firestore still declares ~1.9.0 and the 1.9 line has no fix. No
  // code in this repo imports Firestore, and its React Native and browser
  // builds do not use grpc-js, so one root override moves every copy.
  const stale = lockEntriesFor("@grpc/grpc-js").filter(
    ({ version }) => compareVersions(version, "1.14.5") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "@grpc/grpc-js below 1.14.5 — CVE-2026-101916 (authentication bypass via improper peer certificate validation). Keep the root override",
  );
});

test("lockfile > @fastify/busboy > every copy is >= 3.2.1 (CVE-2026-19481 / CVE-2026-19484)", () => {
  // firebase-admin declares ^3.0.0, which already admits the fix, but a locked
  // 3.2.0 does not move on `npm install`. The root override forces the patched
  // copy, and this floor catches any regeneration that brings 3.2.0 back.
  const stale = lockEntriesFor("@fastify/busboy").filter(
    ({ version }) => compareVersions(version, "3.2.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "@fastify/busboy below 3.2.1 — CVE-2026-19481 (DoS from crafted multipart part headers) and CVE-2026-19484 (DoS via an oversized multipart boundary). Trivy blocks the gogocash-api image on it. Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > compression > every copy is >= 1.8.2 (CVE-2026-87776)", () => {
  // @expo/cli declares ^1.7.4; without a root override the lockfile stayed on
  // 1.8.1 and Trivy HIGH-failed the Images candidate scan after the advisory
  // landed in the fresh trivy-db Images downloads (DevSecOps can still look
  // green on a same-day cached DB).
  assert.equal(manifest.overrides?.compression, "1.8.2");
  const stale = lockEntriesFor("compression").filter(
    ({ version }) => compareVersions(version, "1.8.2") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "compression below 1.8.2 — CVE-2026-87776 (DoS via memory leak on premature response close). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > proxy-addr > every copy is >= 2.0.8 (CVE-2026-90711)", () => {
  // express 5.x declares ^2.0.7 / ~2.0.7; the API runtime image carries it.
  assert.equal(manifest.overrides?.["proxy-addr"], "2.0.8");
  const stale = lockEntriesFor("proxy-addr").filter(
    ({ version }) => compareVersions(version, "2.0.8") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "proxy-addr below 2.0.8 — CVE-2026-90711 (CRITICAL client-address confusion). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > source-map-js > every copy is >= 1.2.2 (CVE-2026-93749)", () => {
  // postcss / @tailwindcss/node declare ^1.2.1. 1.2.2 published 2026-09-30;
  // the lockfile was regenerated with a one-time min-release-age=0 so Images
  // could pin past Trivy HIGH before the seven-day floor cleared on 2026-10-07.
  assert.equal(manifest.overrides?.["source-map-js"], "1.2.2");
  const stale = lockEntriesFor("source-map-js").filter(
    ({ version }) => compareVersions(version, "1.2.2") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "source-map-js below 1.2.2 — CVE-2026-93749 (DoS via malformed indexed source maps). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > tinypool > every copy is >= 2.1.2 (CVE-2026-104848 / CVE-2026-104849)", () => {
  // repomix (root devDependency) declares ^2.1.0. The API runtime image copies
  // root node_modules wholesale, so tinypool reaches the candidate digest even
  // though DevSecOps `trivy fs` omits development dependencies and stays green.
  assert.equal(manifest.overrides?.tinypool, "2.1.2");
  const stale = lockEntriesFor("tinypool").filter(
    ({ version }) => compareVersions(version, "2.1.2") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "tinypool below 2.1.2 — CVE-2026-104848 / CVE-2026-104849 (CRITICAL prototype-pollution gadgets to RCE). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > shell-quote > every copy is >= 1.11.0 (CVE-2026-102422)", () => {
  // react-devtools-core (not marked dev in the lockfile) declares ^1.6.1; the
  // tree stayed on 1.9.0 until Trivy CRITICAL CVE-2026-102422 hit DevSecOps fs.
  assert.equal(manifest.overrides?.["shell-quote"], "1.11.0");
  const stale = lockEntriesFor("shell-quote").filter(
    ({ version }) => compareVersions(version, "1.11.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "shell-quote below 1.11.0 — CVE-2026-102422 (CRITICAL quote() emits comment tokens). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > @modelcontextprotocol/sdk > every copy is >= 1.31.0 (CVE-2026-104850)", () => {
  // admin-mcp / gototrack-mcp declare ^1.31.0; without a root override the
  // lockfile stayed on 1.30.0 and Trivy HIGH-failed DevSecOps filesystem.
  assert.equal(manifest.overrides?.["@modelcontextprotocol/sdk"], "1.31.0");
  const stale = lockEntriesFor("@modelcontextprotocol/sdk").filter(
    ({ version }) => compareVersions(version, "1.31.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "@modelcontextprotocol/sdk below 1.31.0 — CVE-2026-104850 (OAuth client credential confusion). Keep the root override and regenerate package-lock.json with npm",
  );
});

test("lockfile > piscina > every copy is >= 4.9.4 (Dependabot #122)", () => {
  const stale = lockEntriesFor("piscina").filter(
    ({ version }) => compareVersions(version, "4.9.4") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "piscina below 4.9.4 — CVE-2026-102992 (prototype-pollution gadget in ThreadPool options allows code execution). @swc/cli's ^4.3.1 admits the fix: npm update piscina --package-lock-only",
  );
});

test("lockfile > basic-ftp > every copy is >= 6.2.1 (Dependabot #121)", () => {
  // get-uri (firebase-tools > proxy-agent > pac-proxy-agent) still declares
  // ^5.3.1 and the 5.x line has no fix, so a root override crosses the major.
  // get-uri only calls access, lastMod, list, downloadTo and close, which 6.x
  // keeps; 6.0.0's one breaking change refuses separate transfer hosts (FTP
  // bounce protection), and get-uri never asks for them.
  const stale = lockEntriesFor("basic-ftp").filter(
    ({ version }) => compareVersions(version, "6.2.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "basic-ftp below 6.2.1 — CVE-2026-102990 (quadratic-time directory-listing parse). Keep the root override; a caret on get-uri cannot reach the fix",
  );
});

test("lockfile > @xhmikosr/decompress > every copy is >= 11.1.4 (Dependabot #113)", () => {
  const stale = lockEntriesFor("@xhmikosr/decompress").filter(
    ({ version }) => compareVersions(version, "11.1.4") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "@xhmikosr/decompress below 11.1.4 — CVE-2026-101894 (path traversal through a symlink chain). @xhmikosr/downloader's ^11.1.3 admits the fix: npm update @xhmikosr/decompress --package-lock-only",
  );
});

test("lockfile > re2 > every copy is >= 1.26.1 (Dependabot #87)", () => {
  const stale = lockEntriesFor("re2").filter(
    ({ version }) => compareVersions(version, "1.26.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "re2 below 1.26.1 — CVE-2026-71498, out-of-bounds heap read in replace/split. Bump the superstatic-scoped override AND the matching allowScripts key in the same commit, or the native build is skipped silently",
  );
});

test("lockfile > multer > every copy is >= 2.3.0 (CVE-2026-77078 / CVE-2026-82333)", () => {
  const stale = lockEntriesFor("multer").filter(
    ({ version }) => compareVersions(version, "2.3.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "multer below 2.3.0 — CVE-2026-77078 (RangeError DoS via crafted field names) and CVE-2026-82333 (sparse-array CPU DoS). Nest FileInterceptor loads the hoisted copy, so a nested 2.3.0 under apps/api is not enough; force a root override and regenerate",
  );
});

test("lockfile > qs > every copy is >= 6.16.0 (Dependabot #94/#95)", () => {
  const stale = lockEntriesFor("qs").filter(
    ({ version }) => compareVersions(version, "6.16.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "qs below 6.16.0 — CVE-2026-82562 (array-limit bypass via bracket-key comma parsing) and CVE-2026-82417 (DoS via isBuffer uncaught exception). Bump the root override to 6.16.0 and regenerate package-lock.json",
  );
});

// THE ROOT TYPESCRIPT ALIAS PAIR — load-bearing, and easy to mistake for a typo.
//
// The root manifest carries two aliases instead of a plain `typescript` entry:
//
//   "typescript":         "npm:@typescript/typescript6@6.0.2"  // JS compiler
//   "@typescript/native": "npm:typescript@7.0.2"               // native Go port
//
// This is the upstream-sanctioned "run side by side with TypeScript 6.0" layout,
// not a mistake. TypeScript 7 is the native Go port: its `lib/` has no
// `typescript.js`, so the JS Compiler API is absent from that package entirely.
// `@typescript-eslint` still needs that API and hard-refuses the native port —
// `@typescript-eslint/parser` throws at MODULE LOAD, before linting a single
// file, on `ts.versionMajorMinor` major >= 7:
//
//   Error: typescript-eslint does not support TS 7.0.
//     at node_modules/@typescript-eslint/parser/dist/index.js:49
//
// Its parser / project-service / tsconfig-utils / typescript-estree are hoisted
// at the REPO ROOT only — no workspace carries a nested copy — so they resolve
// `typescript` through the root alias. They also peer-require `>=4.8.4 <6.1.0`,
// which 7.x does not satisfy. The alias does: it installs
// `@typescript/typescript6`, a thin wrapper that re-exports `@typescript/old`
// (real typescript 6.0.3) and still ships `lib/typescript.js`.
//
// Blast radius: `gogocash-admin`'s `lint:ci` runs `lint:react-contract`, the
// repo's only ESLint config (apps/admin/eslint.react-contract.config.mjs, which
// loads @typescript-eslint/parser), so "cleaning up" the alias to a plain
// `"typescript": "^7"` takes down `npm run check`. Note it is NOT type-aware
// lint — that config sets no `project`/`projectService`; merely importing the
// parser is enough to throw. `gogocash-api`'s `lint:ci` is oxlint + prettier and
// is unaffected, which is part of what makes the breakage confusing: every
// per-workspace `tsc --noEmit` also keeps working, since api/app/contracts and
// (since 2026-08-08) admin all pin their own TS 7. One task in the graph fails,
// with an error that reads like an unrelated ESLint bug.
//
// UPDATED 2026-08-08: admin moved from ~5.9.3 to ^7.0.2 and KEPT its ESLint
// config. That is not a contradiction of the paragraph above — the alias is
// still load-bearing for exactly the reason given. @typescript-eslint is
// hoisted at the ROOT, so it resolves `typescript` through the root alias (TS 6)
// regardless of what any workspace declares; admin's own declaration was never
// what fed the parser. Admin's real blocker was Next.js probing
// `typescript/lib/typescript.js`, lifted by `experimental.useTypeScriptCli` in
// apps/admin/next.config.ts. See apps/admin/src/lib/next-typescript-compat.test.ts,
// which pins the flag and the version together, and knowledge/platform/typescript.md.
//
// The pair arrived undocumented in 6b4e5c68a alongside an `apps/cms` workspace
// that no longer exists in the tree. These tests are its documentation.
// Upstream tracks TS >=7.1 support in typescript-eslint#10940.

// Deliberately narrow: only the `>=A <B` comparator shape typescript-eslint
// publishes. Anything richer (||, ^, ~, x-ranges) fails loudly so this contract
// gets re-read rather than silently weakened by a wider range slipping through.
function parseSimpleRange(range) {
  const comparators = range
    .trim()
    .split(/\s+/)
    .map((token) => {
      const match = /^(>=|<=|>|<)(\d+\.\d+\.\d+)$/.exec(token);
      assert.ok(
        match,
        `unsupported comparator ${JSON.stringify(token)} in range ${JSON.stringify(range)} — widen parseSimpleRange deliberately`,
      );
      return { operator: match[1], bound: match[2] };
    });
  assert.ok(comparators.length > 0, `empty peer range ${JSON.stringify(range)}`);
  return comparators;
}

function satisfiesSimpleRange(version, range) {
  return parseSimpleRange(range).every(({ operator, bound }) => {
    const cmp = compareVersions(version, bound);
    if (operator === ">=") return cmp >= 0;
    if (operator === ">") return cmp > 0;
    if (operator === "<=") return cmp <= 0;
    return cmp < 0;
  });
}

function rootTypeScriptEslintPeers() {
  return Object.entries(lock.packages ?? {})
    .filter(([path]) => /^node_modules\/@typescript-eslint\/[^/]+$/.test(path))
    .filter(([, meta]) => typeof meta?.peerDependencies?.typescript === "string")
    .map(([path, meta]) => ({
      path,
      range: meta.peerDependencies.typescript,
    }));
}

test("manifest > typescript > the root alias pair stays intact", () => {
  assert.match(
    manifest.devDependencies?.typescript ?? "",
    /^npm:@typescript\/typescript6@/,
    "root `typescript` must stay on the @typescript/typescript6 alias — root-hoisted @typescript-eslint resolves `typescript` here and throws `typescript-eslint does not support TS 7.0.` on the native port, breaking gogocash-admin's lint:react-contract",
  );
  assert.match(
    manifest.devDependencies?.["@typescript/native"] ?? "",
    /^npm:typescript@7\./,
    "the native Go compiler must stay reachable under the @typescript/native name — moving real typescript back onto the plain `typescript` specifier is what breaks root-hoisted lint",
  );
});

test("lockfile > typescript > the hoisted copy is the JS compiler, not the native port", () => {
  const hoisted = lock.packages?.["node_modules/typescript"];
  assert.ok(hoisted, "the root tree must hoist a `typescript` copy");
  assert.match(
    hoisted.resolved ?? "",
    /\/@typescript\/typescript6\/-\//,
    "node_modules/typescript must resolve to the @typescript/typescript6 tarball",
  );
  assert.equal(
    parseVersion(hoisted.version)[0],
    6,
    "the hoisted typescript alias must stay on the 6.x line that @typescript-eslint peer-accepts",
  );

  const native = lock.packages?.["node_modules/@typescript/native"];
  assert.ok(native, "the native TS 7 compiler must stay installed");
  assert.match(
    native.resolved ?? "",
    /\/typescript\/-\/typescript-7\./,
    "node_modules/@typescript/native must resolve to the real typescript 7 tarball",
  );
});

// The pins above are shape checks; this is the invariant they exist to protect.
// It reads the peer ranges straight out of the lockfile, so a @typescript-eslint
// bump that moves the goalposts is caught here rather than at lint time.
test("lockfile > typescript > the hoisted copy satisfies every root @typescript-eslint peer range", () => {
  const hoistedVersion = lock.packages?.["node_modules/typescript"]?.version;
  const nativeVersion =
    lock.packages?.["node_modules/@typescript/native"]?.version;
  const peers = rootTypeScriptEslintPeers();

  assert.ok(
    peers.length > 0,
    "expected root-hoisted @typescript-eslint packages with a `typescript` peer — if they are gone or fully nested per workspace, this whole contract can be revisited",
  );

  const unsatisfied = peers
    .filter(({ range }) => !satisfiesSimpleRange(hoistedVersion, range))
    .map(({ path, range }) => ({ path, range, hoisted: hoistedVersion }));
  assert.deepEqual(
    unsatisfied,
    [],
    "the root `typescript` alias no longer satisfies a root-hoisted @typescript-eslint peer range — gogocash-admin's lint:react-contract will fail as soon as it imports @typescript-eslint/parser",
  );

  const nativeWouldSatisfy = peers
    .filter(({ range }) => satisfiesSimpleRange(nativeVersion, range))
    .map(({ path, range }) => ({ path, range, native: nativeVersion }));
  assert.deepEqual(
    nativeWouldSatisfy,
    [],
    `@typescript-eslint now peer-accepts the native TypeScript ${nativeVersion} (see typescript-eslint#10940). That is the signal to re-check whether its parser still throws on TS major >= 7 — once it does not, the root alias pair can finally be collapsed back to a plain \`typescript\` entry and these tests deleted`,
  );
});
