import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/**
 * Keeps apps/app/expo-sdk-alignment.json equal to the installed tree (#5161).
 * Every package in Expo's SDK matrix that is installed outside its matrix range
 * must be listed there with a reason, and nothing else may be. The file is what
 * scripts/check-expo-sdk-alignment.mjs reads to refuse production EAS builds
 * before the pending packages are aligned, so a stale file would let a store
 * binary through or block one for nothing.
 */
type ExpoSdkAlignment = {
  expoSdk: string;
  pendingBeforeProductionBuild: Record<string, string>;
  heldBelowMatrix: Record<string, string>;
  proofsBeforeProductionBuild: Record<string, string>;
};

const appRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const repoRoot = path.resolve(appRoot, "../..");
const appRequire = createRequire(path.join(appRoot, "package.json"));

const alignment = JSON.parse(
  fs.readFileSync(path.join(appRoot, "expo-sdk-alignment.json"), "utf8"),
) as ExpoSdkAlignment;
const matrix = JSON.parse(
  fs.readFileSync(
    path.join(
      path.dirname(appRequire.resolve("expo/package.json")),
      "bundledNativeModules.json",
    ),
    "utf8",
  ),
) as Record<string, string>;

/** The version Node loads from apps/app, or null when it is not installed. */
function installedVersion(name: string): string | null {
  for (const base of [appRoot, repoRoot]) {
    const manifest = path.join(base, "node_modules", name, "package.json");
    if (fs.existsSync(manifest)) {
      return (JSON.parse(fs.readFileSync(manifest, "utf8")) as { version: string })
        .version;
    }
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
    const version = installedVersion(name);
    return version !== null && !satisfiesMatrixRange(version, range);
  })
  .map(([name]) => name)
  .sort();
const listed = [
  ...Object.keys(alignment.pendingBeforeProductionBuild),
  ...Object.keys(alignment.heldBelowMatrix),
].sort();

describe("Expo SDK alignment > apps/app/expo-sdk-alignment.json", () => {
  it("expoSdk > given the installed expo > then the file names its version", () => {
    expect(alignment.expoSdk).toBe(installedVersion("expo"));
  });

  it("matrix > given every installed package outside its range > then the file lists it", () => {
    const unlisted = outsideMatrix.filter((name) => !listed.includes(name));
    expect(
      unlisted,
      "outside the Expo SDK matrix: align it, or list it in expo-sdk-alignment.json with a reason",
    ).toEqual([]);
  });

  it("matrix > given every listed package > then it is still installed outside its range", () => {
    const stale = listed.filter((name) => !outsideMatrix.includes(name));
    expect(
      stale,
      "listed in expo-sdk-alignment.json but now on the matrix or not installed: delete the entry",
    ).toEqual([]);
  });

  it("entries > given the three lists > then no package is both pending and held, and every entry gives a reason", () => {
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
