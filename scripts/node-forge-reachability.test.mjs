// CVE-2026-85393 (GHSA-86w9-cpqp-85rv) — mechanical re-derivation of the
// node-forge Trivy waiver.
//
// WHY THIS EXISTS
//
// node-forge <= 1.4.0 accepts a forged RSA PKCS#1 v1.5 signature, and no fixed
// release exists. .trivyignore.yaml accepts the exact 1.4.0 copy because it is
// reached only by Expo developer and build tooling, and because neither app
// enables expo-updates code signing, so no update manifest signature is ever
// verified with it. This suite is that derivation, rerun on every
// security/Trivy job: if a new parent, a second copy or code signing appears,
// CI fails before the waiver can hide the new exposure.
//
// Zero-dependency `node:test` so Depot can run it before `npm ci`.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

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

test("the lockfile holds exactly the waived node-forge 1.4.0 copy", () => {
  assert.deepEqual(
    copiesOf(lockPackages(), "node-forge"),
    [{ path: "node_modules/node-forge", version: "1.4.0" }],
    "a different or second node-forge copy needs its own review; do not widen the CVE-2026-85393 waiver to it",
  );
});

test("only Expo tooling depends on node-forge", () => {
  const packages = lockPackages();
  assert.deepEqual(
    dependentsOf(packages, "node-forge"),
    ["node_modules/@expo/cli", "node_modules/@expo/code-signing-certificates"],
    "a new node-forge dependent may verify member-supplied signatures; re-derive reachability before keeping the waiver",
  );
  assert.deepEqual(
    dependentsOf(packages, "@expo/code-signing-certificates"),
    ["node_modules/@expo/cli", "node_modules/expo-updates"],
    "a new @expo/code-signing-certificates dependent changes where node-forge verifies signatures",
  );
});

test("neither app enables expo-updates code signing", () => {
  for (const config of [
    "apps/app/app.config.js",
    "apps/admin-native/app.config.js",
  ]) {
    assert.doesNotMatch(
      read(config),
      /codeSigning(Certificate|Metadata)/,
      `${config} enables expo-updates code signing, which verifies manifest signatures with node-forge; the CVE-2026-85393 waiver no longer holds`,
    );
  }
});

test("API and admin manifests do not declare node-forge or Expo tooling", () => {
  for (const workspace of ["apps/api", "apps/admin"]) {
    const pkg = JSON.parse(read(`${workspace}/package.json`));
    for (const field of [
      "dependencies",
      "devDependencies",
      "optionalDependencies",
    ]) {
      for (const name of [
        "node-forge",
        "@expo/code-signing-certificates",
        "@expo/cli",
        "expo-updates",
      ]) {
        assert.equal(
          pkg[field]?.[name],
          undefined,
          `${workspace} ${field} must not depend on ${name}`,
        );
      }
    }
  }
});

test("the waiver is exact and expires no later than its reviewed date", () => {
  const policy = read(".trivyignore.yaml");
  const entry =
    /^ {2}- id: CVE-2026-85393\n {4}purls:\n((?: {6}- "[^"]+"\n)+) {4}expired_at: (\S+)$/m.exec(
      policy,
    );
  assert.ok(entry, "the CVE-2026-85393 entry must stay in canonical form");
  assert.deepEqual(
    [...entry[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]),
    ["pkg:npm/node-forge@1.4.0"],
    "the waiver must stay scoped to the exact reviewed version",
  );
  assert.ok(
    Date.parse(entry[2]) <= Date.parse("2026-10-16"),
    "extending the waiver past 2026-10-16 needs a fresh reachability review in the statement and here",
  );
});
