import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Keeps apps/app/expo-sdk-alignment.json equal to the lockfile (#5161). Every
 * package in Expo's SDK matrix that the app resolves outside its matrix range
 * must be listed there with a reason, nothing else may be, and no matrix
 * package may have a second copy anywhere in the tree. The eas-build-pre-install
 * hook in apps/app/package.json runs scripts/check-expo-sdk-alignment.mjs, which
 * reads the file to refuse release EAS builds before the pending packages are
 * aligned, so a stale file would let a release binary through or block one for
 * nothing.
 */
type ExpoSdkAlignment = {
  expoSdk: string;
  pendingBeforeProductionBuild: Record<string, string>;
  heldBelowMatrix: Record<string, string>;
  proofsBeforeProductionBuild: Record<string, string>;
};

type LockPackages = Record<string, { version?: string }>;

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const repoRoot = path.resolve(appRoot, "../..");
const appRequire = createRequire(path.join(appRoot, "package.json"));
const guardScript = path.join(repoRoot, "scripts/check-expo-sdk-alignment.mjs");

const readJson = <T>(file: string): T =>
  JSON.parse(fs.readFileSync(file, "utf8")) as T;

const alignment = readJson<ExpoSdkAlignment>(
  path.join(appRoot, "expo-sdk-alignment.json"),
);
const lockPackages =
  readJson<{ packages: LockPackages }>(path.join(repoRoot, "package-lock.json"))
    .packages;
const installedExpo = appRequire.resolve("expo/package.json");
const matrix = readJson<Record<string, string>>(
  path.join(path.dirname(installedExpo), "bundledNativeModules.json"),
);

/** Every lockfile copy of a package, nested or hoisted. */
function lockCopies(name: string): string[] {
  const suffix = `node_modules/${name}`;
  return Object.keys(lockPackages).filter(
    (lockPath) => lockPath === suffix || lockPath.endsWith(`/${suffix}`),
  );
}

/** The version the app resolves: its own nested copy first, then the hoisted one. */
function appVersion(name: string): string | null {
  for (const lockPath of [`apps/app/node_modules/${name}`, `node_modules/${name}`]) {
    const version = lockPackages[lockPath]?.version;
    if (version) return version;
  }
  return null;
}

/** The three range shapes the matrix uses: exact, ~x.y.z and ^x.y.z. */
function satisfiesMatrixRange(version: string, range: string): boolean {
  const rangeMatch = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!rangeMatch) {
    throw new Error(
      `unsupported matrix range ${JSON.stringify(range)}: widen satisfiesMatrixRange deliberately`,
    );
  }
  const versionMatch = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!versionMatch) return false;
  const [, operator, ...bound] = rangeMatch;
  const [major, minor, patch] = versionMatch.slice(1).map(Number);
  const [boundMajor, boundMinor, boundPatch] = bound.map(Number);
  const order =
    major - boundMajor || minor - boundMinor || patch - boundPatch;
  if (operator === "") return order === 0;
  if (order < 0) return false;
  if (operator === "~") return major === boundMajor && minor === boundMinor;
  if (boundMajor > 0) return major === boundMajor;
  return boundMinor > 0
    ? major === 0 && minor === boundMinor
    : major === 0 && minor === 0 && patch === boundPatch;
}

const outsideMatrix = Object.entries(matrix)
  .filter(([name, range]) => {
    const version = appVersion(name);
    return version !== null && !satisfiesMatrixRange(version, range);
  })
  .map(([name]) => name)
  .sort();
const listed = [
  ...Object.keys(alignment.pendingBeforeProductionBuild),
  ...Object.keys(alignment.heldBelowMatrix),
].sort();

