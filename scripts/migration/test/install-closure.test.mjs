// The install-closure check (#3022). The census and rehearsal workflows run
// `npm ci --omit=dev --workspace ...` in privileged jobs and must install
// exactly the packages package-lock.json selects for those workspaces on the
// runner's platform, nothing more and nothing less. These tests pin the
// model against the sets npm 11.19.1 measurably installed on darwin-arm64,
// derive the linux-x64-glibc set from the lockfile instead of hardcoding it,
// prove one behaviour per synthetic lockfile, and prove that the comparison
// and the CLI fail on every kind of difference with value-free output.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { main } from "../install-closure.mjs";
import {
  DENIED_PACKAGES,
  InstallClosureError,
  compareClosure,
  computeInstallClosure,
  currentPlatform,
  readInstalled,
  readNpmConfig,
} from "../lib/install-closure.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, "../../..");
const FIXTURES = join(here, "fixtures/install-closure");
const LIB_SOURCE = join(here, "../lib/install-closure.mjs");
const CLI_SOURCE = join(here, "../install-closure.mjs");

const LOCK = JSON.parse(readFileSync(join(repoRoot, "package-lock.json"), "utf8"));
const NPMRC = readFileSync(join(repoRoot, ".npmrc"), "utf8");
const LOADER = JSON.parse(readFileSync(join(FIXTURES, "loader.darwin-arm64.json"), "utf8"));
const CENSUS = JSON.parse(readFileSync(join(FIXTURES, "census.darwin-arm64.json"), "utf8"));

const LOADER_WORKSPACES = ["@gogocash/migration-loader", "@gogocash/data-model", "@gogocash/db"];
const CENSUS_WORKSPACES = ["@gogocash/data-model", "@gogocash/db"];
const LOADER_LINKS = {
  "node_modules/@gogocash/data-model": "packages/data-model",
  "node_modules/@gogocash/db": "packages/db",
  "node_modules/@gogocash/migration-loader": "apps/migration-loader",
};
const CENSUS_LINKS = {
  "node_modules/@gogocash/data-model": "packages/data-model",
  "node_modules/@gogocash/db": "packages/db",
};
const DARWIN = Object.freeze({ os: "darwin", cpu: "arm64", libc: undefined });
const LINUX_GLIBC = Object.freeze({ os: "linux", cpu: "x64", libc: "glibc" });
const CANARY = "canary-value-7f3a";

