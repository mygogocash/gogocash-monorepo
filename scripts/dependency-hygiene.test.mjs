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
//   multer   < 2.5.0                  (CVE-2026-77078 / CVE-2026-82333 /
//                                     GHSA-q7qp-rjg7-q26m)
//   body-parser 2.x < 2.4.0           (GHSA-27r3-jxmh-p828; the 1.x dev copies
//                                     are tracked separately)
//   #99 csv-parse < 7.0.2             (GHSA-8cw4-87c7-c6xx / CVE-2026-85063)
//   #100/#101 svgo < 3.3.5            (GHSA-w27v-7q3p-w38r / GHSA-4vpr-x523-8j87)
//   #102–104 hono < 4.13.5            (GHSA-gqvv-2mrq-wpjv / GHSA-g6gw-c38x-mqfc /
//                                     GHSA-crvj-82cr-hjcx)
//   #106 morgan < 1.12.1              (GHSA-jxfw-x594-9x9m / GHSA-9f6g-j8ch-79g4)
//   hono < 4.13.7                     (GHSA-hxh3-vqpv-xpqv)
//   #180 zod < 4.6.6                  (GHSA-mrhx-c7xc-m3w5 / CVE-2023-54404)
//   ip-address <= 10.7.0              (GHSA-rpw4-54j3-4h4q / GHSA-2vr4-cq9g-pvrc /
//                                     GHSA-j6r3-76f7-8jcv / GHSA-h3mg-xc3c-68pw)
//   js-yaml 5.0.0–5.4.0               (GHSA-r3ph-w7gj-g6xm)
//   dompurify <= 3.4.15               (GHSA-6688-9rhm-gjv2 / GHSA-p98j-92pf-mc4p)
//   @grpc/grpc-js < 1.13.6            (GHSA-m9gg-hp2v-232j / GHSA-f596-whhp-79r4)
//   #178/#179/#187/#191 happy-dom < 21.0.4 (GHSA-834v-8h66-3h79 /
//                                     GHSA-c8p4-j97h-3vg8)
//   #182 body-parser 1.x < 1.20.9     (GHSA-27r3-jxmh-p828, the firebase-tools
//                                     and exegesis dev copies)
//   #183-#186 fast-uri 3.x < 3.1.9    (GHSA-w74x-v6f9-j3xg / GHSA-xhq7-xmqj-769h /
//                                     GHSA-wjr9-j795-jxcr / GHSA-333x-w4r6-6crp)
//   #177 ip-address <= 10.7.3         (GHSA-rxp7-6hxx-x8q5)
//   #190 @hono/node-server < 2.1.3    (GHSA-rmxm-3fg6-px4f)
//   #210/#211 @hono/node-server 2.x < 2.1.6 (GHSA-jpvv-r467-5p4w /
//                                     GHSA-qv5m-9pm6-hqp3)
//   #212-#216 hono < 4.13.16          (GHSA-46wx-v44x-9hh2 / GHSA-4h7h-rv7c-7m2v /
//                                     GHSA-4m76-xfj5-7975 / GHSA-h7mg-cq63-vhpq /
//                                     GHSA-3gg2-335m-rxc6)
//   #219 cross-spawn >= 7.0.0, < 7.1.0 (GHSA-ghv9-86vm-4v8m, command injection
//                                     on Windows batch files)
//   #196 minimatch >= 7.0.0, < 11.0.1 (GHSA-g3hv-75wg-m249 / CVE-2026-118764,
//                                     globParts amplification), and glob
//                                     10.0.0 to 14.0.2, which loads or inlines it
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, matchesGlob, posix, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test from "node:test";

import { scrubGitEnv } from "./lib/scrub-git-env.mjs";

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
    // The Squawk tool folder installs from its own lockfile (#6408 Part 4).
    resolve(repoRoot, "tools/squawk/.npmrc"),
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
    assert.ok(
      verifyStart >= 0,
      `${path} must contain an npm verification step`,
    );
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
    "@sentry/cli@2.58.6 || 3.8.0": true,
    "@swc/core@1.16.21": true,
    "bcrypt@6.0.0": true,
    "core-js": false,
    esbuild: false,
    "fsevents@2.3.2 || 2.3.3": true,
    protobufjs: false,
    "re2@1.26.1": true,
    "tesseract.js": false,
    "unrs-resolver@1.12.2": true,
    workerd: false,
  });
});

// Bun adoption, stage 1. Bun installs packages here, npm stays the lockfile and the CI
// installer. Bun's install-script allowlist (trustedDependencies) holds names only, so
// allowScripts remains the reviewed record: it pins the versions, and this list may only
// repeat its names. Setting trustedDependencies also switches off Bun's built-in default
// list, which would otherwise run the install scripts of esbuild, workerd and @scarf/scarf
// (all denied above) and skip @swc/core, @sentry/cli, fsevents and unrs-resolver (allowed).
function packageNameOfAllowScriptsKey(key) {
  // "@sentry/cli@2.58.6 || 3.8.0" -> "@sentry/cli"; "core-js" -> "core-js".
  const at = key.indexOf("@", 1);
  return at === -1 ? key : key.slice(0, at);
}

test("bun policy > trustedDependencies names exactly the packages allowScripts lets run", () => {
  const allowed = Object.entries(manifest.allowScripts)
    .filter(([, run]) => run === true)
    .map(([key]) => packageNameOfAllowScriptsKey(key))
    .sort();
  assert.ok(
    Array.isArray(manifest.trustedDependencies),
    "trustedDependencies must be an explicit list: leaving it out makes Bun fall back to its default list",
  );
  assert.deepEqual([...manifest.trustedDependencies].sort(), allowed);
});

test("bun policy > every package allowed to run install scripts is pinned to a reviewed version", () => {
  // Bun cannot pin, so the pin has to live in allowScripts. An unpinned `true` there would
  // let any future version of the package run its scripts under both installers.
  for (const [key, run] of Object.entries(manifest.allowScripts)) {
    if (run !== true) continue;
    assert.notEqual(
      packageNameOfAllowScriptsKey(key),
      key,
      `allowScripts "${key}" must pin the reviewed version(s), as "${key}@<version>"`,
    );
  }
});

// Each lock entry filed under every name it can be trusted by: the folder it sits in and, for an
// npm alias ("other": "npm:re2@1"), the real package name its entry carries. Bun may trust either.
function lockedVersionsByName(packages) {
  const byName = new Map();
  const add = (name, version) => {
    if (!byName.has(name)) byName.set(name, new Set());
    byName.get(name).add(version);
  };
  for (const [path, meta] of Object.entries(packages ?? {})) {
    const at = path.lastIndexOf("node_modules/");
    if (at === -1 || !meta?.version) continue;
    add(path.slice(at + "node_modules/".length), meta.version);
    if (meta.name) add(meta.name, meta.version);
  }
  return byName;
}

// "name@version" for each locked copy of a package allowScripts lets run that allowScripts did not pin.
function unapprovedTrustedCopies(packages, allowScripts) {
  const locked = lockedVersionsByName(packages);
  const unapproved = [];
  for (const [key, run] of Object.entries(allowScripts)) {
    if (run !== true) continue;
    const name = packageNameOfAllowScriptsKey(key);
    const approved = new Set(
      key
        .slice(name.length + 1)
        .split("||")
        .map((version) => version.trim()),
    );
    for (const version of locked.get(name) ?? []) {
      if (!approved.has(version)) unapproved.push(`${name}@${version}`);
    }
  }
  return unapproved;
}

test("bun policy > every locked copy of a package that may run install scripts is a version allowScripts approved", () => {
  // trustedDependencies holds names only, so Bun runs the install script of ANY locked version
  // of these packages, where npm runs only the versions allowScripts pins. Keeping every locked
  // copy inside the pinned set closes that difference for everything that reaches main: a bump,
  // or a second copy at another version, cannot land unless allowScripts moves in the same commit.
  assert.deepEqual(
    unapprovedTrustedCopies(lock.packages, manifest.allowScripts),
    [],
    "package-lock.json locks a version of a trusted package that allowScripts does not approve: Bun would run its install script. Review the new version's scripts, then move the allowScripts key in the same commit",
  );
});

test("bun policy > the locked-copy check also sees nested copies and npm aliases of a trusted package", () => {
  const allowScripts = { "re2@1.26.1": true, workerd: false };
  const root = { "node_modules/re2": { version: "1.26.1" } };
  assert.deepEqual(unapprovedTrustedCopies(root, allowScripts), []);
  assert.deepEqual(
    unapprovedTrustedCopies({ ...root, "node_modules/a/node_modules/re2": { version: "1.27.0" } }, allowScripts),
    ["re2@1.27.0"],
    "a nested copy",
  );
  assert.deepEqual(
    unapprovedTrustedCopies({ ...root, "node_modules/other": { name: "re2", version: "1.27.0" } }, allowScripts),
    ["re2@1.27.0"],
    "an alias: the folder is not named re2, the entry's name is",
  );
  assert.deepEqual(
    unapprovedTrustedCopies({ ...root, "node_modules/re2-alias": { name: "re2", version: "1.26.1" } }, allowScripts),
    [],
    "an alias at the approved version passes",
  );
});