describe("Expo SDK alignment > apps/app/expo-sdk-alignment.json", () => {
  it("expoSdk > given the locked and installed expo > then the file names its version", () => {
    expect(appVersion("expo")).toBe(alignment.expoSdk);
    expect(readJson<{ version: string }>(installedExpo).version).toBe(
      alignment.expoSdk,
    );
  });

  it("matrix > given every package the app resolves outside its range > then the file lists it", () => {
    const unlisted = outsideMatrix.filter((name) => !listed.includes(name));
    expect(
      unlisted,
      "outside the Expo SDK matrix: align it, or list it in expo-sdk-alignment.json with a reason",
    ).toEqual([]);
  });

  it("matrix > given every listed package > then it is still outside its range", () => {
    const stale = listed.filter((name) => !outsideMatrix.includes(name));
    expect(
      stale,
      "listed in expo-sdk-alignment.json but now on the matrix or not installed: delete the entry",
    ).toEqual([]);
  });

  it("matrix > given every matrix package > then the tree holds one copy of it", () => {
    // A second copy hides behind the first: the alignment check above reads the
    // copy the app resolves, while a dependent such as expo-router loads its own
    // nested copy, and autolinking links only one of them.
    const duplicated = Object.keys(matrix)
      .map((name) => ({ name, copies: lockCopies(name) }))
      .filter(({ copies }) => copies.length > 1);
    expect(
      duplicated,
      "a second copy of an Expo SDK matrix package: align its dependents together (#5161)",
    ).toEqual([]);
  });

  it("held > given the packages kept below the matrix > then they are the reviewed set", () => {
    // Moving a pending package here would unblock release builds; it needs a
    // reviewed reason, not just a different list.
    expect(Object.keys(alignment.heldBelowMatrix).sort()).toEqual([
      "react-native-reanimated",
      "react-native-safe-area-context",
      "react-native-svg",
    ]);
    const pendingAndHeld = Object.keys(
      alignment.pendingBeforeProductionBuild,
    ).filter((name) => name in alignment.heldBelowMatrix);
    expect(pendingAndHeld).toEqual([]);
    for (const list of [
      alignment.pendingBeforeProductionBuild,
      alignment.heldBelowMatrix,
      alignment.proofsBeforeProductionBuild,
    ]) {
      for (const reason of Object.values(list)) {
        expect(reason.trim().length).toBeGreaterThan(0);
      }
    }
  });

  it("satisfiesMatrixRange > given each range shape > then it follows npm semver", () => {
    expect(satisfiesMatrixRange("58.0.29", "~58.0.29")).toBe(true);
    expect(satisfiesMatrixRange("58.0.30", "~58.0.29")).toBe(true);
    expect(satisfiesMatrixRange("58.1.0", "~58.0.29")).toBe(false);
    expect(satisfiesMatrixRange("58.0.28", "~58.0.29")).toBe(false);
    expect(satisfiesMatrixRange("4.7.1", "4.7.1")).toBe(true);
    expect(satisfiesMatrixRange("4.7.0", "4.7.1")).toBe(false);
    expect(satisfiesMatrixRange("15.4.0", "^15.0.3")).toBe(true);
    expect(satisfiesMatrixRange("16.0.0", "^15.0.3")).toBe(false);
    expect(satisfiesMatrixRange("0.2.9", "^0.2.7")).toBe(true);
    expect(satisfiesMatrixRange("0.3.0", "^0.2.7")).toBe(false);
    expect(satisfiesMatrixRange("58.0.30-canary.1", "~58.0.29")).toBe(false);
    expect(() => satisfiesMatrixRange("1.0.0", ">=1.0.0")).toThrow(
      /unsupported matrix range/,
    );
  });
});

describe("Expo SDK alignment > the release build gate", () => {
  const profileOutput = (profile: string) =>
    spawnSync(process.execPath, [guardScript], {
      cwd: appRoot,
      encoding: "utf8",
      env: { ...process.env, EAS_BUILD_PROFILE: profile },
    });

  it("eas.json > given every build profile > then only the internal, non-production ones skip the gate", () => {
    const eas = readJson<{ build: Record<string, unknown> }>(
      path.join(appRoot, "eas.json"),
    );
    const ungated = Object.keys(eas.build)
      .filter((profile) => profileOutput(profile).stdout.includes("not gated"))
      .sort();
    expect(
      ungated,
      "a new profile skips the release gate: give it store distribution or the production environment, or review it in scripts/check-expo-sdk-alignment.test.mjs (#5161)",
    ).toEqual(["development", "gototrack", "preview"]);
  });

  it("eas-build-pre-install > given EAS runs the app's own hook > then the gate runs", () => {
    // EAS Build runs `npm run eas-build-pre-install` in the app directory and
    // reads hooks only from this package.json, never the repo root's.
    const env: NodeJS.ProcessEnv = { ...process.env, EAS_BUILD_PROFILE: "preview" };
    for (const key of Object.keys(env)) {
      if (key.startsWith("npm_")) delete env[key];
    }
    const output = execFileSync("npm", ["run", "--silent", "eas-build-pre-install"], {
      cwd: appRoot,
      encoding: "utf8",
      env,
    });
    expect(output).toContain("[expo-sdk-alignment] preview: not gated");
  });
});
