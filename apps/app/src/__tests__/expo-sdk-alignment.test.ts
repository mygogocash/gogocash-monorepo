import { spawnSync } from "node:child_process";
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

/**
 * Every lockfile copy of a package that the app can load: hoisted, nested under
 * a hoisted package, or under apps/app. Copies inside other workspaces
 * (apps/admin, apps/api, packages/*) never reach the mobile binary.
 */
function lockCopies(name: string): string[] {
  const suffix = `node_modules/${name}`;
  return Object.keys(lockPackages).filter(
    (lockPath) =>
      (lockPath.startsWith("node_modules/") ||
        lockPath.startsWith("apps/app/node_modules/")) &&
      (lockPath === suffix || lockPath.endsWith(`/${suffix}`)),
  );
}

/** Native packages outside the matrix that must also have a single copy. */
const NATIVE_CORE = [
  "expo",
  "expo-modules-autolinking",
  "expo-modules-core",
  "expo-modules-jsi",
  "react-native",
];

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

  it("package.json > given every matrix package the app declares > then it declares the matrix range unless the file lists it", () => {
    // The lockfile can sit on the matrix while package.json still admits an
    // older build, which a later install or dedupe may pick again. Declare the
    // range `expo install` writes; a package that cannot move yet is listed.
    const appPackage = readJson<{
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    }>(path.join(appRoot, "package.json"));
    const declared = {
      ...appPackage.devDependencies,
      ...appPackage.dependencies,
    };
    const offRange = Object.entries(declared)
      .filter(
        ([name, spec]) =>
          name in matrix && spec !== matrix[name] && !listed.includes(name),
      )
      .map(([name, spec]) => `${name} ${spec} (matrix ${matrix[name]})`)
      .sort();
    expect(
      offRange,
      "declared outside the Expo SDK matrix range: declare the matrix range, or list it in expo-sdk-alignment.json with a reason",
    ).toEqual([]);
  });

  it("matrix > given every matrix package and the native core > then the app can load one copy of it", () => {
    // A second copy hides behind the first: the alignment check above reads the
    // copy the app resolves, while a dependent such as expo-router loads its own
    // nested copy, and autolinking links only one of them.
    const duplicated = [...new Set([...Object.keys(matrix), ...NATIVE_CORE])]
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

  it("proofs > given the device proofs that hold release builds > then they are the reviewed set, each naming the platforms it covers", () => {
    // Deleting a proof unblocks release builds on both platforms, so it takes a
    // reviewed change here too, made with the record on #5161. A move of native
    // code inside a shipped runtime (react-native-screens 4.28.0 -> 4.30.1 in
    // 1.0.13) needs its device check listed here, not only in a PR body.
    // Both 1.0.13 proofs were recorded on #5161 on 9 Nov 2026 and deleted;
    // a later native move inside a shipped runtime adds its own entry here.
    const REVIEWED_PROOFS: Record<string, string[]> = {};
    const proofs = alignment.proofsBeforeProductionBuild;
    expect(Object.keys(proofs).sort()).toEqual(
      Object.keys(REVIEWED_PROOFS).sort(),
    );
    for (const [name, platforms] of Object.entries(REVIEWED_PROOFS)) {
      for (const platform of platforms) {
        expect(proofs[name], `${name} must name ${platform}`).toContain(
          platform,
        );
      }
    }
  });

  it("proofs > given every open proof > then the store release checklist names it", () => {
    // The checklist is what the founder follows before the first release build;
    // a proof only the JSON knows about is found when the build is refused.
    const checklist = fs.readFileSync(
      path.join(repoRoot, "docs/store-release-checklist.md"),
      "utf8",
    );
    const section =
      /^## Native build preconditions[^\n]*\n([\s\S]*?)(?=^## )/m.exec(
        checklist,
      )?.[1] ?? "";
    expect(
      section,
      "docs/store-release-checklist.md lost its Native build preconditions section",
    ).not.toBe("");
    const unnamed = Object.keys(alignment.proofsBeforeProductionBuild).filter(
      (name) => !section.includes(`\`${name}\``),
    );
    expect(
      unnamed,
      "an open proof in expo-sdk-alignment.json has no step under Native build preconditions in docs/store-release-checklist.md",
    ).toEqual([]);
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
  const pending = Object.keys(alignment.pendingBeforeProductionBuild).sort();
  const blocking =
    pending.length > 0 ||
    Object.keys(alignment.proofsBeforeProductionBuild).length > 0;

  /** The environment of an EAS build, without npm's own variables. */
  const easEnv = (extra: Record<string, string>): NodeJS.ProcessEnv => {
    const env: NodeJS.ProcessEnv = { ...process.env, EAS_BUILD: "true", ...extra };
    for (const key of Object.keys(env)) {
      if (key.startsWith("npm_")) delete env[key];
    }
    return env;
  };
  const runGuard = (extra: Record<string, string>, args: string[] = []) =>
    spawnSync(process.execPath, [guardScript, ...args], {
      cwd: appRoot,
      encoding: "utf8",
      env: easEnv(extra),
    });

  // Written by hand, not derived from the gate's resolver: a profile, or a
  // platform block, that changes whether a build is a release build has to
  // change this table in review.
  const RELEASE_BUILDS: Record<string, { android: boolean; ios: boolean }> = {
    development: { android: false, ios: false },
    preview: { android: false, ios: false },
    gototrack: { android: false, ios: false },
    closedtest: { android: true, ios: true },
    beta: { android: true, ios: true },
    "staging-gogopass": { android: true, ios: true },
    production: { android: true, ios: true },
    "production-closed": { android: true, ios: true },
    "production-push-internal": { android: true, ios: true },
    "production-gototrack": { android: true, ios: true },
    "production-gogopass": { android: true, ios: true },
  };

  it("eas.json > given every profile on each platform > then the gate matches the reviewed table", () => {
    const eas = readJson<{ build: Record<string, unknown> }>(
      path.join(appRoot, "eas.json"),
    );
    expect(Object.keys(eas.build).sort()).toEqual(
      Object.keys(RELEASE_BUILDS).sort(),
    );
    const gated = (profile: string, platform: string) =>
      !runGuard({ EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: platform })
        .stdout.includes("not gated");
    const actual = Object.fromEntries(
      Object.keys(RELEASE_BUILDS).map((profile) => [
        profile,
        { android: gated(profile, "android"), ios: gated(profile, "ios") },
      ]),
    );
    expect(
      actual,
      "a profile changed whether it builds a release binary: review the gate (#5161)",
    ).toEqual(RELEASE_BUILDS);
  });

  it("exit status > given the alignment file > then a release build fails while it blocks, and an internal one passes", () => {
    const release = runGuard({ EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "ios" });
    expect(release.status, release.stderr).toBe(blocking ? 1 : 0);
    if (blocking) expect(release.stderr).toMatch(/refusing a release build/);
    const internal = runGuard({ EAS_BUILD_PROFILE: "preview", EAS_BUILD_PLATFORM: "android" });
    expect(internal.status, internal.stderr).toBe(0);
  });

  it("--installed > given the installed tree > then it refuses exactly the packages the file lists as pending", () => {
    const result = runGuard(
      { EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "android" },
      ["--installed"],
    );
    if (pending.length === 0) {
      expect(result.status, result.stderr).toBe(0);
      return;
    }
    expect(result.status, result.stderr).toBe(1);
    const refused = /matrix: ([^\n]+)\.\n/.exec(result.stderr)?.[1].split(", ").sort();
    expect(refused).toEqual(pending);
  });

  it("eas-build-pre-install and eas-build-post-install > given EAS runs the app's own hooks > then each gate runs and its exit status decides the build", () => {
    // EAS Build runs `npm run <hook>` in the app directory and reads hooks only
    // from this package.json, never the repo root's.
    const npmRun = (hook: string, profile: string) =>
      spawnSync("npm", ["run", "--silent", hook], {
        cwd: appRoot,
        encoding: "utf8",
        env: easEnv({ EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: "android" }),
      });
    for (const [hook, refuses] of [
      ["eas-build-pre-install", blocking],
      ["eas-build-post-install", pending.length > 0],
    ] as const) {
      const preview = npmRun(hook, "preview");
      expect(preview.status, `${hook} preview: ${preview.stderr}`).toBe(0);
      expect(preview.stdout).toContain("[expo-sdk-alignment] preview: not gated");
      const production = npmRun(hook, "production");
      expect(production.status, `${hook} production: ${production.stderr}`).toBe(
        refuses ? 1 : 0,
      );
    }
  });
});