function bunfigSection(bunfig, header) {
  // The text of one [table], up to the next table header.
  const start = bunfig.search(new RegExp(`^\\[${header.replace(".", "\\.")}\\]\\s*$`, "m"));
  assert.notEqual(start, -1, `bunfig.toml must have a [${header}] table`);
  const rest = bunfig.slice(start).split("\n").slice(1).join("\n");
  const next = rest.search(/^\[/m);
  return next === -1 ? rest : rest.slice(0, next);
}

// minimumReleaseAge as Bun reads it: a whole number of seconds with nothing after it but a comment.
// A pattern that stops at the digits would read TOML's "604800_000" (Bun parses 604800000) as 604800.
function bunfigReleaseSeconds(install) {
  const match = /^minimumReleaseAge\s*=\s*(\d+)\s*(?:#.*)?$/m.exec(install);
  return match ? Number(match[1]) : null;
}

test("bun policy > the minimumReleaseAge reader takes a plain whole number of seconds only", () => {
  assert.equal(bunfigReleaseSeconds("minimumReleaseAge = 604800\n"), 604800);
  assert.equal(bunfigReleaseSeconds("minimumReleaseAge = 604800 # seven days\n"), 604800);
  for (const other of ["604800_000", "6048e2", "0x93A80", '"604800"', "604800.5"]) {
    assert.equal(bunfigReleaseSeconds(`minimumReleaseAge = ${other}\n`), null, other);
  }
});

test("bun policy > bunfig.toml keeps the npm release hold, the flat layout, a frozen lockfile and no second lockfile", () => {
  const bunfig = readFileSync(resolve(repoRoot, "bunfig.toml"), "utf8");
  const npmrc = readFileSync(resolve(repoRoot, ".npmrc"), "utf8");
  const install = bunfigSection(bunfig, "install");
  const days = Number(/^min-release-age\s*=\s*(\d+)\s*$/m.exec(npmrc)?.[1]);
  assert.ok(days > 0, ".npmrc must keep min-release-age");
  const seconds = bunfigReleaseSeconds(install);
  assert.ok(seconds !== null, "bunfig.toml must set minimumReleaseAge as a plain whole number of seconds");
  assert.equal(
    seconds,
    days * 24 * 60 * 60,
    "bunfig.toml minimumReleaseAge is in seconds and must equal .npmrc min-release-age in days",
  );
  assert.match(install, /^linker\s*=\s*"hoisted"\s*$/m);
  assert.match(
    install,
    /^frozenLockfile\s*=\s*true\s*$/m,
    "without frozenLockfile a dependency added to package.json alone installs under Bun and is only rejected later by CI's npm ci",
  );
  assert.match(
    bunfigSection(bunfig, "install.lockfile"),
    /^save\s*=\s*false\s*$/m,
    "with a bun.lock on disk, a worktree keeps an old lock after main moves package-lock.json",
  );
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

test("npm policy > the root postinstall stays admin-only (apps/admin/Dockerfile copies only apps/admin before npm ci)", () => {
  // Any other workspace in this script fails the admin image build with
  // "No workspaces found" and breaks installs for people working on one app.
  // Prisma's client is generated by its own spec, never at install (#6602).
  assert.equal(
    manifest.scripts.postinstall,
    "npm run postinstall -w apps/admin",
  );
});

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
  assert.equal(
    manifest.devDependencies?.["csv-parse"],
    "7.0.3",
    "root csv-parse pin must stay on a release that includes the GHSA-8cw4-87c7-c6xx patch (7.0.2 or newer)",
  );
});

// Dependabot #180 (CVE-2023-54404): zod before 4.6.6 parses every element of an
// oversized array, map or set, recording an issue per failing element, so an
// oversized input can exhaust memory. 4.6.6 rejects a container over its
// declared size bound (.max, .length or .size) before parsing any element;
// containers without a declared bound are unchanged. There is no fixed 3.x, so
// this override is repo-wide on purpose, unlike the narrow uuid overrides: a
// parent-scoped pin would let any future 3.x consumer bring the CVE back. Every
// current consumer's declared range admits the pinned version (#5161). The floor
// covers package versions only: 4.6.7 still ships the legacy implementation at
// `zod/v3` without that check, and admin-mcp's stdio server validates tool
// arguments with `zod/v3` advertised schemas, so a local stdio caller can still
// reach it. Moving those schemas to `zod/v4` is a follow-up on #5161.
test("lockfile > zod > no copy below 4.6.6 (Dependabot #180)", () => {
  // By installed name too: an npm alias (node_modules/zod3 -> zod@3) keeps its
  // own path but records name "zod".
  const stale = Object.entries(lock.packages ?? {})
    .filter(
      ([path, meta]) =>
        meta?.name === "zod" ||
        path === "node_modules/zod" ||
        path.endsWith("/node_modules/zod"),
    )
    .map(([path, meta]) => ({ path, version: meta.version }))
    .filter(({ version }) => compareVersions(version, "4.6.6") < 0);
  assert.deepEqual(
    stale,
    [],
    "zod below 4.6.6 (CVE-2023-54404: memory exhaustion validating oversized arrays); keep the zod override and regenerate package-lock.json (see #5161)",
  );
});

test("manifest > zod > override pins the patched floor", () => {
  const override = manifest.overrides?.zod;
  assert.equal(
    typeof override,
    "string",
    "zod must be overridden at the root (#5161)",
  );
  assert.ok(
    compareVersions(override, "4.6.6") >= 0,
    "the zod override must stay on 4.6.6 or later so the MCP SDK and lint tooling cannot keep a 3.x copy (#5161)",
  );
});

// One `||` alternative of a declared zod range: `*`, x[.y[.z]], or ^/~ with one
// to three numeric parts. Those are the only shapes in the tree today. Anything
// else fails loudly, so a new shape is a deliberate widening, not a silent pass.
function zodRangePartAdmits(version, part, range) {
  if (part === "*") return true;
  const match = /^([\^~]?)([1-9]\d*)(?:\.(\d+))?(?:\.(\d+))?$/.exec(part);
  assert.ok(
    match,
    `unsupported zod range ${JSON.stringify(range)}: widen zodRangePartAdmits deliberately`,
  );
  const [, operator, majorText, minorText, patchText] = match;
  const bound = [majorText, minorText ?? "0", patchText ?? "0"].join(".");
  const [major, minor] = parseVersion(version);
  const sameMajor = major === Number(majorText);
  const sameMinor = sameMajor && minor === Number(minorText);
  if (operator === "") {
    if (minorText === undefined) return sameMajor;
    if (patchText === undefined) return sameMinor;
    return compareVersions(version, bound) === 0;
  }
  if (compareVersions(version, bound) < 0) return false;
  if (operator === "~" && minorText !== undefined) return sameMinor;
  return sameMajor;
}

// The repo-wide override forces the pinned zod on every consumer, so a consumer
// whose declared range excludes it would run on a version it was not written
// for, which shows up at run time rather than at install. Fail here instead,
// and decide per consumer.
test("lockfile > zod > every declared range admits the pinned override (#5161)", () => {
  const pinned = manifest.overrides?.zod;
  const admitsPinned = (range) =>
    String(range)
      .split("||")
      .map((part) => part.trim())
      .some((part) => zodRangePartAdmits(pinned, part, range));
  const excluded = Object.entries(lock.packages ?? {}).flatMap(([path, meta]) =>
    [
      "dependencies",
      "devDependencies",
      "peerDependencies",
      "optionalDependencies",
    ]
      .map((section) => meta?.[section]?.zod)
      .filter((range) => range !== undefined && !admitsPinned(range))
      .map((range) => ({ path: path || "(root)", range })),
  );
  assert.deepEqual(
    excluded,
    [],
    `a zod consumer's declared range excludes the pinned zod ${pinned}, so the repo-wide override would force it onto a version it was not written for (#5161)`,
  );
});

test("zodRangePartAdmits > given each supported shape > then it follows npm semver", () => {
  const admits = (version, range) =>
    range
      .split("||")
      .some((part) => zodRangePartAdmits(version, part.trim(), range));
  assert.equal(admits("4.6.7", "^3.25 || ^4.0"), true);
  assert.equal(admits("4.6.7", "^3.25.28 || ^4"), true);
  assert.equal(admits("4.6.7", "^4.6.7"), true);
  assert.equal(admits("4.6.7", "^4.7.0"), false);
  assert.equal(admits("4.6.7", "~4.1.0"), false);
  assert.equal(admits("4.6.7", "~4.6.0"), true);
  assert.equal(admits("4.6.7", "~4"), true);
  assert.equal(admits("4.6.7", "4.6.7"), true);
  assert.equal(admits("4.6.7", "4.6"), true);
  assert.equal(admits("4.6.7", "4.5"), false);
  assert.equal(admits("4.6.7", "3"), false);
  assert.equal(admits("4.6.7", "*"), true);
  for (const unsupported of [">=3.25 <5", "latest", "x", "^0.2.7"]) {
    assert.throws(() => admits("4.6.7", unsupported), /unsupported zod range/);
  }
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

test("lockfile > hono > no copy below 4.13.16 (Dependabot #212-#216; earlier #102-#104, GHSA-hxh3-vqpv-xpqv)", () => {
  const stale = lockEntriesFor("hono").filter(
    ({ version }) => compareVersions(version, "4.13.16") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "hono below 4.13.16 — restore the override and regenerate package-lock.json (see Dependabot #212-#216)",
  );
});

test("manifest > hono > override pins the patched floor", () => {
  const pin = manifest.overrides?.hono;
  assert.ok(
    typeof pin === "string" &&
      /^\d+\.\d+\.\d+$/.test(pin) &&
      compareVersions(pin, "4.13.16") >= 0 &&
      compareVersions(pin, "5.0.0") < 0,
    `hono must be overridden to one exact 4.x version at 4.13.16 or above (Dependabot #212-#216) so @modelcontextprotocol/sdk cannot keep an older copy, found ${JSON.stringify(pin)}`,
  );
});

// #7340: Dependabot raised the override to 4.13.23 while that release was still
// inside the seven-day min-release-age hold, so npm kept every lockfile copy on
// 4.13.13 and installs kept the version the bump was meant to replace.
test("lockfile > hono > every copy is the overridden version (#7340)", () => {
  const pin = manifest.overrides?.hono;
  const off = lockEntriesFor("hono").filter(({ version }) => version !== pin);
  assert.deepEqual(
    off,
    [],
    `every hono copy in package-lock.json must be the root override ${JSON.stringify(pin)}: regenerate the lockfile with npm install --package-lock-only`,
  );
});

// 2026-10-18 (Expo 58 stable move): the transitive advisories npm audit fix
// could clear without a forced major, held by root overrides.
for (const [name, floor, why] of [
  [
    "ip-address",
    "10.7.4",
    "express-rate-limit's IPv6 key helpers (SSRF-class classifier bugs; 10.7.4 fixes the Address6 zone scan, Dependabot #177)",
  ],
  [
    "dompurify",
    "3.5.0",
    "posthog-js's sanitiser; CVE-2026-144292 SAFE_FOR_TEMPLATES bypass fixed in 3.5.0",
  ],
  ["mongoose", "9.12.2", "CVE-2026-142596 sanitizeProjection bypass"],
  [
    "@grpc/grpc-js",
    "1.13.6",
    "Firebase's unused Firestore copy, mapped onto the 1.14 line",
  ],
]) {
  test(`lockfile > ${name} > no copy below ${floor}`, () => {
    const stale = lockEntriesFor(name).filter(
      ({ version }) => compareVersions(version, floor) < 0,
    );
    assert.deepEqual(
      stale,
      [],
      `${name} below ${floor} (${why}) — restore the override and regenerate package-lock.json`,
    );
  });
}

// 2026-11-01: lockfile-only floors from #4924. Neither package has a root
// override: the parents' carets admit the fix, so only the lockfile holds it.
// Until each version clears min-release-age=7 (follow-redirects 1.16.2 on
// 2026-11-01T21:32Z, node-forge 1.4.1 on 2026-11-03T04:44Z) a fresh resolve
// would pick the older, vulnerable release.
for (const [name, floor, why] of [
  [
    "node-forge",
    "1.4.1",
    "Expo tooling RSA PKCS#1 v1.5 signature forgery, CVE-2026-85393, Dependabot #123",
  ],
  ["follow-redirects", "1.16.2", "axios redirect handling, CVE-2026-116689"],
]) {
  test(`lockfile > ${name} > no copy below ${floor}`, () => {
    const stale = lockEntriesFor(name).filter(
      ({ version }) => compareVersions(version, floor) < 0,
    );
    assert.deepEqual(
      stale,
      [],
      `${name} below ${floor} (${why}): run npm update ${name} --package-lock-only`,
    );
  });
}

test("lockfile > js-yaml > no 5.x copy below 5.4.1 (GHSA-r3ph-w7gj-g6xm)", () => {
  const stale = lockEntriesFor("js-yaml").filter(
    ({ version }) =>
      version?.startsWith("5.") && compareVersions(version, "5.4.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "js-yaml 5.x below 5.4.1 — restore the js-yaml@>=5 <6 override",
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
    if (major === 1) return compareVersions(version, "1.1.18") < 0;
    if (major === 2) return compareVersions(version, "2.1.4") < 0;
    if (major === 5) return compareVersions(version, "5.0.9") < 0;
    return major === 3 || major === 4;
  });
  assert.deepEqual(
    stale,
    [],
    "brace-expansion is below a compatible patched floor — preserve the 1.1.18 / 2.1.4 / 5.0.9 family pins (CVE-2026-69152)",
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
    v1: {
      floor: "1.1.18",
      max: "2.0.0",
      pin: manifest.overrides?.["brace-expansion@<2"],
    },
    v2: {
      floor: "2.1.4",
      max: "3.0.0",
      pin: manifest.overrides?.["brace-expansion@>=2 <3"],
    },
    v5: {
      floor: "5.0.9",
      max: "6.0.0",
      pin: manifest.overrides?.["brace-expansion@>=5 <6"],
    },
  };
  for (const [line, { floor, max, pin }] of Object.entries(pins)) {
    assert.ok(
      typeof pin === "string" && pin.length > 0,
      `brace-expansion ${line} pin is missing — each minimatch generation needs its own compatible line`,
    );
    assert.ok(
      compareVersions(pin, floor) >= 0,
      `brace-expansion ${line} pin ${pin} is below the patched floor ${floor} (CVE-2026-69152)`,
    );
    // The upper bound is the actual safety property: a pin that crosses into the
    // next major is what makes minimatch 3 call an ESM namespace as a function.
    assert.ok(
      compareVersions(pin, max) < 0,
      `brace-expansion ${line} pin ${pin} crosses into ${max} — incompatible API for that minimatch generation`,
    );
  }
});

// Dependabot #196 (GHSA-g3hv-75wg-m249 / CVE-2026-118764): from 7.0.0 up to
// 11.0.1, a crafted pattern makes minimatch clone globParts entries in a loop
// and then compare every pair, at optimizationLevel 2, which every glob walk
// and every glob ignore list uses. 11.x is the only patched line, and it is a
// breaking major: Minimatch#set holds Matcher objects in place of RegExps, and
// makeRe(), Minimatch#regexp, AST, debug(), matchOne(), slashSplit() and
// levelTwoFileOptimize() are gone.
//
// glob needs its own move. glob 10 requires the installed minimatch and
// branches on `instanceof RegExp` over Minimatch#set (processor.js), so with
// minimatch 11 forced under it every walk returns [] without an error. glob 13
// and glob 14.0.0 to 14.0.2 inline an unpatched minimatch in their main entry
// (dist/*/index.min.js), so the installed copy never reaches them: forcing
// minimatch 11 under glob 13 clears the lockfile and leaves the vulnerable code
// running. glob 14.0.3 is the first glob whose inlined minimatch has the 11.0.1
// fix.
//
// So the fix is two range-keyed overrides: consumers of minimatch 7-10 move to
// 11, and consumers of glob 10-13 move to glob 14.0.3 or later. The minimatch
// 3, 5 and 6 copies (firebase-tools, readdir-glob 1, superstatic) are outside
// the advisory and keep their own APIs. glob 7 left with Dependabot #255: the
// exceljs@4.4.0 override moves exceljs's glob to 14.0.7, the only glob left in
// the lock.

// Node's lookup over lockfile paths: the package's own node_modules, then each
// ancestor's, then the root.
function resolveLockDependency(fromPath, dependency) {
  let base = fromPath;
  for (;;) {
    const candidate = base
      ? `${base}/node_modules/${dependency}`
      : `node_modules/${dependency}`;
    const meta = lock.packages?.[candidate];
    if (meta) return { path: candidate, version: meta.version };
    if (!base) return null;
    const at = base.lastIndexOf("/node_modules/");
    base = at === -1 ? "" : base.slice(0, at);
  }
}

// Only the shapes the minimatch and glob consumers declare today: a caret, and
// (since @stryker-mutator/core 10.1.1, #6454) a tilde, which admits patch
// releases only. Any other shape fails loudly, so the audit below is re-read,
// not passed.
function caretRangeAdmits(version, range) {
  const match = /^([\^~])([1-9]\d*)\.(\d+)\.(\d+)$/.exec(range);
  assert.ok(
    match,
    `unsupported range ${JSON.stringify(range)}: widen caretRangeAdmits deliberately`,
  );
  const [, operator, major, minor] = match;
  const [installedMajor, installedMinor] = parseVersion(version);
  return (
    installedMajor === Number(major) &&
    (operator === "^" || installedMinor === Number(minor)) &&
    compareVersions(version, match.slice(2).join(".")) >= 0
  );
}

test("caretRangeAdmits > given each supported shape > then it follows npm semver", () => {
  assert.equal(caretRangeAdmits("11.0.3", "^11.0.2"), true);
  assert.equal(caretRangeAdmits("11.0.3", "^11.0.5"), false);
  assert.equal(caretRangeAdmits("11.0.3", "^10.2.2"), false);
  assert.equal(caretRangeAdmits("10.2.6", "^10.2.2"), true);
  assert.equal(caretRangeAdmits("3.1.5", "^3.1.1"), true);
  // A tilde admits patch releases only (@stryker-mutator/core declares ~10.2.4).
  assert.equal(caretRangeAdmits("10.2.6", "~10.2.4"), true);
  assert.equal(caretRangeAdmits("10.2.4", "~10.2.4"), true);
  assert.equal(caretRangeAdmits("10.2.3", "~10.2.4"), false);
  assert.equal(caretRangeAdmits("10.3.0", "~10.2.4"), false);
  assert.equal(caretRangeAdmits("11.0.3", "~10.2.4"), false);
  for (const unsupported of ["~0.2.7", ">=10 <12", "10.2.6", "^0.2.7", "*"]) {
    assert.throws(
      () => caretRangeAdmits("10.2.6", unsupported),
      /unsupported range/,
    );
  }
});

test("lockfile > minimatch > no copy in the vulnerable >= 7.0.0 < 11.0.1 range (Dependabot #196)", () => {
  const vulnerable = lockEntriesFor("minimatch").filter(
    ({ version }) =>
      compareVersions(version, "7.0.0") >= 0 &&
      compareVersions(version, "11.0.1") < 0,
  );
  assert.deepEqual(
    vulnerable,
    [],
    "minimatch 7.0.0 to 11.0.0 lets a crafted pattern grow globParts and burn CPU (GHSA-g3hv-75wg-m249). Keep the minimatch@>=7 <11.0.1 and glob@>=10 <14 overrides and regenerate package-lock.json (Dependabot #196)",
  );
});

// Trivy filesystem scan, 2 Dec 2026: CVE-2026-140008 (quadratic compile time
// for long wildcard patterns) is fixed in 11.0.7. Main's root copy was 11.0.3,
// so "DevSecOps / Release readiness" was red on main and on every PR. Two
// MEDIUM advisories from the same day cover every version up to 11.0.7 and are
// fixed in 11.0.8: CVE-2026-140006 (escape() output that matches more or less
// than its input) and CVE-2026-140007 (a global pattern cache that keeps large
// expansions). So the floor is 11.0.8, and the override pins 11.0.9, the
// version eslint already resolves in this tree.
//
// Not covered by this test: glob 14.0.3 inlines its own minimatch in
// dist/*/index.min.js with the merge key from before the 11.0.7 fix, so
// CVE-2026-140008 stays open inside glob. glob 14.0.7 and 15.0.0 carry the same
// code (checked 3 Dec 2026). Trivy and Dependabot read only the lockfile entry,
// so neither reports it. No app source imports glob or minimatch; their
// patterns come from tools and config. Move the glob@>=10 <14 override once a
// glob release ships the fix.
test("lockfile > minimatch > no 11.x copy below 11.0.8 (CVE-2026-140006 to CVE-2026-140008)", () => {
  const vulnerable = lockEntriesFor("minimatch").filter(
    ({ version }) =>
      compareVersions(version, "11.0.0") >= 0 &&
      compareVersions(version, "11.0.8") < 0,
  );
  assert.deepEqual(
    vulnerable,
    [],
    "minimatch 11.0.0 to 11.0.6 compiles a long wildcard pattern in quadratic time (CVE-2026-140008), and 11.0.7 and earlier still carry CVE-2026-140006 and CVE-2026-140007 (MEDIUM). Keep the minimatch@>=7 <11.0.1 override on 11.0.8 or later and the root lock entry with it",
  );
});

function isBelowStableRelease(version, floor) {
  const cmp = compareVersions(version, floor);
  if (cmp !== 0) return cmp < 0;
  // Semver prereleases (e.g. 0.8.3-rc.1) sort below the stable release 0.8.3.
  return /-/.test(String(version ?? "").split("+")[0]);
}

// Trivy's DB of 2 Dec 2026 added five websocket-driver advisories (one
// CRITICAL) and one ws advisory, which failed DevSecOps trivy-fs on main. Its
// DB of 3 Dec added CVE-2026-140000 (0.8.2), and 4 Dec added CVE-2026-144302
// and CVE-2026-144303 (0.8.3). websocket-driver reaches the tree through
// @firebase/database > faye-websocket 0.11.4; ws through Metro, React Native,
// react-devtools-core, ethers (exact 8.21.0) and the Expo CLI.
test("lockfile > websocket-driver > no copy (including aliases or prereleases) below 0.8.3 (CVE-2026-140000..140005, CVE-2026-144302..144303)", () => {
  assert.equal(isBelowStableRelease("0.8.3-rc.1", "0.8.3"), true);
  assert.equal(isBelowStableRelease("0.8.3", "0.8.3"), false);
  const copies = Object.entries(lock.packages ?? {})
    .filter(
      ([path, meta]) =>
        meta?.name === "websocket-driver" ||
        path === "node_modules/websocket-driver" ||
        path.endsWith("/node_modules/websocket-driver"),
    )
    .map(([path, meta]) => ({ path, version: meta.version }));
  const vulnerable = copies.filter(({ version }) =>
    isBelowStableRelease(version, "0.8.3"),
  );
  assert.deepEqual(
    vulnerable,
    [],
    "websocket-driver before stable 0.8.3 carries CVE-2026-140000..140005 and CVE-2026-144302..144303. Keep the websocket-driver override on 0.8.3 or later",
  );
});

test("lockfile > ws > no 7.x copy below 7.5.14 and no 8.x copy below 8.23.0 (CVE-2026-140009)", () => {
  const vulnerable = lockEntriesFor("ws").filter(
    ({ version }) =>
      (compareVersions(version, "7.0.0") >= 0 &&
        compareVersions(version, "7.5.14") < 0) ||
      (compareVersions(version, "8.0.0") >= 0 &&
        compareVersions(version, "8.23.0") < 0),
  );
  assert.deepEqual(
    vulnerable,
    [],
    "ws 7.x before 7.5.14 and 8.x before 8.23.0 answer every ping without a bound, so a peer can exhaust memory (CVE-2026-140009). Keep the ws@>=7 <7.5.14 and ws@>=8 <8.23.0 overrides and every lock copy with them",
  );
});

// The lockfile cannot see inside a bundle, so the glob version is the proxy.
test("lockfile > glob > no copy in >= 10.0.0 < 14.0.3, which runs an unpatched minimatch (Dependabot #196)", () => {
  const vulnerable = lockEntriesFor("glob").filter(
    ({ version }) =>
      compareVersions(version, "10.0.0") >= 0 &&
      compareVersions(version, "14.0.3") < 0,
  );
  assert.deepEqual(
    vulnerable,
    [],
    "glob 10 loads minimatch 9 and glob 13 to 14.0.2 inline an unpatched minimatch in index.min.js, so a clean minimatch entry in the lockfile does not cover them. Keep the glob@>=10 <14 override on 14.0.3 or later (Dependabot #196)",
  );
});

// The silent failure this fix must never ship: an override that puts
// minimatch 11 under glob 10, where every glob walk then finds nothing.
test("lockfile > glob > every copy resolves a minimatch that its own manifest admits (Dependabot #196)", () => {
  const mismatched = lockEntriesFor("glob").flatMap(({ path, version }) => {
    const declared = lock.packages[path]?.dependencies?.minimatch;
    if (declared === undefined) return [];
    const resolved = resolveLockDependency(path, "minimatch");
    if (resolved && caretRangeAdmits(resolved.version, declared)) return [];
    return [
      {
        glob: `${path}@${version}`,
        declared,
        resolved: resolved?.version ?? "(none)",
      },
    ];
  });
  assert.deepEqual(
    mismatched,
    [],
    "a glob copy resolves a minimatch outside the range it declares. glob 10 reads Minimatch#set as RegExps, so under minimatch 11 it matches nothing and returns []. Move that glob to 14 with the glob@>=10 <14 override instead of forcing minimatch under it (Dependabot #196)",
  );
});

test("manifest > minimatch and glob > range-keyed overrides on the patched lines (Dependabot #196)", () => {
  for (const name of ["minimatch", "glob"]) {
    assert.equal(
      Object.hasOwn(manifest.overrides ?? {}, name),
      false,
      `a bare ${name} override forces one major onto every copy, so the minimatch 3, 5 and 6 and glob 7 consumers would load an API they were not written for; key the override by the range it replaces`,
    );
  }
  const minimatchPin = manifest.overrides?.["minimatch@>=7 <11.0.1"];
  assert.ok(
    typeof minimatchPin === "string" &&
      compareVersions(minimatchPin, "11.0.1") >= 0 &&
      compareVersions(minimatchPin, "12.0.0") < 0,
    `the minimatch@>=7 <11.0.1 override must pin 11.0.1 or later inside 11.x, got ${JSON.stringify(minimatchPin)} (GHSA-g3hv-75wg-m249)`,
  );
  const globPin = manifest.overrides?.["glob@>=10 <14"];
  assert.ok(
    typeof globPin === "string" &&
      compareVersions(globPin, "14.0.3") >= 0 &&
      compareVersions(globPin, "15.0.0") < 0,
    `the glob@>=10 <14 override must pin 14.0.3 or later inside 14.x, got ${JSON.stringify(globPin)}: 14.0.3 is the first glob whose inlined minimatch has the 11.0.1 fix, and it also has the GHSA-3g3m-2fjr-6pw4 fix (an aborted walk kept reading directories)`,
  );
});

// Every consumer that an override moves off its own declared minimatch or glob
// range, and why it still works there. Audited against the installed sources
// for Dependabot #196: none calls makeRe(), Minimatch#regexp, AST, debug(),
// matchOne(), slashSplit() or levelTwoFileOptimize(), or reads Minimatch#set.
// Each glob caller uses glob(), globSync()/sync() or globStream(); glob 10, 13
// and 14 export the same names, and relative ignore patterns match the same
// paths on POSIX. A new name here needs the same audit, not just an entry.
const MINIMATCH_GLOB_FORCED_AUDITED = {
  minimatch: {
    "readdir-glob":
      "new Minimatch(pattern, { dot, noglobstar, matchBase, nocase }) and match(). Only archiver 8's directory() and glob() reach it; the PDPA export appends buffers.",
    "@expo/fingerprint":
      "new Minimatch(path, { dot: true }), pattern, negate and match() for the ignore paths (build/utils/Path.js).",
    eslint:
      "new Minimatch(pattern, { dot: true }), pattern and match(path, partial) for the file patterns (lib/eslint/eslint-helpers.js).",
    "@eslint/config-array":
      "new Minimatch(pattern, { dot: true, flipNegate }) and match() for config files and ignores.",
    "@typescript-eslint/typescript-estree":
      "minimatch(path, pattern, { dot: true }) for allowDefaultProject, which no config here sets.",
    repomix:
      "minimatch(), braceExpand(), new Minimatch() and match(). Root dev tool.",
    "test-exclude":
      "minimatch(path, pattern, { dot: true }) in shouldInstrument().",
    "@swc/cli":
      "minimatch(filename, pattern) for --only and --ignore, which the api build does not pass.",
    "@stryker-mutator/core":
      "Declares ~10.2.4. new Minimatch(pattern).hasMagic() for --mutate (config/options-validator.js), minimatch(file, pattern, { dot }) (config/file-matcher.js), and new Minimatch(rule, { dot, flipNegate, nocase }) with match(path, partial) and negate for the ignore rules (fs/project-reader.js). Root dev tool for npm run mutation:changed (#6454).",
  },
  glob: {
    "@expo/cli":
      "glob(), sync() and globStream() with cwd, absolute, dot, nodir, follow, matchBase, maxDepth, signal and relative ignores. An aborted walk now stops instead of reading on.",
    "@expo/config":
      "sync('ios/**/*.xcodeproj' and 'android/**/*.gradle', { cwd, absolute }).",
    "@expo/config-plugins":
      "globSync() with cwd, absolute and relative ignores for the ios and android project files.",
    "@expo/fingerprint":
      "glob('**/.gitignore', { cwd, ignore: ['node_modules'], follow: false }).",
    "@expo/metro-config":
      "globSync('<workspace glob>/package.json', { cwd, absolute, ignore }) for the watch folders.",
    "expo-updates":
      "glob('**/.gitignore', { cwd, ignore: ['node_modules'], follow: false }).",
    "@sentry/bundler-plugins":
      "glob() in globFiles for the bundler plugins. @sentry/react-native loads only the babel-plugin entry, which does not import it.",
    "@jest/reporters":
      "glob.sync(group, { windowsPathsNoEscape }) for coverageThreshold glob keys.",
    "jest-config":
      "glob.sync(project, { windowsPathsNoEscape }) for projects entries.",
    "jest-runtime":
      "glob.sync(`${module}.*`, { windowsPathsNoEscape }) to list siblings in a module-not-found error.",
    rimraf:
      "rimraf 5 passes its glob option to glob() and globSync(). google-gax 5 and gaxios 7 declare rimraf but never require it.",
    "test-exclude":
      "glob() and glob.sync() with cwd, nodir, dot, posix and the relative excludes as ignore.",
    "firebase-tools":
      "glob() and sync() with cwd, dot, follow, nodir, posix, absolute, maxDepth and relative ignores. Dev only, for apps/admin deploy:firebase.",
    "archiver-utils":
      "file.js requires glob for file.expand(), which archiver 7, zip-stream 6 and compress-commons 6 never call. The exceljs 4.4.0 copies (archiver-utils 2.1.0 and 3.0.4, moved to glob 14 by the exceljs@4.4.0 override for Dependabot #255) sit under archiver 5.3.2, zip-stream 4.1.1 and compress-commons 4.1.2, which never call it either, and apps/api never imports exceljs.",
    exegesis:
      "glob.sync(pattern, { cwd }) in loadControllersSync(), which never runs: firebase-tools passes its controllers as objects.",
  },
};

test("lockfile > minimatch and glob > every consumer moved off its declared range was audited (Dependabot #196)", () => {
  const unaudited = [];
  for (const [path, meta] of Object.entries(lock.packages ?? {})) {
    if (meta?.link) continue;
    const at = path.lastIndexOf("node_modules/");
    const consumer =
      at === -1
        ? (meta?.name ?? (path || "(root)"))
        : path.slice(at + "node_modules/".length);
    const sections = ["dependencies", "optionalDependencies"];
    if (at === -1) sections.push("devDependencies");
    for (const dependency of Object.keys(MINIMATCH_GLOB_FORCED_AUDITED)) {
      for (const section of sections) {
        const declared = meta?.[section]?.[dependency];
        if (declared === undefined) continue;
        const resolved = resolveLockDependency(path, dependency);
        if (!resolved || caretRangeAdmits(resolved.version, declared)) continue;
        if (Object.hasOwn(MINIMATCH_GLOB_FORCED_AUDITED[dependency], consumer))
          continue;
        unaudited.push({
          consumer: path || "(root)",
          dependency,
          declared,
          resolved: resolved.version,
        });
      }
    }
  }
  assert.deepEqual(
    unaudited,
    [],
    "an override moved this package off the minimatch or glob range it declares, and nobody has read its source against minimatch 11 and glob 14. Check it for makeRe(), Minimatch#regexp, AST, debug(), matchOne(), slashSplit(), levelTwoFileOptimize(), reads of Minimatch#set, glob internals, a glob `root` option with absolute ignores, or the glob debug option, then record it in MINIMATCH_GLOB_FORCED_AUDITED with the reason (Dependabot #196)",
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
      exceljs: manifest.overrides?.["exceljs@4.4.0"]?.uuid,
      gaxios: manifest.overrides?.["gaxios@6.7.1"]?.uuid,
    },
    {
      exceljs: "11.1.1",
      gaxios: "11.1.1",
    },
  );
});

// Dependabot #261 (CVE-2026-59972 / GHSA-2756-j7rr-9464): unzipper 0.12.4 and
// below is vulnerable to Zip Slip arbitrary file write via sibling-prefix path
// validation bypass. The advisory first named 0.12.4 as the fix; its revision of
// 11 Dec 2026 widened the affected range to <= 0.12.4 and moved the fix to
// 0.12.5. Scope the 0.12.5 override cleanly to exceljs@4.4.0.
test("lockfile > unzipper > every copy is >= 0.12.5 and exceljs override pins 0.12.5 (Dependabot #261, CVE-2026-59972)", () => {
  const stale = lockEntriesFor("unzipper").filter(
    ({ version }) => compareVersions(version, "0.12.5") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "unzipper 0.12.4 and below is vulnerable to CVE-2026-59972 (GHSA-2756-j7rr-9464)",
  );
  assert.equal(manifest.overrides?.["exceljs@4.4.0"]?.unzipper, "0.12.5");
});

// Dependabot #267 (GHSA-c5cf-gf4q-92vj): the MongoDB Node.js driver from 6.7.0
// up to 7.9.0 lets an OIDC ENVIRONMENT setting bypass ALLOWED_HOSTS and leak
// human-callback bearer tokens. mongoose 9.12.3 declares mongodb ~7.8, so it
// kept its own nested 7.8.0 while the api already used 7.9.1. The
// mongoose@9.12.3 override moves mongoose onto that same 7.9.1 copy.
test("lockfile > mongodb > every copy is >= 7.9.0 and the mongoose override pins 7.9.1 (Dependabot #267, GHSA-c5cf-gf4q-92vj)", () => {
  const stale = lockEntriesFor("mongodb").filter(({ version }) =>
    isBelowStableRelease(version, "7.9.0"),
  );
  assert.deepEqual(
    stale,
    [],
    "mongodb below 7.9.0 (GHSA-c5cf-gf4q-92vj, OIDC ENVIRONMENT confusion). Keep the mongoose@9.12.3 override and regenerate package-lock.json (see Dependabot #267)",
  );
  assert.equal(manifest.overrides?.["mongoose@9.12.3"]?.mongodb, "7.9.1");
  // A 7.9.0 prerelease still carries the flaw; the floor must reject it.
  assert.equal(isBelowStableRelease("7.9.0-rc.1", "7.9.0"), true);
  assert.equal(isBelowStableRelease("7.9.1", "7.9.0"), false);
});

// Dependabot #264/#265/#266 (GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942,
// GHSA-9j36-46c5-8qff): css-what below 8.1.0. css-select 5 and svgo 3 still
// declare ^6.1.0, so only the css-what@<8.1.0 override keeps 8.1.0 in the tree.
test("lockfile > css-what > every copy is >= 8.1.0 (Dependabot #264/#265/#266)", () => {
  const stale = lockEntriesFor("css-what").filter(
    ({ version }) => compareVersions(version, "8.1.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "css-what below 8.1.0 (GHSA-4x64-245j-54h4, GHSA-2xp8-p559-r942, GHSA-9j36-46c5-8qff). Keep the css-what@<8.1.0 override: css-select 5 and svgo 3 still declare ^6.1.0",
  );
});

// Dependabot #262/#263 (GHSA-vr58-973w-rrxh, GHSA-85hq-9rm8-3w8q): protobufjs
// below 7.6.6, and 8.x below 8.8.0. Every parent's range admits 7.6.6, so no
// override is needed. The check covers both advisory ranges, not only 7.x, so
// an older major or a nested 8.x copy cannot slip past it.
test("lockfile > protobufjs > no copy in the advisory ranges (Dependabot #262/#263)", () => {
  const stale = lockEntriesFor("protobufjs").filter(
    ({ version }) =>
      compareVersions(version, "7.6.6") < 0 ||
      (compareVersions(version, "8.0.0") >= 0 &&
        compareVersions(version, "8.8.0") < 0),
  );
  assert.deepEqual(
    stale,
    [],
    "protobufjs below 7.6.6, or 8.x below 8.8.0 (GHSA-vr58-973w-rrxh, GHSA-85hq-9rm8-3w8q). Every parent range admits 7.6.6: refresh the lock entry",
  );
});

// Dependabot #255 (GHSA-c6wh-w8c3-cv3g): glob at or below 14.0.5. exceljs 4.4.0
// brought glob 7.2.3 through archiver-utils; its override now pins glob 14.0.7.
test("lockfile > glob > every copy is >= 14.0.6 (Dependabot #255)", () => {
  const stale = lockEntriesFor("glob").filter(
    ({ version }) => compareVersions(version, "14.0.6") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "glob at or below 14.0.5 (GHSA-c6wh-w8c3-cv3g). Keep glob@>=10 <14 and the exceljs@4.4.0 glob pin",
  );
});

// Dependabot #228 (GHSA-6jpm-p5cq-9q44): terser below 4.8.2, and 5.x below
// 5.51.3. @node-minify/terser 10.5.0 pins 5.46.0 exactly (see
// OVERRIDE_EXPLAINED). Both advisory ranges are checked, so a nested 4.x copy
// cannot slip past it.
test("lockfile > terser > no copy in the advisory ranges (Dependabot #228)", () => {
  const stale = lockEntriesFor("terser").filter(
    ({ version }) =>
      compareVersions(version, "4.8.2") < 0 ||
      (compareVersions(version, "5.0.0") >= 0 &&
        compareVersions(version, "5.51.3") < 0),
  );
  assert.deepEqual(
    stale,
    [],
    "terser below 4.8.2, or 5.x below 5.51.3 (GHSA-6jpm-p5cq-9q44). Keep the @node-minify/terser@10.5.0 override",
  );
});

// Dependabot #190 (GHSA-rmxm-3fg6-px4f): serveStatic decoded the request path a
// second time before 2.1.3. The SDK loads this package only for its HTTP
// transport and both MCP servers here use stdio, but the pin still moves. The
// override is checked as a floor, not a literal, for the reason given in the
// brace-expansion test above.
test("lockfile > @hono/node-server > MCP HTTP transport is on all published security fixes (Dependabot #190, #210/#211)", () => {
  const stale = lockEntriesFor("@hono/node-server").filter(
    ({ version }) => compareVersions(version, "2.1.6") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "@hono/node-server below 2.1.6 (GHSA-jpvv-r467-5p4w / GHSA-qv5m-9pm6-hqp3): raise the root override and regenerate package-lock.json",
  );
  const pin = manifest.overrides?.["@hono/node-server"];
  assert.ok(
    typeof pin === "string" &&
      compareVersions(pin, "2.1.6") >= 0 &&
      compareVersions(pin, "3.0.0") < 0,
    `root @hono/node-server override must stay on the 2.x line at 2.1.6 or above, found ${JSON.stringify(pin)}`,
  );
});

test("lockfile > cross-spawn > no 7.x copy below 7.1.0 (Dependabot #219, GHSA-ghv9-86vm-4v8m)", () => {
  const stale = lockEntriesFor("cross-spawn").filter(
    ({ version }) =>
      compareVersions(version, "7.0.0") >= 0 &&
      compareVersions(version, "7.1.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "cross-spawn 7.x below 7.1.0 (GHSA-ghv9-86vm-4v8m): regenerate package-lock.json so every copy resolves to a patched release",
  );
});

// Dependabot #183-#186: fast-uri ships three API lines, each patched on its own
// (2.4.8 / 3.1.9 / 4.2.3). The root override pins the 3.x copy that ajv uses.
test("lockfile > fast-uri > every copy is on its patched line (Dependabot #183-#186)", () => {
  const floors = { 2: "2.4.8", 3: "3.1.9", 4: "4.2.3" };
  const stale = lockEntriesFor("fast-uri").filter(({ version }) => {
    const floor = floors[parseVersion(version)[0]];
    return floor === undefined || compareVersions(version, floor) < 0;
  });
  assert.deepEqual(
    stale,
    [],
    "fast-uri below its patched line (2.4.8 / 3.1.9 / 4.2.3): raise the root override and regenerate package-lock.json",
  );
});

// Dependabot #178/#179/#187/#191: happy-dom is the vitest DOM. 21.0.0 turned CSS
// and iframe loading off by default (GHSA-c8p4-j97h-3vg8, SSRF) and 21.0.4 fixed
// the ESM compiler injection (GHSA-834v-8h66-3h79). Dependabot reads each
// workspace manifest as well as the lockfile, so the declared ranges carry the
// floor too.
test("lockfile > happy-dom > every copy and every declared range is >= 21.0.4 (Dependabot #178/#179/#187/#191)", () => {
  const stale = lockEntriesFor("happy-dom").filter(
    ({ version }) => compareVersions(version, "21.0.4") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "happy-dom below 21.0.4 (GHSA-834v-8h66-3h79 / GHSA-c8p4-j97h-3vg8): raise the declared ranges and regenerate package-lock.json",
  );
  for (const path of [
    "package.json",
    "apps/admin/package.json",
    "apps/app/package.json",
  ]) {
    const range = JSON.parse(readFileSync(resolve(repoRoot, path), "utf8"))
      .devDependencies?.["happy-dom"];
    assert.ok(
      typeof range === "string" &&
        compareVersions(range.replace(/^[\^~]/, ""), "21.0.4") >= 0,
      `${path} declares happy-dom ${JSON.stringify(range)}; its floor must be 21.0.4 or higher`,
    );
  }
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
    requiredBy: "node_modules/@node-minify/terser",
    dependency: "terser",
    wants: "5.46.0",
    reason:
      "@node-minify/terser 10.5.0 (dev-only, from @opennextjs/aws for the apps/admin OpenNext build) pins terser to exactly 5.46.0, inside GHSA-6jpm-p5cq-9q44 (Dependabot #228). The @node-minify/terser@10.5.0 override moves it to the hoisted 5.51.4. The OpenNext Cloudflare build imports the minifier statically, so terser loads on every build; OpenNext calls it only behind its minify option, which apps/admin/open-next.config.ts does not set.",
  },
  {
    requiredBy: "apps/admin/node_modules/next",
    dependency: "postcss",
    wants: "8.5.23",
    reason:
      "next 16.4.2 pins postcss to exactly 8.5.23, below the patched override floor. The root override forces ^8.5.24 so admin dedupes onto the patched copies already in the tree. Deleting the override lets that exact pin return, and the 8.5.10 floor above would still stay green.",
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
    wants: "5.5.0",
    reason:
      "@nestjs/swagger 12.1.0 pins js-yaml to exactly 5.5.0. The root override keeps the 5.x line on ^5.4.3 so a regeneration cannot drop below the Dependabot #68 floor (5.2.1 flow-collection exponential parse) or the 5.4.1 GHSA floor. Deleting the override lets swagger's exact pin drive the tree.",
  },
  {
    requiredBy: "node_modules/@nestjs/platform-express",
    dependency: "multer",
    wants: "2.4.0",
    reason:
      "@nestjs/platform-express 12.1.3 pins multer to exactly 2.4.0. The root override moves the hoisted copy to 2.5.0, the fix for CVE-2026-113872 (its waiver is retired with the body-parser 2.4.0 and multer 2.5.0 exception). Nest's FileInterceptor loads the hoisted copy, so the override must apply to it. Deleting the override lets the exact pin pull that copy back to 2.4.0.",
  },
  {
    requiredBy: "node_modules/typed-rest-client",
    dependency: "qs",
    wants: "6.15.1",
    reason:
      "typed-rest-client 2.3.1 (from @stryker-mutator/core, dev only, #6454) pins qs to exactly 6.15.1, below the 6.16.0 floor above (CVE-2026-82562, CVE-2026-82417). The root qs override moves it to the hoisted 6.16.1, same major, and it calls only qs.stringify (Util.js). Stryker reaches it only from the dashboard reporter and `stryker init`, which mutation:changed does not use.",
  },
  {
    requiredBy: "node_modules/ethers",
    dependency: "ws",
    wants: "8.21.0",
    reason:
      "ethers 6.17.0 (apps/api, the MiniPay sign-in and the withdrawal chain calls) pins ws to exactly 8.21.0, below the 8.23.0 fix for CVE-2026-140009 (unbounded automatic pong replies). The ws@>=8 <8.23.0 override moves it to the hoisted 8.23.0, same major. The API reaches chains over HTTP JSON-RPC and opens no WebSocketProvider, so ws loads but never connects. Deleting the override lets the exact pin pull 8.21.0 back and trivy-fs fails again.",
  },
  {
    requiredBy: "node_modules/miniflare",
    dependency: "ws",
    wants: "8.21.0",
    reason:
      "miniflare 5.20261104.0-beta (dev-only from wrangler@4.158.0 for local OpenNext preview in apps/admin, never deployed to Cloudflare Workers) pins ws to exactly 8.21.0, below the 8.23.0 fix for CVE-2026-140009. The root ws@>=8 <8.23.0 override moves it to the hoisted 8.23.0 copy, same major.",
  },
  {
    requiredBy: "node_modules/miniflare",
    dependency: "undici",
    wants: "7.30.1",
    reason:
      "miniflare 5.20261104.0-beta (dev-only from wrangler@4.158.0 for local OpenNext preview in apps/admin, never bundled into deployed Workers) pins undici to exactly 7.30.1. The root undici@^6.29.1 override moves it to the hoisted 6.29.1 copy; local wrangler dev --local runs cleanly against it.",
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
test("lockfile > undici > every copy is >= 6.28.0 (Dependabot #82/#83/#84)", () => {
  const stale = lockEntriesFor("undici").filter(
    ({ version }) => compareVersions(version, "6.28.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "undici below 6.28.0 — CVE-2026-16728 (retry-interceptor response desync), CVE-2026-16729 (cookie attribute injection) and CVE-2026-15157 (CRLF via blob type). Raise the floor in the root overrides block; a caret that already admits the fix will NOT move it",
  );
});

// Trivy 2026-10-25: undici 6.29.0 crashes on an unhandled stream error from
// excessive content. 6.29.1 cleared min-release-age=7 on 2026-10-22.
test("lockfile > undici > every copy is >= 6.29.1 (CVE-2026-109869)", () => {
  const stale = lockEntriesFor("undici").filter(
    ({ version }) => compareVersions(version, "6.29.1") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "undici below 6.29.1 — CVE-2026-109869 (denial of service via unhandled stream error on excessive content). Raise the floor in the root overrides block",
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

test("lockfile > multer > every copy is >= 2.5.0 (CVE-2026-77078 / CVE-2026-82333 / GHSA-q7qp-rjg7-q26m)", () => {
  const stale = lockEntriesFor("multer").filter(
    ({ version }) => compareVersions(version, "2.5.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "multer below 2.5.0: CVE-2026-77078 (RangeError DoS via crafted field names), CVE-2026-82333 (sparse-array CPU DoS) and GHSA-q7qp-rjg7-q26m. Nest FileInterceptor loads the hoisted copy, so a nested 2.5.0 under apps/api is not enough; force a root override and regenerate",
  );
});

// body-parser has two release lines in this tree. The GHSA-27r3-jxmh-p828 fix
// lands in 2.4.0 for the root Express 5 copy and in 1.20.9 for the dev copies
// under firebase-tools and exegesis (Dependabot #182), so each line has its own
// floor below.
test("lockfile > body-parser > no 2.x copy below 2.4.0 (GHSA-27r3-jxmh-p828)", () => {
  const stale = lockEntriesFor("body-parser").filter(
    ({ version }) =>
      version?.startsWith("2.") && compareVersions(version, "2.4.0") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "body-parser 2.x below 2.4.0 (GHSA-27r3-jxmh-p828). Restore the 2.4.0 pin on the root copy and regenerate package-lock.json",
  );
});

test("lockfile > body-parser > no 1.x copy below 1.20.9 (Dependabot #182, GHSA-27r3-jxmh-p828)", () => {
  const stale = lockEntriesFor("body-parser").filter(
    ({ version }) =>
      version?.startsWith("1.") && compareVersions(version, "1.20.9") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "body-parser 1.x below 1.20.9 (GHSA-27r3-jxmh-p828). The firebase-tools and exegesis ranges already admit 1.20.9: run npm update body-parser --package-lock-only",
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

test("lockfile > vite > every 8.x copy is >= 8.1.6 (CVE-2026-112942)", () => {
  const stale = lockEntriesFor("vite").filter(
    ({ version }) =>
      compareVersions(version, "8.0.0") >= 0 &&
      compareVersions(version, "8.1.6") < 0,
  );
  assert.deepEqual(
    stale,
    [],
    "vite 8.x below 8.1.6 — CVE-2026-112942 (launch-editor command injection via file path validation). It arrives through vitest and @vitejs/plugin-react, lands in the API image's node_modules, and fails the Images Trivy HIGH gate on every preview push. Keep the root override at >= 8.1.6 and regenerate package-lock.json",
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
// Blast radius: `gogocash-admin`'s `lint:ci` runs `lint:redesign-guards`, whose
// rules (apps/admin/scripts/redesign-guards.mjs) parse TSX with
// @typescript-eslint/parser, and three admin tests parse with it too
// (src/lib/redesignPortalsGate.test.ts, src/redesign/iconSweep.guard.test.ts,
// src/redesign/ui/refusal.test.ts). So "cleaning up" the alias to a plain
// `"typescript": "^7"` takes down `npm run check`. None of them is type-aware:
// merely importing the parser is enough to throw. (Until #7420 the parser also
// fed admin's ESLint pass, `lint:react-contract`, which moved to oxlint.)
// `gogocash-api`'s `lint:ci` is oxlint + prettier and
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
  assert.ok(
    comparators.length > 0,
    `empty peer range ${JSON.stringify(range)}`,
  );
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
    .filter(
      ([, meta]) => typeof meta?.peerDependencies?.typescript === "string",
    )
    .map(([path, meta]) => ({
      path,
      range: meta.peerDependencies.typescript,
    }));
}

test("manifest > typescript > the root alias pair stays intact", () => {
  assert.match(
    manifest.devDependencies?.typescript ?? "",
    /^npm:@typescript\/typescript6@/,
    "root `typescript` must stay on the @typescript/typescript6 alias — root-hoisted @typescript-eslint resolves `typescript` here and throws `typescript-eslint does not support TS 7.0.` on the native port, breaking gogocash-admin's lint:redesign-guards and the admin tests that parse with it",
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
    "the root `typescript` alias no longer satisfies a root-hoisted @typescript-eslint peer range — gogocash-admin's lint:redesign-guards will fail as soon as it imports @typescript-eslint/parser",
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

// THE API IMAGE MUST NOT CARRY STRYKER, AND MUST NOT LOSE A PRODUCTION PACKAGE
// (#6454). apps/api/Dockerfile installs with --include=dev and copies the whole
// node_modules into the runtime image, which Trivy scans before every promote.
// Its build stage therefore deletes the folders that only the Stryker
// devDependencies need. That list is checked here, against this lockfile, on
// every pull request and every push (the repo-wide job and the pre-push gate run
// this file with no path filter). Both directions matter:
//   - a Stryker bump that adds a package and leaves it out of the list ships it;
//   - a production dependency that comes to need one of the listed folders
//     (an API package that requires `tunnel`, `underscore` or `tree-kill`, say)
//     would be deleted from the image, and gogocash-api would die on boot with
//     MODULE_NOT_FOUND. That change touches only apps/api/package.json and the
//     lockfile, so the check has to live in a file that always runs.
// After either kind of change, set the Dockerfile's `RUN rm -rf` list to what
// the first test expects.

const STRYKER_DEV_ROOTS = [
  "@stryker-mutator/core",
  "@stryker-mutator/jest-runner",
];

// Every lockfile path reachable from the starting paths through dependencies,
// optionalDependencies and peerDependencies (and devDependencies of the root
// and of each workspace).
function reachableLockPaths(starts, { skipRootDeps = new Set() } = {}) {
  const packages = lock.packages ?? {};
  const seen = new Set();
  const queue = [...starts];
  while (queue.length > 0) {
    let current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    let meta = packages[current];
    if (meta?.link) {
      current = meta.resolved;
      meta = packages[current];
      seen.add(current);
    }
    if (!meta) continue;
    const isProject =
      !current.startsWith("node_modules/") &&
      !current.includes("/node_modules/");
    const names = new Set([
      ...Object.keys(meta.dependencies ?? {}),
      ...Object.keys(meta.optionalDependencies ?? {}),
      ...Object.keys(meta.peerDependencies ?? {}),
      ...(isProject ? Object.keys(meta.devDependencies ?? {}) : []),
    ]);
    for (const name of names) {
      if (current === "" && skipRootDeps.has(name)) continue;
      const resolved = resolveLockDependency(current, name);
      if (resolved && !seen.has(resolved.path)) queue.push(resolved.path);
    }
  }
  return seen;
}

// The node_modules folders that hold only what Stryker needs, as the Dockerfile
// names them: a scope whose every top-level package is Stryker's is one folder.
function strykerOnlyFolders() {
  const packages = lock.packages ?? {};
  const projects = Object.keys(packages).filter(
    (key) =>
      !key.startsWith("node_modules/") && !key.includes("/node_modules/"),
  );
  const everythingElse = reachableLockPaths(projects, {
    skipRootDeps: new Set(STRYKER_DEV_ROOTS),
  });
  const stryker = reachableLockPaths(
    STRYKER_DEV_ROOTS.map((name) => `node_modules/${name}`),
  );
  const only = [...stryker].filter((key) => !everythingElse.has(key));
  assert.deepEqual(
    only.filter((key) => !key.startsWith("node_modules/")),
    [],
    "a Stryker-only package outside the root node_modules: the Dockerfile prune only covers /app/node_modules",
  );
  const folderOf = (key) => /^node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(key)[1];
  const folders = new Set(only.map(folderOf));
  // A nested package goes with its folder, so a folder that also holds something
  // the rest of the tree needs must not be deleted.
  for (const key of stryker) {
    if (everythingElse.has(key)) {
      assert.ok(
        !folders.has(folderOf(key)),
        `${key} is needed outside Stryker but sits in a folder the prune deletes`,
      );
    }
  }
  const scopes = new Map();
  for (const key of Object.keys(packages)) {
    const match = /^node_modules\/(@[^/]+)\/[^/]+$/.exec(key);
    if (!match) continue;
    scopes.set(match[1], [...(scopes.get(match[1]) ?? []), folderOf(key)]);
  }
  const result = new Set();
  for (const folder of folders) {
    const scope = folder.startsWith("@") ? folder.split("/")[0] : null;
    if (scope && scopes.get(scope).every((name) => folders.has(name)))
      result.add(scope);
    else result.add(folder);
  }
  return [...result].sort();
}

function apiDockerfile() {
  return readFileSync(resolve(repoRoot, "apps/api/Dockerfile"), "utf8");
}

// Where the api build runs: the line that starts with the build's RUN, so a
// comment or another line that only mentions the command does not count. search
// gives -1 for a line that is gone, and every prune index is greater than -1, so
// an "after the build" check would pass with no build to come after (#7420).
function apiBuildLineIndex(dockerfile) {
  const build = dockerfile.search(
    /^RUN npm run build -w gogocash-api(?=\s|$)/m,
  );
  assert.ok(
    build >= 0,
    "apps/api/Dockerfile has no RUN npm run build -w gogocash-api line",
  );
  return build;
}

// The folders the Dockerfile's Stryker prune deletes.
function strykerPruneInDockerfile() {
  const run = apiDockerfile()
    .replace(/\\\n/g, " ")
    .split("\n")
    .find(
      (line) =>
        /^RUN rm -rf /.test(line) &&
        line.includes("/app/node_modules/@stryker-mutator"),
    );
  assert.ok(
    run,
    "apps/api/Dockerfile has no RUN rm -rf line for @stryker-mutator",
  );
  return [...run.matchAll(/\/app\/node_modules\/(\S+)/g)]
    .map((match) => match[1])
    .sort();
}

test("Dockerfile > api > the build stage deletes exactly the folders only Stryker needs (#6454)", () => {
  const expected = strykerOnlyFolders();
  assert.ok(
    expected.includes("@stryker-mutator"),
    "the walk must reach the Stryker packages",
  );
  assert.ok(expected.length > 10, "the walk must find the Stryker subtree");
  assert.deepEqual(
    strykerPruneInDockerfile(),
    expected,
    "apps/api/Dockerfile deletes a folder that something other than Stryker needs (production would lose it), or misses one that only Stryker needs (the image would ship it). Set the RUN rm -rf list to the expected value",
  );
});

test("Dockerfile > api > the Stryker prune runs in the build stage, after the build (#6454)", () => {
  // A runtime-stage delete is a whiteout, which Railway drops (#3872); the build
  // stage is pruned before `COPY --from=build /app/node_modules`.
  const dockerfile = apiDockerfile();
  const prune = dockerfile.indexOf("/app/node_modules/@stryker-mutator");
  assert.ok(prune > apiBuildLineIndex(dockerfile), "after the build");
  assert.ok(prune < dockerfile.indexOf("# ── Stage 2"), "in the build stage");
});

// oxlint-tsgolint (#7420) runs the type-aware rules of the api's lint:ci. Its
// platform packages are Go binaries, which Trivy scans in the api image, so the
// build stage deletes them after the build. Every copy in this lockfile must sit
// in a folder that the prune deletes (a copy npm nests anywhere else would ship),
// and must stay dev-only: a copy that a package the api runs comes to need would
// be deleted, and gogocash-api would die on boot with MODULE_NOT_FOUND.
test("Dockerfile > api > the build stage deletes every oxlint-tsgolint copy, after the build (#7420)", () => {
  const copies = Object.keys(lock.packages ?? {}).filter((key) =>
    /(?:^|\/)node_modules\/(?:oxlint-tsgolint|@oxlint-tsgolint\/[^/]+)$/.test(
      key,
    ),
  );
  assert.ok(
    copies.includes("node_modules/oxlint-tsgolint"),
    "the lockfile must hold oxlint-tsgolint",
  );
  assert.ok(
    copies.includes("node_modules/@oxlint-tsgolint/linux-x64"),
    "and the platform package the image installs",
  );
  const dockerfile = apiDockerfile();
  const run = dockerfile
    .replace(/\\\n/g, " ")
    .split("\n")
    .find(
      (line) =>
        /^RUN rm -rf /.test(line) &&
        line.includes("/app/node_modules/oxlint-tsgolint"),
    );
  assert.ok(
    run,
    "apps/api/Dockerfile has no RUN rm -rf line for oxlint-tsgolint",
  );
  const folders = [...run.matchAll(/\/app\/(\S+)/g)].map((match) => match[1]);
  for (const key of copies) {
    assert.ok(
      folders.some((folder) => key === folder || key.startsWith(`${folder}/`)),
      `${key} sits in no folder the prune deletes, so the api image would ship it`,
    );
    assert.equal(
      lock.packages[key].dev,
      true,
      `${key} is no longer dev-only, so the prune would delete a package the api needs`,
    );
  }
  const prune = dockerfile.search(
    /^RUN rm -rf \/app\/node_modules\/oxlint-tsgolint /m,
  );
  assert.ok(prune > apiBuildLineIndex(dockerfile), "after the build");
  assert.ok(prune < dockerfile.indexOf("# ── Stage 2"), "in the build stage");
});

// THE SQUAWK TOOL FOLDER (#6408 Part 4). squawk-cli, the Postgres migration
// linter, installs into tools/squawk from that folder's own package.json,
// package-lock.json and .npmrc, never from the root lockfile: apps/api/Dockerfile
// runs a root `npm ci --include=dev` and copies the whole node_modules into the
// runtime image, so a root devDependency would ship the Squawk binary in the api
// image. Only scripts/lint-postgres-migrations.mjs installs the folder (`npm ci`
// from its lockfile, install scripts off) with the root packageManager's npm,
// and CI runs that script. The binary is inside each platform package's npm
// tarball, so the lockfile's sha512 integrity covers it; nothing is downloaded
// at install. The three tests below hold each of those rules.

function squawkTool() {
  const dir = resolve(repoRoot, "tools/squawk");
  return {
    manifest: JSON.parse(readFileSync(resolve(dir, "package.json"), "utf8")),
    lock: JSON.parse(readFileSync(resolve(dir, "package-lock.json"), "utf8")),
    npmrc: readFileSync(resolve(dir, ".npmrc"), "utf8"),
  };
}

const SQUAWK_PLATFORM_PACKAGES = [
  "@squawk-cli/darwin-arm64",
  "@squawk-cli/darwin-x64",
  "@squawk-cli/linux-arm64",
  "@squawk-cli/linux-arm64-musl",
  "@squawk-cli/linux-x64",
  "@squawk-cli/linux-x64-musl",
  "@squawk-cli/win32-x64",
];

test("npm policy > the Squawk tool folder follows the root npm policy (#6408 Part 4)", async () => {
  const tool = squawkTool();
  assert.deepEqual(
    Object.keys(tool.manifest).sort(),
    [
      "allowScripts",
      "description",
      "devDependencies",
      "devEngines",
      "license",
      "name",
      "packageManager",
      "private",
    ],
    "tools/squawk holds one dev tool: no scripts, dependencies, overrides or workspaces",
  );
  assert.equal(tool.manifest.private, true);
  assert.equal(
    tool.manifest.license,
    "UNLICENSED",
    "tools/squawk is proprietary like the rest of the repo (root LICENSE)",
  );
  assert.equal(
    tool.manifest.packageManager,
    manifest.packageManager,
    "tools/squawk must follow the root packageManager",
  );
  assert.deepEqual(
    tool.manifest.devEngines,
    manifest.devEngines,
    "tools/squawk must refuse the npm versions the root refuses",
  );
  assert.deepEqual(
    tool.manifest.allowScripts,
    {},
    "no install script is approved: no Squawk package declares one",
  );
  assert.deepEqual(
    tool.manifest.devDependencies,
    { "squawk-cli": "2.72.0" },
    "an exact pin, past the seven-day hold when it was chosen; a bump moves this line, the lockfile and the platform list together",
  );
  assert.deepEqual(
    tool.npmrc
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#")),
    ["min-release-age=7", "ignore-scripts=true", "save-exact=true"],
  );
  const { npmInstallCommand } = await import(
    pathToFileURL(resolve(repoRoot, "scripts/lint-postgres-migrations.mjs"))
      .href
  );
  const install = npmInstallCommand(manifest);
  assert.equal(install.command, "npx");
  assert.deepEqual(
    install.args.slice(0, 3),
    ["--yes", manifest.packageManager, "ci"],
    "the lint script installs tools/squawk from its lockfile with the root packageManager's npm",
  );
  assert.ok(
    install.args.includes("--ignore-scripts"),
    "and never runs an install script",
  );
});

test("lockfile > squawk-cli > every entry is the pinned version from the npm registry, with a sha512 integrity and no install script (#6408 Part 4)", () => {
  const tool = squawkTool();
  const pin = tool.manifest.devDependencies["squawk-cli"];
  assert.equal(tool.lock.lockfileVersion, 3);
  assert.deepEqual(
    tool.lock.packages[""].devDependencies,
    tool.manifest.devDependencies,
  );
  const cli = tool.lock.packages["node_modules/squawk-cli"];
  assert.deepEqual(cli.bin, { squawk: "js/bin/squawk" });
  assert.deepEqual(
    Object.keys(cli.optionalDependencies ?? {}).sort(),
    SQUAWK_PLATFORM_PACKAGES,
    "squawk-cli picks its binary from these platform packages",
  );
  assert.deepEqual(
    Object.keys(tool.lock.packages)
      .filter((path) => path !== "")
      .sort(),
    [
      "node_modules/squawk-cli",
      ...SQUAWK_PLATFORM_PACKAGES.map((name) => `node_modules/${name}`),
    ].sort(),
    "every platform package is recorded, whichever machine wrote the lockfile, and nothing else",
  );
  for (const [path, entry] of Object.entries(tool.lock.packages)) {
    if (path === "") continue;
    const name = path.slice("node_modules/".length);
    const tarball = name.split("/").pop();
    assert.equal(entry.version, pin, path);
    assert.equal(
      entry.resolved,
      `https://registry.npmjs.org/${name}/-/${tarball}-${pin}.tgz`,
      path,
    );
    assert.match(entry.integrity, /^sha512-[A-Za-z0-9+/]{86}==$/, path);
    assert.equal(entry.dev, true, `${path} is a dev dependency only`);
    assert.equal(
      entry.hasInstallScript,
      undefined,
      `${path} must not run anything at install`,
    );
    assert.equal(entry.license, "(Apache-2.0 OR MIT)", path);
    if (name === "squawk-cli") continue;
    assert.equal(
      cli.optionalDependencies[name],
      pin,
      `squawk-cli pins ${name} exactly`,
    );
    assert.equal(entry.optional, true, path);
    assert.equal(entry.bin, undefined, `${path} only carries the binary`);
    assert.ok(
      entry.os?.length === 1 && entry.cpu?.length === 1,
      `${path} names its platform`,
    );
  }
});

// Every Dockerfile that is built with the repository root as its context: the
// docker-bake.hcl targets (Depot CI and the image gate) and each Railway
// service whose railway.json names its Dockerfile from the repository root.
// Every committed railway.json is read, wherever it is. One whose Dockerfile
// path is relative to its own folder (spikes/neon-timing) builds from that
// folder, which cannot reach tools/; so do apps/app/Dockerfile.web (Cloud
// Build, context apps/app) and apps/admin/Dockerfile.legacy-firebase (context
// apps/admin, built by nothing).
function rootContextDockerfiles() {
  const bake = readFileSync(resolve(repoRoot, "docker-bake.hcl"), "utf8");
  const contexts = [...bake.matchAll(/^\s*context\s*=\s*"([^"]*)"/gm)].map(
    (match) => match[1],
  );
  assert.ok(
    contexts.length > 0 && contexts.every((context) => context === "."),
    "every docker-bake.hcl target builds from the repository root",
  );
  const files = new Set(
    [...bake.matchAll(/^\s*dockerfile\s*=\s*"([^"]+)"/gm)].map(
      (match) => match[1],
    ),
  );
  const listed = spawnSync(
    "git",
    ["ls-files", "-z", "--", ":(glob)**/railway.json"],
    {
      cwd: repoRoot,
      encoding: "utf8",
      env: scrubGitEnv(),
    },
  );
  assert.equal(listed.status, 0, `git ls-files failed: ${listed.stderr}`);
  const railwayFiles = listed.stdout.split("\0").filter(Boolean);
  assert.ok(
    railwayFiles.includes("apps/api/railway.json"),
    `git ls-files found ${railwayFiles.join(", ") || "no railway.json"}`,
  );
  for (const file of railwayFiles) {
    const dockerfilePath = JSON.parse(
      readFileSync(resolve(repoRoot, file), "utf8"),
    ).build?.dockerfilePath;
    if (!dockerfilePath) continue;
    if (existsSync(resolve(repoRoot, dockerfilePath)))
      files.add(dockerfilePath);
    else {
      assert.ok(
        existsSync(resolve(repoRoot, dirname(file), dockerfilePath)),
        `${file} names ${dockerfilePath}, which is neither under the repository root nor under its own folder`,
      );
    }
  }
  return [...files].sort();
}

// THE COPY CHECK reads a Dockerfile as BuildKit's parser does, checked against
// moby/buildkit at tag dockerfile/1.29.0 (frontend/dockerfile/parser and
// instructions). Of a copy from the build context it reads only the plain
// forms and refuses the rest, so it errs toward a false alarm. It reads no
// further than a --from=<name> flag: that copy takes nothing from the context
// (#6845 re-check 2, N4: the first version joined only a backslash followed by
// \n).

// Go's unicode.IsSpace, the set BuildKit trims from the start of a line. Code
// points, not escapes, so no editor turns them into raw characters.
const GO_SPACE = new Set([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x20, 0x85, 0xa0, 0x1680, 0x2000, 0x2001,
  0x2002, 0x2003, 0x2004, 0x2005, 0x2006, 0x2007, 0x2008, 0x2009, 0x200a,
  0x2028, 0x2029, 0x202f, 0x205f, 0x3000,
]);

function trimStartGo(text) {
  let start = 0;
  while (start < text.length && GO_SPACE.has(text.charCodeAt(start)))
    start += 1;
  return text.slice(start);
}

// A Dockerfile's lines as the parser takes them: split at \n, a byte-order
// mark dropped from the first, and every \r dropped from the end of each.
function dockerfileLines(dockerfile) {
  const text = dockerfile.startsWith(String.fromCodePoint(0xfeff))
    ? dockerfile.slice(1)
    : dockerfile;
  return text.split("\n").map((line) => line.replace(/\r+$/, ""));
}

// The lines that set the `escape` parser directive (`# escape=<character>`),
// wherever they stand: Docker obeys one only above the first instruction. With
// it another character continues a line, and the joins below would not be
// Docker's.
function escapeDirectives(dockerfile) {
  return dockerfileLines(dockerfile).filter((line) => {
    const comment = trimStartGo(line);
    return (
      comment.startsWith("#") &&
      /^escape\s*=/i.test(trimStartGo(comment.slice(1)))
    );
  });
}

// A line that continues on the next, with the default escape character: it
// ends in a backslash, spaces and tabs after it allowed, and no other backslash
// right before it.
const CONTINUED = /(?:^|[^\\])\\[ \t]*$/;

// The instruction that would start at each line, joined as the parser joins
// one: the first line loses its leading whitespace, a continued line loses its
// backslash and takes the next line as it is, with nothing between them, and
// the comment lines and blank lines inside a continuation are skipped. Starting
// at every line reads more than Docker does (the inside of a RUN, a heredoc's
// body), never less: where an instruction starts cannot hide it.
function instructionsAt(dockerfile) {
  const lines = dockerfileLines(dockerfile);
  const skipped = (line) => ["", "#"].includes(trimStartGo(line).slice(0, 1));
  return lines.map((first, start) => {
    let line = trimStartGo(first);
    let text = "";
    let next = start;
    while (CONTINUED.test(line)) {
      text += line.replace(/\\[ \t]*$/, "");
      next += 1;
      while (next < lines.length && skipped(lines[next])) next += 1;
      if (next === lines.length) return text;
      line = lines[next];
    }
    return text + line;
  });
}

// The COPY and ADD instructions of a Dockerfile.
function copyLines(dockerfile) {
  return instructionsAt(dockerfile).filter((line) =>
    /^(COPY|ADD)\s/i.test(line),
  );
}

// A COPY or ADD the test can read: tabs, spaces and printable ASCII only. The
// parser splits an instruction at ASCII whitespace and reads its flags byte by
// byte, and Go's whitespace is not JavaScript's, so any other character could
// move a word between the flags and the sources: after a no-break space the
// parser reads no flag, and `--from=*` is then a source.
const PLAIN_TEXT = /^[\t -~]*$/;

// A flag the test can read: no quote and no backslash. The parser removes both
// from a flag, so `--from=""` is an empty --from.
const READABLE_FLAG = /^--[!#-&()*+,\-./0-9:;<=>?@A-Z[\]-~]*$/;

// The arguments of a COPY or ADD after its flags: the exec (JSON) form when
// they are a JSON list of strings, the shell form otherwise, as the parser
// falls back.
function copyArguments(rest) {
  if (rest.startsWith("[")) {
    try {
      const list = JSON.parse(rest);
      if (Array.isArray(list) && list.every((item) => typeof item === "string"))
        return list;
    } catch {
      // not JSON: the shell form
    }
  }
  return rest.split(/\s+/);
}

// The build-context sources of one COPY or ADD instruction. A --from=<name>
// copy reads another stage or image, not the context; an empty --from= reads
// the context. A flag the test cannot read is returned as a source, which
// toolsCopies refuses.
function contextSources(line) {
  let rest = line.trim().replace(/^(COPY|ADD)\s+/i, "");
  while (rest.startsWith("--")) {
    const [flag] = rest.split(/\s/, 1);
    rest = rest.slice(flag.length).trimStart();
    if (flag === "--") break;
    if (!READABLE_FLAG.test(flag)) return [flag];
    if (/^--from=./.test(flag)) return [];
  }
  return copyArguments(rest).slice(0, -1);
}

// A source the test can read: a path, or a `*` or `?` pattern, which
// reachesTools matches against the folder. Docker expands variables in a
// source and removes quotes and backslashes from it (`"."` and `\.` are `.`),
// so any other character could spell the whole context or tools.
const READABLE_SOURCE = /^[\w./*?-]+$/;

// A source that is the whole context (`.`, `./`, `/`), or whose top folder is
// a pattern that matches tools (`*`, `t*`, `t?ols`), copies tools/ in.
function reachesTools(source) {
  const top = posix
    .normalize(source)
    .replace(/^\/+|\/+$/g, "")
    .split("/")[0];
  return top === "" || top === "." || top === ".." || matchesGlob("tools", top);
}

// The COPY and ADD instructions that could put tools/ into an image: one that
// names tools, or with a source that is the whole context, a pattern that
// matches tools/, or text this test cannot read: a character outside plain
// ASCII, a variable (`ARG SRC=.` then `COPY ${SRC} ./`), a quote, a backslash
// (#6845 re-checks N3, N4).
function toolsCopies(dockerfile) {
  return copyLines(dockerfile).filter(
    (line) =>
      !PLAIN_TEXT.test(line) ||
      /\btools\b/.test(line) ||
      contextSources(line).some(
        (source) => !READABLE_SOURCE.test(source) || reachesTools(source),
      ),
  );
}

// Each file of the installed tool, from its lockfile, and every folder above
// it: tools, tools/squawk, tools/squawk/node_modules, ...
function squawkInstallPaths() {
  const files = Object.entries(squawkTool().lock.packages)
    .filter(([path]) => path !== "")
    .flatMap(([path, entry]) =>
      (entry.bin
        ? Object.values(entry.bin)
        : [entry.os?.includes("win32") ? "bin/squawk.exe" : "bin/squawk"]
      ).map((file) => `tools/squawk/${path}/${file}`),
    );
  return [
    ...new Set(
      files.flatMap((file) =>
        file
          .split("/")
          .map((_, end, parts) => parts.slice(0, end + 1).join("/")),
      ),
    ),
  ];
}

// Go's strings.TrimSpace, as Docker trims each .dockerignore line, or a little
// more: JavaScript's whitespace, and U+0085, which Go trims and JavaScript does not.
function trimSpace(text) {
  const space = (char) => /\s/u.test(char) || char.codePointAt(0) === 0x85;
  let start = 0;
  let end = text.length;
  while (start < end && space(text[start])) start += 1;
  while (end > start && space(text[end - 1])) end -= 1;
  return text.slice(start, end);
}

// What would let the installed binary into a root build context: a root
// .dockerignore without its `**/node_modules` line, or with a `!` line that
// puts it back. Docker trims each line (one that starts with `#` is a comment),
// and reads a pattern that matches a folder as matching all that is inside it,
// so a `!` line counts if it names node_modules or matches the installed tool
// or a folder above it (`!tools`, `!**/bin/squawk`), wherever it stands (#6845
// re-check, N3).
function dockerignoreProblems(dockerignore) {
  const lines = dockerignore.split("\n");
  const problems = lines.includes("**/node_modules")
    ? []
    : ["no **/node_modules line"];
  const installed = squawkInstallPaths();
  for (const line of lines) {
    const trimmed = trimSpace(line);
    if (!trimmed.startsWith("!")) continue;
    const pattern = posix
      .normalize(trimSpace(trimmed.slice(1)))
      .replace(/^\/+|\/+$/g, "");
    if (
      pattern.includes("node_modules") ||
      installed.some((path) => matchesGlob(path, pattern))
    ) {
      problems.push(`${JSON.stringify(line)} puts node_modules back`);
    }
  }
  return problems;
}

// The ignore files Docker can read for a build of one Dockerfile from `root`:
// the root .dockerignore, and `<Dockerfile>.dockerignore` next to the
// Dockerfile, which BuildKit reads instead of the root file when it exists
// (frontend/dockerui/config.go at dockerfile/1.29.0). Both are checked, so
// neither may let node_modules in (#6845 re-check 2, N4).
function ignoreFileProblems(root, dockerfilePath) {
  const own = `${dockerfilePath}.dockerignore`;
  return [
    ".dockerignore",
    ...(existsSync(resolve(root, own)) ? [own] : []),
  ].flatMap((file) =>
    dockerignoreProblems(readFileSync(resolve(root, file), "utf8")).map(
      (problem) => `${file}: ${problem}`,
    ),
  );
}

test("Dockerfile > no image built from the repository root copies tools/, and the root lockfile carries no Squawk package (#6408 Part 4)", () => {
  assert.ok(
    manifest.workspaces.every(
      (pattern) => !matchesGlob("tools/squawk", pattern),
    ),
    "tools/squawk must stay outside the npm workspaces, or the root npm ci in every image installs it",
  );
  assert.equal(lock.packages["tools/squawk"], undefined);
  assert.deepEqual(
    Object.keys(lock.packages ?? {}).filter((path) =>
      /(^|\/)node_modules\/(squawk-cli|@squawk-cli\/[^/]+)$/.test(path),
    ),
    [],
    "Squawk belongs in tools/squawk/package-lock.json only: the root lockfile is what every image installs",
  );
  const dockerfiles = rootContextDockerfiles();
  for (const expected of [
    "apps/admin/Dockerfile",
    "apps/api/Dockerfile",
    "apps/app/Dockerfile.web.depot",
    "apps/app/Dockerfile.web.railway",
    "scripts/backup/Dockerfile",
  ]) {
    assert.ok(
      dockerfiles.includes(expected),
      `${expected} is built from the repository root`,
    );
  }
  for (const path of dockerfiles) {
    const dockerfile = readFileSync(resolve(repoRoot, path), "utf8");
    assert.deepEqual(
      escapeDirectives(dockerfile),
      [],
      `${path} sets the escape parser directive, so this test cannot tell which of its lines continue`,
    );
    assert.ok(
      copyLines(dockerfile).length > 0,
      `${path} has COPY lines to check`,
    );
    assert.deepEqual(
      toolsCopies(dockerfile),
      [],
      `${path} copies tools/, the whole build context, a pattern that matches tools/, or a source or flag this test cannot read`,
    );
    // What keeps the installed binary out of every root build context, whatever
    // a Dockerfile copies: tools/squawk/node_modules never enters the context.
    assert.deepEqual(
      ignoreFileProblems(repoRoot, path),
      [],
      `the root .dockerignore, and a ${path}.dockerignore if there is one, must keep **/node_modules, and no line may put it back`,
    );
  }
});

test("Dockerfile > the image guard refuses each planted way in: a copy of tools/, a source from a variable, node_modules put back (#6845 re-checks N1, N3)", () => {
  for (const [id, dockerfile] of [
    ["H1", "COPY tools ./tools\n"],
    ["H2", "COPY . .\n"],
    ["I1", "COPY * ./\n"],
    ["I2", 'COPY [".", "."]\n'],
    ["I5", "ARG SRC=.\nCOPY ${SRC} ./\n"],
    ["I5, exec form", 'ARG SRC=.\nCOPY ["${SRC}", "./"]\n'],
    [
      "I5, no braces, on a continued line",
      "ARG SRC=.\nADD package.json \\\n  $SRC ./\n",
    ],
    ["I7", "copy --chown=1:1 ./ /app\n"],
    ["I8", "COPY t?ols /x\n"],
  ]) {
    assert.notDeepEqual(
      toolsCopies(dockerfile),
      [],
      `${id} passed: ${JSON.stringify(dockerfile)}`,
    );
  }
  assert.deepEqual(
    toolsCopies(
      "ARG UID=1000\nCOPY --from=build /app/dist ./dist\nCOPY --chown=${UID} apps/api ./apps/api\n",
    ),
    [],
    "a copy from another stage, or a variable in a flag, takes no source from the context",
  );
  const kept = "**/node_modules\n!**/.env.example\n";
  assert.deepEqual(dockerignoreProblems(kept), []);
  for (const [id, dockerignore] of [
    ["I4", "!**/.env.example\n"],
    ["I6", `${kept}!tools/squawk/node_modules\n`],
    ["I6, every node_modules", `${kept}!**/node_modules\n`],
    ["I6, another workspace's node_modules", `${kept}!apps/api/node_modules\n`],
    ["I6, a pattern", `${kept}!tools/squawk/node_*\n`],
    ["I6, a folder above", `${kept}!tools\n`],
    ["I6, the binary", `${kept}!**/bin/squawk\n`],
    ["I6, spaces and slashes", `${kept}  ! /tools/squawk/  \n`],
    ["I6, after U+0085", `${kept}${String.fromCodePoint(0x85)}!tools/squawk\n`],
  ]) {
    assert.notDeepEqual(
      dockerignoreProblems(dockerignore),
      [],
      `${id} passed: ${JSON.stringify(dockerignore)}`,
    );
  }
});

test("Dockerfile > the image guard joins lines as Docker does and refuses what it cannot read: the escape directive, a quoted source, a Dockerfile's own ignore file (#6845 re-check 2, N4)", () => {
  const NEL = String.fromCodePoint(0x85);
  // X1: with `# escape=` and a backtick, a backtick continues a line, so the
  // COPY below is `COPY . ./` to Docker and has no source for a reader that
  // joins at backslashes. The directive is refused however it is spelt.
  for (const [id, dockerfile] of [
    ["X1", "# escape=`\nFROM scratch\nCOPY `\n  . ./\n"],
    ["X1, no space", "#escape=`\n"],
    ["X1, spaces and capitals", "  #  ESCAPE  =  `\n"],
    [
      "X1, after a byte-order mark",
      `${String.fromCodePoint(0xfeff)}# escape=\`\n`,
    ],
    ["X1, after U+0085", `${NEL}#${NEL}escape=\`\n`],
    [
      "X1, with CRLF line ends",
      "# syntax=docker/dockerfile:1\r\n# escape=`\r\n",
    ],
    [
      "X1, below the first instruction, where Docker reads it as a comment",
      "FROM scratch\n# escape=`\n",
    ],
  ]) {
    assert.notDeepEqual(
      escapeDirectives(dockerfile),
      [],
      `${id} passed: ${JSON.stringify(dockerfile)}`,
    );
  }
  for (const dockerfile of [
    "# syntax=docker/dockerfile:1\n",
    "# escape hatch: see the README\n",
    "RUN echo '# escape=x'\n",
  ]) {
    assert.deepEqual(
      escapeDirectives(dockerfile),
      [],
      JSON.stringify(dockerfile),
    );
  }

  // Each of these is `COPY . ./`, or a copy of tools/, to Docker.
  for (const [id, dockerfile] of [
    ["a space after the backslash", "COPY \\ \n  . ./\n"],
    ["a tab after the backslash", "COPY \\\t\n  . ./\n"],
    ["CRLF line ends", "COPY \\\r\n  . ./\r\n"],
    ["a blank line inside the continuation", "COPY \\\n\n  . ./\n"],
    ["a comment inside the continuation", "COPY \\\n  # why\n  . ./\n"],
    [
      "a comment after U+0085 inside it, which Go trims",
      `COPY \\\n${NEL}# why\n  . ./\n`,
    ],
    ["the instruction split over two lines", "CO\\\nPY . ./\n"],
    ["the folder name split over two lines", "COPY to\\\nols ./x\n"],
    ["whitespace before the instruction", "\t COPY . ./\n"],
    ["a double-quoted source", 'COPY "." ./\n'],
    ["a single-quoted source", "COPY '.' ./\n"],
    ["an escaped source", "COPY \\. ./\n"],
    ["a quoted folder name", 'COPY t"oo"ls ./x\n'],
    ["a bracket pattern", "COPY [t]ools ./x\n"],
    ["an empty --from", "COPY --from= . ./\n"],
    ["an empty --from in quotes", 'COPY --from="" . ./\n'],
    ["a source after --", "COPY -- --/.. ./x\n"],
    // After a space that is not ASCII the parser reads no flag, so --from=* is
    // a source, a pattern that may match nothing, and `.` is the whole context.
    [
      "a no-break space before --from",
      `COPY ${String.fromCodePoint(0xa0)}--from=* . /app\n`,
    ],
    [
      "a no-break space after a flag",
      `COPY --link ${String.fromCodePoint(0xa0)}--from=* . /app\n`,
    ],
    [
      "U+FEFF before --from",
      `COPY ${String.fromCodePoint(0xfeff)}--from=* . /app\n`,
    ],
    [
      "U+3000 before --from",
      `COPY ${String.fromCodePoint(0x3000)}--from=* . /app\n`,
    ],
    // A false alarm, on the safe side: Docker reads this as one RUN, but every
    // line is read as a possible start, so that no heredoc can hide one.
    ["a line inside a continued RUN", "RUN echo \\\nCOPY . ./\n"],
  ]) {
    assert.notDeepEqual(
      toolsCopies(dockerfile),
      [],
      `${id} passed: ${JSON.stringify(dockerfile)}`,
    );
  }
  // And these copy nothing of tools/ from the context.
  for (const [id, dockerfile] of [
    [
      "a continued copy of other files",
      "COPY package.json \\\n  package-lock.json ./\n",
    ],
    [
      "the same with CRLF line ends",
      "COPY package.json \\\r\n  package-lock.json ./\r\n",
    ],
    [
      "with a comment and a blank line inside",
      "COPY package.json \\\n  # the lockfile too\n\n  package-lock.json ./\n",
    ],
    [
      "with a comment after U+0085 inside",
      `COPY package.json \\\n${NEL}# the lockfile too\n  package-lock.json ./\n`,
    ],
    [
      "a destination that ends in two backslashes, which continue nothing",
      "COPY apps/api ./apps/api\\\\\nRUN true\n",
    ],
    [
      "flags, then a copy from another stage",
      "COPY --link --from=build --chown=${UID}:${GID} /app/. ./\n",
    ],
    ["a pattern that cannot match tools", "COPY package*.json ./\n"],
    ["the exec form", 'COPY ["apps/api", "./apps/api"]\n'],
  ]) {
    assert.deepEqual(
      toolsCopies(dockerfile),
      [],
      `${id} was refused: ${JSON.stringify(dockerfile)}`,
    );
  }

  // X2: `<Dockerfile>.dockerignore` next to a Dockerfile, which BuildKit reads
  // instead of the root .dockerignore for that build.
  const kept = "**/node_modules\n!**/.env.example\n";
  const root = mkdtempSync(join(tmpdir(), "image-guard-"));
  try {
    const own = "apps/api/Dockerfile.dockerignore";
    mkdirSync(join(root, "apps/api"), { recursive: true });
    writeFileSync(join(root, ".dockerignore"), kept);
    writeFileSync(join(root, "apps/api/Dockerfile"), "FROM scratch\n");
    assert.deepEqual(
      ignoreFileProblems(root, "apps/api/Dockerfile"),
      [],
      "only the root file",
    );
    writeFileSync(join(root, own), ".git\n");
    assert.deepEqual(
      ignoreFileProblems(root, "apps/api/Dockerfile"),
      [`${own}: no **/node_modules line`],
      "X2",
    );
    writeFileSync(join(root, own), `${kept}!tools\n`);
    assert.deepEqual(ignoreFileProblems(root, "apps/api/Dockerfile"), [
      `${own}: "!tools" puts node_modules back`,
    ]);
    writeFileSync(join(root, own), kept);
    assert.deepEqual(
      ignoreFileProblems(root, "apps/api/Dockerfile"),
      [],
      "one that keeps node_modules out is allowed",
    );
    writeFileSync(join(root, ".dockerignore"), ".git\n");
    assert.deepEqual(
      ignoreFileProblems(root, "apps/api/Dockerfile"),
      [".dockerignore: no **/node_modules line"],
      "the root file is still read",
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