function keyed(object) {
  return Object.fromEntries(Object.entries(object).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** A failure message that names the differing paths and how to re-measure. */
function remeasure(fixture, actual) {
  const extra = Object.keys(actual).filter((path) => !(path in fixture.installed));
  const missing = Object.keys(fixture.installed).filter((path) => !(path in actual));
  const drift = Object.keys(actual).filter(
    (path) => path in fixture.installed && fixture.installed[path] !== actual[path],
  );
  return [
    `the model differs from the measured ${fixture.platform} set`,
    `extra: ${extra.join(", ") || "none"}`,
    `missing: ${missing.join(", ") || "none"}`,
    `drift: ${drift.join(", ") || "none"}`,
    "If package-lock.json changed on purpose, re-measure on darwin-arm64 in a clean export:",
    "  d=$(mktemp -d) && git archive HEAD | tar -x -C \"$d\" && cp package-lock.json \"$d\" && cd \"$d\" &&",
    `  ${fixture.command} && node -e 'const p=require("./node_modules/.package-lock.json").packages;` +
      `for (const k of Object.keys(p).sort()) if (k.includes("node_modules/") && !p[k].link) console.log(k, p[k].version)'`,
    "then update the fixture's installed map and delete the export.",
  ].join("\n");
}

/** An independent platform check for the derived linux set (no negation in these entries). */
function passesPlatform(entry, platform) {
  const listed = (value, list) => !list || list.includes(value);
  if (!listed(platform.os, entry.os) || !listed(platform.cpu, entry.cpu)) return false;
  return !entry.libc || (Boolean(platform.libc) && entry.libc.includes(platform.libc));
}

/**
 * The darwin set moved to another platform using only lockfile facts. The
 * lightningcss platform binaries are optional dependencies of the hoisted
 * lightningcss, so they follow it: added only when the set holds lightningcss.
 */
function derivedFor(fixture, platform) {
  const out = {};
  for (const [path, version] of Object.entries(fixture.installed)) {
    const entry = LOCK.packages[path];
    if (entry.optional && !passesPlatform(entry, platform)) continue;
    out[path] = version;
  }
  if ("node_modules/lightningcss" in fixture.installed) {
    for (const [path, entry] of Object.entries(LOCK.packages)) {
      if (/^node_modules\/lightningcss-/.test(path) && entry.optional && passesPlatform(entry, platform)) {
        out[path] = entry.version;
      }
    }
  }
  return keyed(out);
}

// --- the real lockfile against the measured sets ----------------------------

test("(a) the loader selection on darwin-arm64 equals the measured npm set", () => {
  const closure = computeInstallClosure(LOCK, {
    workspaces: LOADER_WORKSPACES,
    platform: DARWIN,
    legacyPeerDeps: readNpmConfig(NPMRC).legacyPeerDeps,
  });
  assert.equal(Object.keys(LOADER.installed).length, 44);
  assert.deepEqual(closure.packages, LOADER.installed, remeasure(LOADER, closure.packages));
  assert.deepEqual(closure.links, LOADER_LINKS);
  assert.deepEqual(Object.keys(closure.packages), Object.keys(closure.packages).toSorted());
  // Every expected package carries its real name; none of these is an alias.
  assert.deepEqual(Object.keys(closure.names), Object.keys(closure.packages));
  for (const [path, name] of Object.entries(closure.names)) assert.ok(path.endsWith(`node_modules/${name}`), path);
});

test("(b) the census selection on darwin-arm64 equals the measured npm set", () => {
  const closure = computeInstallClosure(LOCK, {
    workspaces: CENSUS_WORKSPACES,
    platform: DARWIN,
    legacyPeerDeps: readNpmConfig(NPMRC).legacyPeerDeps,
  });
  assert.equal(Object.keys(CENSUS.installed).length, 28);
  assert.deepEqual(closure.packages, CENSUS.installed, remeasure(CENSUS, closure.packages));
  assert.deepEqual(closure.links, CENSUS_LINKS);
});

test("(c) on linux-x64-glibc the selection follows the lockfile and holds no platform binary", () => {
  for (const [fixture, workspaces, darwinCount] of [
    [LOADER, LOADER_WORKSPACES, 44],
    [CENSUS, CENSUS_WORKSPACES, 28],
  ]) {
    const derived = derivedFor(fixture, LINUX_GLIBC);
    const closure = computeInstallClosure(LOCK, { workspaces, platform: LINUX_GLIBC, legacyPeerDeps: true });
    assert.deepEqual(closure.packages, derived);
    // Since Vitest 5, vite is a declared devDependency whose own lightningcss
    // and postcss sit nested under node_modules/vite (dev), so these
    // workspaces no longer reach the hoisted lightningcss or its platform
    // binaries. No selected package carries an os, cpu or libc constraint, so
    // the linux set is exactly the measured darwin set. A platform-constrained
    // package entering the closure fails here and needs a fresh derivation.
    for (const path of Object.keys(closure.packages)) {
      const entry = LOCK.packages[path];
      assert.ok(!entry.os && !entry.cpu && !entry.libc, path);
      assert.ok(!/(^|\/)node_modules\/lightningcss/.test(path), path);
    }
    assert.deepEqual(closure.packages, fixture.installed);
    assert.equal(Object.keys(closure.packages).length, darwinCount);
  }
});

test("(d) without legacy peer deps the census selection follows peer edges", () => {
  const closure = computeInstallClosure(LOCK, {
    workspaces: CENSUS_WORKSPACES,
    platform: DARWIN,
    legacyPeerDeps: false,
  });
  assert.ok("node_modules/@types/node" in closure.packages);
  assert.ok("node_modules/terser" in closure.packages);
  for (const path of Object.keys(CENSUS.installed)) assert.ok(path in closure.packages, path);
  // 73 since #3046: the data-model rs0 tier's mongodb devDependency brings
  // its optional peers (gcp-metadata and gaxios, socks via ip-address, and
  // others), which only this non-legacy mode follows. 63 since Vitest 5:
  // lightningcss (and its darwin binary), postcss, magic-string,
  // @standard-schema/spec, convert-source-map, tslib, supports-color,
  // has-flag and semver are no longer reached through vitest, its coverage
  // peer and vite (rolldown dropped its wasm binding, istanbul-lib-report
  // became @vitest/istanbul-lib-report).
  assert.ok("node_modules/gcp-metadata" in closure.packages);
  assert.equal(Object.keys(closure.packages).length, 63);
});

test("(e) readNpmConfig reads legacy-peer-deps and refuses unknown keys by line number only", () => {
  assert.deepEqual(readNpmConfig(NPMRC), { legacyPeerDeps: true });
  assert.deepEqual(readNpmConfig(null), { legacyPeerDeps: false });
  assert.deepEqual(readNpmConfig("# a comment\n; another\n\nmin-release-age=7\n"), { legacyPeerDeps: false });
  assert.deepEqual(readNpmConfig("legacy-peer-deps = false\n"), { legacyPeerDeps: false });
  assert.deepEqual(readNpmConfig("legacy-peer-deps=true ; inline\r\n"), { legacyPeerDeps: true });
  for (const text of [
    `registry=https://${CANARY}.example.invalid/\n`,
    `//registry.npmjs.org/:_authToken=${CANARY}\n`,
    `//user:${CANARY}@registry.example.invalid/:_authToken=x\n`,
    `legacy-peer-deps=${CANARY}\n`,
    `[section]\nlegacy-peer-deps=true\n`,
  ]) {
    assert.throws(
      () => readNpmConfig(text),
      (error) =>
        error instanceof InstallClosureError &&
        error.code === "NPMRC_UNSUPPORTED" &&
        !error.message.includes(CANARY),
    );
  }
  // A line with no '=' is a key, so a value pasted alone on a line (a token)
  // would be echoed if the key were named. Only the line number is reported.
  for (const [text, line] of [
    [`${CANARY}\n`, 1],
    [`legacy-peer-deps=true\n${CANARY}=\n`, 2],
    [`# comment\n\nnpm_${CANARY}\n`, 3],
    [`registry=${CANARY}\n`, 1],
  ]) {
    assert.throws(
      () => readNpmConfig(text),
      (error) =>
        error instanceof InstallClosureError &&
        error.message === `NPMRC_UNSUPPORTED: .npmrc line ${line} has an unsupported key`,
    );
  }
});

test("currentPlatform reports this process's os and cpu, and libc only on linux", () => {
  const platform = currentPlatform();
  assert.equal(platform.os, process.platform);
  assert.equal(platform.cpu, process.arch);
  if (process.platform === "linux") assert.ok(["glibc", "musl", null].includes(platform.libc));
  else assert.equal(platform.libc, undefined);
});

test("the deny-list is frozen and names the toolchain packages", () => {
  assert.ok(Object.isFrozen(DENIED_PACKAGES));
  assert.deepEqual(
    [...DENIED_PACKAGES],
    ["@electric-sql/pglite", "typescript", "vitest", "vite", "jest", "ts-node", "tsx"],
  );
});

// --- synthetic lockfiles, one behaviour each --------------------------------

/** A v3 lockfile with root workspaces a, b and c and their links. */
function lockOf(packages, workspaces = {}) {
  const tops = { a: {}, b: {}, c: {}, ...workspaces };
  const out = { "": { name: "root", workspaces: Object.keys(tops).map((ws) => `packages/${ws}`) } };
  for (const [ws, entry] of Object.entries(tops)) {
    out[`packages/${ws}`] = { name: ws, version: "0.0.0", ...entry };
    out[`node_modules/${ws}`] = { resolved: `packages/${ws}`, link: true };
  }
  return { name: "root", lockfileVersion: 3, requires: true, packages: { ...out, ...packages } };
}

function installedOf(lock, workspaces = ["a"], platform = DARWIN, legacyPeerDeps = true) {
  return computeInstallClosure(lock, { workspaces, platform, legacyPeerDeps }).packages;
}

test("(f) nested resolution wins over the hoisted copy", () => {
  const lock = lockOf(
    {
      "node_modules/x": { version: "1.0.0" },
      "packages/a/node_modules/x": { version: "2.0.0", dependencies: { y: "1" } },
      "node_modules/y": { version: "1.0.0", dependencies: { z: "1" } },
      "node_modules/y/node_modules/z": { version: "2.0.0" },
      "node_modules/z": { version: "1.0.0" },
    },
    { a: { dependencies: { x: "2" } } },
  );
  assert.deepEqual(installedOf(lock), {
    "node_modules/y": "1.0.0",
    "node_modules/y/node_modules/z": "2.0.0",
    "packages/a/node_modules/x": "2.0.0",
  });
});

test("(f) a dev:true node is traversed but not installed", () => {
  const lock = lockOf(
    {
      "node_modules/d": { version: "1.0.0", dev: true, dependencies: { e: "1" } },
      "node_modules/e": { version: "1.0.0", dev: true },
    },
    { a: { devDependencies: { d: "1" } } },
  );
  assert.deepEqual(installedOf(lock), {});
});

test("(f) a non-dev child of a dev node is installed", () => {
  const lock = lockOf(
    {
      "node_modules/d": { version: "1.0.0", dev: true, dependencies: { e: "1" } },
      "node_modules/e": { version: "3.0.0" },
    },
    { a: { devDependencies: { d: "1" } }, b: { dependencies: { e: "3" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/e": "3.0.0" });
});

test("(f) a nested child under a dev parent is not installed", () => {
  const lock = lockOf(
    {
      "node_modules/d": { version: "1.0.0", dev: true, dependencies: { f: "2" } },
      "node_modules/d/node_modules/f": { version: "2.0.0" },
    },
    { a: { devDependencies: { d: "1" } } },
  );
  assert.deepEqual(installedOf(lock), {});
});

test("(f) workspace devDependencies are followed, package devDependencies are not", () => {
  const lock = lockOf(
    {
      "node_modules/t": { version: "1.0.0", devDependencies: { u: "1" } },
      "node_modules/u": { version: "1.0.0" },
    },
    { a: { devDependencies: { t: "1" } }, b: { dependencies: { t: "1", u: "1" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/t": "1.0.0" });
});

test("(f) a link to another workspace is followed, including its devDependencies", () => {
  const lock = lockOf(
    { "node_modules/v": { version: "1.0.0" } },
    { a: { dependencies: { b: "*" } }, b: { devDependencies: { v: "1" } } },
  );
  const closure = computeInstallClosure(lock, { workspaces: ["a"], platform: DARWIN, legacyPeerDeps: true });
  assert.deepEqual(closure.packages, { "node_modules/v": "1.0.0" });
  assert.deepEqual(closure.links, { "node_modules/a": "packages/a", "node_modules/b": "packages/b" });
});

test("(f) a platform-failed optional is inert with its exclusive deps; a shared dep stays", () => {
  const lock = lockOf(
    {
      "node_modules/p": { version: "1.0.0", optionalDependencies: { "bin-x": "1" } },
      "node_modules/bin-x": {
        version: "1.0.0",
        optional: true,
        os: ["win32"],
        dependencies: { ex: "1", shared: "1" },
      },
      "node_modules/ex": { version: "1.0.0", optional: true },
      "node_modules/shared": { version: "1.0.0" },
      "node_modules/q": { version: "1.0.0", dependencies: { shared: "1" } },
    },
    { a: { dependencies: { p: "1" } }, c: { dependencies: { q: "1" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/p": "1.0.0", "node_modules/shared": "1.0.0" });
  assert.deepEqual(installedOf(lock, ["a"], { os: "win32", cpu: "x64", libc: undefined }), {
    "node_modules/bin-x": "1.0.0",
    "node_modules/ex": "1.0.0",
    "node_modules/p": "1.0.0",
    "node_modules/shared": "1.0.0",
  });
});

test("(f) a libc constraint fails off linux", () => {
  const lock = lockOf(
    {
      "node_modules/n": { version: "1.0.0", optionalDependencies: { "n-gnu": "1" } },
      "node_modules/n-gnu": { version: "1.0.0", optional: true, libc: ["glibc"] },
    },
    { a: { dependencies: { n: "1" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/n": "1.0.0" });
});

test("(f) libc picks glibc or musl", () => {
  const lock = lockOf(
    {
      "node_modules/n": { version: "1.0.0", optionalDependencies: { "n-gnu": "1", "n-musl": "1" } },
      "node_modules/n-gnu": { version: "1.0.0", optional: true, os: ["linux"], cpu: ["x64"], libc: ["glibc"] },
      "node_modules/n-musl": { version: "1.0.0", optional: true, os: ["linux"], cpu: ["x64"], libc: ["musl"] },
    },
    { a: { dependencies: { n: "1" } } },
  );
  assert.deepEqual(installedOf(lock, ["a"], LINUX_GLIBC), {
    "node_modules/n": "1.0.0",
    "node_modules/n-gnu": "1.0.0",
  });
  assert.deepEqual(installedOf(lock, ["a"], { os: "linux", cpu: "x64", libc: "musl" }), {
    "node_modules/n": "1.0.0",
    "node_modules/n-musl": "1.0.0",
  });
  // An undetectable libc (null) fails every libc-constrained entry, as in npm.
  assert.deepEqual(installedOf(lock, ["a"], { os: "linux", cpu: "x64", libc: null }), {
    "node_modules/n": "1.0.0",
  });
});

test("(f) a negated os list excludes only the named platforms", () => {
  const lock = lockOf(
    {
      "node_modules/n": { version: "1.0.0", optionalDependencies: { "n-unix": "1" } },
      "node_modules/n-unix": { version: "1.0.0", optional: true, os: ["!win32"] },
    },
    { a: { dependencies: { n: "1" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/n": "1.0.0", "node_modules/n-unix": "1.0.0" });
  assert.deepEqual(installedOf(lock, ["a"], { os: "win32", cpu: "x64", libc: undefined }), {
    "node_modules/n": "1.0.0",
  });
});

test("(f) peer edges are followed only without legacy peer deps", () => {
  const lock = lockOf(
    {
      "node_modules/host": {
        version: "1.0.0",
        peerDependencies: { peer: "1", maybe: "1" },
        peerDependenciesMeta: { maybe: { optional: true } },
      },
      "node_modules/peer": { version: "1.0.0" },
      "node_modules/maybe": { version: "1.0.0" },
    },
    { a: { dependencies: { host: "1" } } },
  );
  assert.deepEqual(installedOf(lock), { "node_modules/host": "1.0.0" });
  assert.deepEqual(installedOf(lock, ["a"], DARWIN, false), {
    "node_modules/host": "1.0.0",
    "node_modules/maybe": "1.0.0",
    "node_modules/peer": "1.0.0",
  });
});

test("computeInstallClosure refuses a non-v3 lockfile and unknown or missing workspaces", () => {
  const lock = lockOf({ "node_modules/bson": { version: "1.0.0" } }, { a: { dependencies: { bson: "1" } } });
  const code = (expected) => (error) => error instanceof InstallClosureError && error.code === expected;
  assert.throws(() => computeInstallClosure({ ...lock, lockfileVersion: 2 }, { workspaces: ["a"], platform: DARWIN, legacyPeerDeps: true }), code("LOCKFILE_VERSION"));
  assert.throws(() => computeInstallClosure(null, { workspaces: ["a"], platform: DARWIN, legacyPeerDeps: true }), code("LOCKFILE_VERSION"));
  assert.throws(() => computeInstallClosure(lock, { workspaces: [], platform: DARWIN, legacyPeerDeps: true }), code("NO_WORKSPACE"));
  // A registry package is not a workspace, even though node_modules/bson exists.
  for (const name of [CANARY, "bson"]) {
    assert.throws(
      () => computeInstallClosure(lock, { workspaces: [name], platform: DARWIN, legacyPeerDeps: true }),
      (error) => code("UNKNOWN_WORKSPACE")(error) && !error.message.includes(name),
    );
  }
});

// --- the hidden lockfile and the comparison ---------------------------------

function hiddenLockOf(installed, links = LOADER_LINKS, extra = {}) {
  const packages = {};
  for (const target of Object.values(links)) packages[target] = { name: target, version: "0.1.0" };
  for (const [path, target] of Object.entries(links)) packages[path] = { resolved: target, link: true };
  for (const [path, version] of Object.entries(installed)) {
    packages[path] = {
      version,
      resolved: `https://user:${CANARY}@registry.example.invalid/${path}.tgz`,
      integrity: `sha512-${CANARY}`,
    };
  }
  return { name: "root", version: "0.0.0", lockfileVersion: 3, requires: true, packages: { ...packages, ...extra } };
}

test("readInstalled reads packages, real names, links and install scripts, ignoring workspace folders", () => {
  const hidden = hiddenLockOf({ "node_modules/pg": "8.22.0" }, LOADER_LINKS, {
    "node_modules/native": { version: "1.0.0", hasInstallScript: true },
    "apps/migration-loader/node_modules/typescript": { version: "7.0.2" },
    "node_modules/ts": { name: "typescript", version: "7.0.2" },
  });
  assert.deepEqual(readInstalled(hidden), {
    packages: {
      "apps/migration-loader/node_modules/typescript": "7.0.2",
      "node_modules/native": "1.0.0",
      "node_modules/pg": "8.22.0",
      "node_modules/ts": "7.0.2",
    },
    names: {
      "apps/migration-loader/node_modules/typescript": "typescript",
      "node_modules/native": "native",
      "node_modules/pg": "pg",
      "node_modules/ts": "typescript",
    },
    links: LOADER_LINKS,
    installScripts: ["node_modules/native"],
  });
  for (const bad of [
    null,
    [],
    {},
    { packages: [] },
    { packages: { "node_modules/x": "1.0.0" } },
    { packages: { "node_modules/x": { version: "1.0.0", name: 7 } } },
  ]) {
    assert.throws(
      () => readInstalled(bad),
      (error) => error instanceof InstallClosureError && error.code === "BAD_HIDDEN_LOCKFILE",
    );
  }
});

const EXPECTED = Object.freeze({ packages: LOADER.installed, links: LOADER_LINKS });

function installedWith({ add = {}, remove = [], links = LOADER_LINKS, installScripts = [] } = {}) {
  const packages = { ...LOADER.installed, ...add };
  for (const path of remove) delete packages[path];
  return { packages: keyed(packages), links, installScripts };
}

test("(g) an exact match is ok", () => {
  const result = compareClosure(EXPECTED, installedWith());
  assert.deepEqual(result, {
    ok: true,
    extra: [],
    missing: [],
    drift: [],
    denied: [],
    installScripts: [],
    linkMismatch: [],
  });
});

test("(g) an extra package fails", () => {
  const result = compareClosure(EXPECTED, installedWith({ add: { "node_modules/left-pad": "1.3.0" } }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.extra, ["node_modules/left-pad"]);
});

test("(g) a missing package fails", () => {
  const result = compareClosure(EXPECTED, installedWith({ remove: ["node_modules/bson"] }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.missing, ["node_modules/bson"]);
});

test("(g) a version drift fails", () => {
  const result = compareClosure(EXPECTED, installedWith({ add: { "node_modules/pg": "8.21.0" } }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.drift, [{ path: "node_modules/pg", expected: "8.23.1", actual: "8.21.0" }]);
});

test("(g) a denied package fails, hoisted or nested, installed or expected", () => {
  const result = compareClosure(
    EXPECTED,
    installedWith({
      add: {
        "node_modules/typescript": "7.0.2",
        "apps/migration-loader/node_modules/typescript": "7.0.2",
      },
    }),
  );
  assert.equal(result.ok, false);
  assert.deepEqual(result.denied, ["apps/migration-loader/node_modules/typescript", "node_modules/typescript"]);

  // A lockfile that would select a denied package fails even when npm matches it.
  const withVitest = { ...LOADER.installed, "node_modules/vitest": "4.1.11" };
  const expectedVitest = { packages: withVitest, links: LOADER_LINKS };
  const matched = compareClosure(expectedVitest, { packages: withVitest, links: LOADER_LINKS, installScripts: [] });
  assert.equal(matched.ok, false);
  assert.deepEqual(matched.denied, ["node_modules/vitest"]);
  assert.deepEqual(matched.extra, []);
});

// npm records an alias under its own folder with the real package name in
// `name`, in package-lock.json and in node_modules/.package-lock.json alike.
// The real lockfile holds such aliases of two denied packages today
// (node_modules/pglite-2 is @electric-sql/pglite; node_modules/@typescript/native
// and node_modules/@typescript/old are typescript), all dev:true for now.
const ALIASES = Object.freeze({
  "node_modules/pglite-2": { name: "@electric-sql/pglite", version: "0.2.17" },
  "node_modules/@typescript/native": { name: "typescript", version: "7.0.2" },
});

test("(g) an installed alias of a denied package fails by its real name", () => {
  for (const [path, { name, version }] of Object.entries(ALIASES)) {
    const installed = installedWith({ add: { [path]: version } });
    installed.names = { [path]: name };
    const result = compareClosure(EXPECTED, installed);
    assert.equal(result.ok, false, path);
    assert.deepEqual(result.denied, [path]);
    assert.deepEqual(result.extra, [path]);
  }
});

test("(g) a lockfile that selects an alias of a denied package fails even when npm matches it", () => {
  const lock = lockOf(
    {
      "node_modules/ts": { name: "typescript", version: "7.0.2" },
      "node_modules/pglite-2": { name: "@electric-sql/pglite", version: "0.2.17" },
      "node_modules/pg": { version: "8.22.0" },
    },
    {
      a: {
        dependencies: { ts: "npm:typescript@7.0.2", "pglite-2": "npm:@electric-sql/pglite@0.2.17", pg: "8.22.0" },
      },
    },
  );
  const closure = computeInstallClosure(lock, { workspaces: ["a"], platform: DARWIN, legacyPeerDeps: true });
  assert.deepEqual(closure.names, {
    "node_modules/pg": "pg",
    "node_modules/pglite-2": "@electric-sql/pglite",
    "node_modules/ts": "typescript",
  });
  const hidden = hiddenLockOf({ "node_modules/pg": "8.22.0" }, { "node_modules/a": "packages/a" }, {
    "node_modules/ts": { name: "typescript", version: "7.0.2" },
    "node_modules/pglite-2": { name: "@electric-sql/pglite", version: "0.2.17" },
  });
  const matched = compareClosure(closure, readInstalled(hidden));
  assert.equal(matched.ok, false);
  assert.deepEqual(matched.denied, ["node_modules/pglite-2", "node_modules/ts"]);
  assert.deepEqual([matched.extra, matched.missing, matched.drift], [[], [], []]);

  // Expected side alone: the installed tree omits the real names.
  const unnamed = compareClosure(closure, {
    packages: closure.packages,
    links: closure.links,
    installScripts: [],
  });
  assert.deepEqual(unnamed.denied, ["node_modules/pglite-2", "node_modules/ts"]);
});

test("(g) an installed package with an install script fails", () => {
  const result = compareClosure(EXPECTED, installedWith({ installScripts: ["node_modules/pg"] }));
  assert.equal(result.ok, false);
  assert.deepEqual(result.installScripts, ["node_modules/pg"]);
});

test("(g) an unexpected, missing or retargeted link fails", () => {
  const extraLink = compareClosure(
    EXPECTED,
    installedWith({ links: { ...LOADER_LINKS, "node_modules/@gogocash/api": "apps/api" } }),
  );
  assert.equal(extraLink.ok, false);
  assert.deepEqual(extraLink.linkMismatch, ["node_modules/@gogocash/api"]);

  const { "node_modules/@gogocash/db": _db, ...withoutDb } = LOADER_LINKS;
  const missingLink = compareClosure(EXPECTED, installedWith({ links: withoutDb }));
  assert.equal(missingLink.ok, false);
  assert.deepEqual(missingLink.linkMismatch, ["node_modules/@gogocash/db"]);

  const retargeted = compareClosure(
    EXPECTED,
    installedWith({ links: { ...LOADER_LINKS, "node_modules/@gogocash/db": "apps/api" } }),
  );
  assert.equal(retargeted.ok, false);
  assert.deepEqual(retargeted.linkMismatch, ["node_modules/@gogocash/db"]);
});

// --- the CLI ----------------------------------------------------------------

function cliRoot({ lock = LOCK, npmrc = NPMRC, hidden = hiddenLockOf(LOADER.installed) } = {}) {
  const root = mkdtempSync(join(tmpdir(), "install-closure-"));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify(lock));
  if (npmrc !== null) writeFileSync(join(root, ".npmrc"), npmrc);
  if (hidden !== null) {
    mkdirSync(join(root, "node_modules"));
    writeFileSync(join(root, "node_modules/.package-lock.json"), JSON.stringify(hidden));
  }
  return root;
}

async function runCli(argv, options = {}) {
  const root = cliRoot(options);
  let stdout = "";
  let stderr = "";
  try {
    const code = await main(argv, {
      repoRoot: root,
      platform: options.platform ?? DARWIN,
      stdout: (text) => (stdout += text),
      stderr: (text) => (stderr += text),
    });
    return { code, stdout, stderr };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const LOADER_ARGS = LOADER_WORKSPACES.flatMap((ws) => ["--workspace", ws]);

/** Only `::error::install closure mismatch:`, category labels and path@version tokens. */
function assertValueFree(stderr) {
  assert.ok(!stderr.includes(CANARY));
  assert.match(stderr, /^::error::install closure mismatch: /);
  assert.equal(stderr.trimEnd().split("\n").length, 1);
  const body = stderr.trimEnd().replace(/^::error::install closure mismatch: /, "");
  for (const group of body.split("; ")) {
    const match = /^(extra|missing|drift|denied|install script|link) (.+)$/.exec(group);
    assert.ok(match, group);
    for (const token of match[2].split(", ")) {
      assert.match(token, /^[\w@/.+-]+(?: \((?:lockfile [\w.+-]+|package [\w@/.+-]+)\))?$/, token);
    }
  }
}

test("(h) the CLI exits 0 with one line for a match", async () => {
  const { code, stdout, stderr } = await runCli(LOADER_ARGS);
  assert.equal(stderr, "");
  assert.equal(code, 0);
  assert.equal(
    stdout,
    "install closure: 44 packages match package-lock.json for @gogocash/migration-loader, @gogocash/data-model, " +
      "@gogocash/db on darwin-arm64 (no denied package, no install script)\n",
  );

  const census = await runCli(
    CENSUS_WORKSPACES.flatMap((ws) => ["--workspace", ws]),
    { hidden: hiddenLockOf(derivedFor(CENSUS, LINUX_GLIBC), CENSUS_LINKS), platform: LINUX_GLIBC },
  );
  assert.equal(census.code, 0, census.stderr);
  assert.match(census.stdout, /^install closure: 28 packages match .* on linux-x64-glibc \(/);
});

test("(h) the CLI exits 1 for each mismatch, listing only paths and versions", async () => {
  const { "node_modules/bson": _bson, ...withoutBson } = LOADER.installed;
  const cases = [
    [{ ...LOADER.installed, "node_modules/left-pad": "1.3.0" }, LOADER_LINKS, {}, "extra node_modules/left-pad@1.3.0"],
    [withoutBson, LOADER_LINKS, {}, "missing node_modules/bson@7.3.1"],
    [{ ...LOADER.installed, "node_modules/pg": "8.21.0" }, LOADER_LINKS, {}, "drift node_modules/pg@8.21.0 (lockfile 8.23.1)"],
    [
      LOADER.installed,
      LOADER_LINKS,
      { "apps/migration-loader/node_modules/typescript": { version: "7.0.2" } },
      "denied apps/migration-loader/node_modules/typescript@7.0.2",
    ],
    [
      LOADER.installed,
      LOADER_LINKS,
      { "node_modules/pglite-2": { ...ALIASES["node_modules/pglite-2"], resolved: CANARY } },
      "denied node_modules/pglite-2@0.2.17 (package @electric-sql/pglite)",
    ],
    [
      LOADER.installed,
      LOADER_LINKS,
      { "node_modules/@typescript/native": ALIASES["node_modules/@typescript/native"] },
      "denied node_modules/@typescript/native@7.0.2 (package typescript)",
    ],
    [
      LOADER.installed,
      LOADER_LINKS,
      { "node_modules/pg": { version: "8.23.1", hasInstallScript: true, resolved: CANARY } },
      "install script node_modules/pg@8.23.1",
    ],
    [
      LOADER.installed,
      { ...LOADER_LINKS, "node_modules/@gogocash/api": "apps/api" },
      {},
      "link node_modules/@gogocash/api",
    ],
  ];
  for (const [installed, links, extra, needle] of cases) {
    const { code, stdout, stderr } = await runCli(LOADER_ARGS, { hidden: hiddenLockOf(installed, links, extra) });
    assert.equal(code, 1, needle);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(needle), `${needle} in ${stderr}`);
    assertValueFree(stderr);
  }
});

test("(h) the CLI exits 2 for usage errors and refused inputs", async () => {
  const usage = [[], ["--workspace"], ["--workspace", ""], [...LOADER_ARGS, "--os", "linux"], ["@gogocash/db"]];
  for (const argv of usage) {
    const { code, stdout } = await runCli(argv);
    assert.equal(code, 2, JSON.stringify(argv));
    assert.equal(stdout, "");
  }
  const refused = [
    [["--workspace", CANARY], {}, "UNKNOWN_WORKSPACE"],
    [LOADER_ARGS, { hidden: null }, "BAD_HIDDEN_LOCKFILE"],
    [LOADER_ARGS, { lock: { ...LOCK, lockfileVersion: 2 } }, "LOCKFILE_VERSION"],
    [LOADER_ARGS, { npmrc: `registry=https://${CANARY}.example.invalid/\n` }, "NPMRC_UNSUPPORTED"],
    [LOADER_ARGS, { npmrc: `legacy-peer-deps=true\n${CANARY}\n` }, "NPMRC_UNSUPPORTED"],
  ];
  for (const [argv, options, expectedCode] of refused) {
    const { code, stdout, stderr } = await runCli(argv, options);
    assert.equal(code, 2, expectedCode);
    assert.equal(stdout, "");
    assert.ok(stderr.includes(expectedCode), stderr);
    assert.ok(!stderr.includes(CANARY), stderr);
  }
  // Without .npmrc, legacy peer deps is off and peer edges count: still a valid run.
  const noNpmrc = await runCli(LOADER_ARGS, { npmrc: null });
  assert.equal(noNpmrc.code, 1);
  assert.match(noNpmrc.stderr, /^::error::install closure mismatch: missing /);
});

// --- import hygiene ---------------------------------------------------------

function importSpecifiers(source) {
  const specifiers = [];
  for (const pattern of [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g,
  ]) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers;
}

test("(i) both modules import only node: built-ins (the CLI also imports the library)", () => {
  const lib = readFileSync(LIB_SOURCE, "utf8");
  const cli = readFileSync(CLI_SOURCE, "utf8");
  const libImports = importSpecifiers(lib);
  const cliImports = importSpecifiers(cli);
  assert.ok(libImports.length > 0 && cliImports.length > 0);
  for (const specifier of libImports) assert.match(specifier, /^node:/, specifier);
  for (const specifier of cliImports) {
    if (specifier !== "./lib/install-closure.mjs") assert.match(specifier, /^node:/, specifier);
  }
  assert.ok(cliImports.includes("./lib/install-closure.mjs"));
  for (const source of [lib, cli]) {
    assert.doesNotMatch(source, /\brequire\s*\(|createRequire|\bimport\s*\(/);
  }
});
