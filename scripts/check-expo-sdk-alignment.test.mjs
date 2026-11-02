import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EAS_CONFIG_FILE,
  EXPO_SDK_ALIGNMENT_FILE,
  REVIEWED_HELD,
  assertExpoSdkAlignedForProductionBuild,
  isReleaseBuild,
  resolveBuildProfile,
  satisfiesMatrixRange,
} from "./check-expo-sdk-alignment.mjs";

const scriptFile = fileURLToPath(new URL("./check-expo-sdk-alignment.mjs", import.meta.url));

const aligned = {
  expoSdk: "58.0.22",
  pendingBeforeProductionBuild: {},
  heldBelowMatrix: {},
  proofsBeforeProductionBuild: {},
};

// The shapes apps/app/eas.json uses: store by default, internal profiles, an
// internal profile on the production environment through `extends`, and
// production-push-internal's per-platform distribution blocks.
const easConfig = {
  build: {
    development: { developmentClient: true, distribution: "internal" },
    preview: { distribution: "internal", environment: "preview" },
    closedtest: { environment: "preview" },
    production: { environment: "production" },
    "production-gototrack": { extends: "production", distribution: "internal" },
    "production-push-internal": {
      extends: "production",
      android: { distribution: "internal" },
      ios: { distribution: "store" },
    },
  },
};

function files({ eas = easConfig, alignment = aligned } = {}) {
  return (filePath) => {
    if (filePath === EAS_CONFIG_FILE) return JSON.stringify(eas);
    assert.equal(filePath, EXPO_SDK_ALIGNMENT_FILE);
    return JSON.stringify(alignment);
  };
}

const pendingRouter = {
  ...aligned,
  pendingBeforeProductionBuild: { "expo-router": "matrix ~58.0.29" },
};

test("skips a run outside EAS without reading anything, and says so", () => {
  assert.deepEqual(
    assertExpoSdkAlignedForProductionBuild({
      env: {},
      readFile: () => assert.fail("read a file outside an EAS build"),
    }),
    { checked: false, profile: null },
  );
});

test("fails closed when EAS is building but names no profile", () => {
  for (const EAS_BUILD of ["true", "1"]) {
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env: { EAS_BUILD, EAS_BUILD_PROFILE: " " },
          readFile: files(),
        }),
      /EAS_BUILD is set but EAS_BUILD_PROFILE is empty/,
    );
  }
});

test("does not gate internal builds off the production environment", () => {
  for (const profile of ["development", "preview"]) {
    for (const platform of ["android", "ios", ""]) {
      assert.deepEqual(
        assertExpoSdkAlignedForProductionBuild({
          env: { EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: platform },
          readFile: (filePath) => {
            assert.equal(filePath, EAS_CONFIG_FILE, "read the alignment file for an internal build");
            return JSON.stringify(easConfig);
          },
        }),
        { checked: false, profile },
      );
    }
  }
});

test("refuses store builds and production-environment builds while a package is pending", () => {
  for (const profile of ["closedtest", "production", "production-gototrack", "production-push-internal"]) {
    for (const platform of ["android", "ios"]) {
      assert.throws(
        () =>
          assertExpoSdkAlignedForProductionBuild({
            env: { EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: platform },
            readFile: files({ alignment: pendingRouter }),
          }),
        /refusing a release build[\s\S]*58\.0\.22 matrix first: expo-router\./,
        `${profile}/${platform}`,
      );
    }
  }
});

test("refuses a release build while a proof is open", () => {
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "ios" },
        readFile: files({
          alignment: {
            ...aligned,
            proofsBeforeProductionBuild: {
              "android-expo-modules-v2-runtime": "a minified release smoke",
            },
          },
        }),
      }),
    /Run these proofs first: android-expo-modules-v2-runtime\./,
  );
});

test("allows a release build once nothing is pending; held packages do not block", () => {
  assert.deepEqual(
    assertExpoSdkAlignedForProductionBuild({
      env: { EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "android" },
      readFile: files({
        alignment: { ...aligned, heldBelowMatrix: { "react-native-svg": "pinned" } },
      }),
    }),
    { checked: true, profile: "production" },
  );
});

test("fails closed on an unknown profile, an extends loop or a bad alignment file", () => {
  const env = { EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "android" };
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: "release-candidate" },
        readFile: files(),
      }),
    /eas\.json has no build profile "release-candidate"/,
  );
  assert.throws(
    () =>
      resolveBuildProfile({ build: { a: { extends: "b" }, b: { extends: "a" } } }, "a", "ios"),
    /extends itself/,
  );
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env,
        readFile: (filePath) => {
          if (filePath === EAS_CONFIG_FILE) return JSON.stringify(easConfig);
          throw new Error("ENOENT: no such file");
        },
      }),
    /ENOENT/,
  );
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env,
        readFile: (filePath) => (filePath === EAS_CONFIG_FILE ? JSON.stringify(easConfig) : "{"),
      }),
    SyntaxError,
  );
  for (const key of ["pendingBeforeProductionBuild", "proofsBeforeProductionBuild"]) {
    const { [key]: _removed, ...withoutKey } = aligned;
    assert.throws(
      () => assertExpoSdkAlignedForProductionBuild({ env, readFile: files({ alignment: withoutKey }) }),
      new RegExp(`must have an object ${key}`),
    );
  }
});

test("resolveBuildProfile > merges like @expo/eas-json: extends child over parent, then the platform block over the common fields", () => {
  assert.deepEqual(resolveBuildProfile(easConfig, "production-gototrack", "android"), {
    distribution: "internal",
    environment: "production",
  });
  assert.deepEqual(resolveBuildProfile(easConfig, "closedtest", "ios"), {
    distribution: "store",
    environment: "preview",
  });
  assert.deepEqual(resolveBuildProfile(easConfig, "production-push-internal", "android"), {
    distribution: "internal",
    environment: "production",
  });
  assert.deepEqual(resolveBuildProfile(easConfig, "production-push-internal", "ios"), {
    distribution: "store",
    environment: "production",
  });
  const overridden = {
    build: {
      base: { distribution: "internal", environment: "preview", ios: { distribution: "store" } },
      // A parent's platform block still beats a child's common field.
      child: { extends: "base", distribution: "internal" },
      gototrack: { distribution: "internal", android: { environment: "production" } },
    },
  };
  assert.equal(resolveBuildProfile(overridden, "base", "ios").distribution, "store");
  assert.equal(resolveBuildProfile(overridden, "child", "ios").distribution, "store");
  assert.equal(resolveBuildProfile(overridden, "child", "android").distribution, "internal");
  assert.equal(resolveBuildProfile(overridden, "gototrack", "android").environment, "production");
  assert.equal(resolveBuildProfile(overridden, "gototrack", "ios").environment, null);
  assert.equal(isReleaseBuild({ distribution: "internal", environment: "preview" }), false);
  assert.equal(isReleaseBuild({ distribution: "internal", environment: "production" }), true);
  assert.equal(isReleaseBuild({ distribution: "store", environment: "preview" }), true);
});

test("a platform block that turns an internal profile into a release build is gated", () => {
  const eas = {
    build: {
      preview: { distribution: "internal", environment: "preview", ios: { distribution: "store" } },
      gototrack: { distribution: "internal", android: { environment: "production" } },
    },
  };
  const refuse = (profile, platform) =>
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env: { EAS_BUILD_PROFILE: profile, EAS_BUILD_PLATFORM: platform },
          readFile: files({ eas, alignment: pendingRouter }),
        }),
      /refusing a release build/,
      `${profile}/${platform || "no platform"}`,
    );
  refuse("preview", "ios");
  refuse("gototrack", "android");
  // Without a platform, either platform's release build gates the profile.
  refuse("preview", "");
  refuse("gototrack", "");
  assert.deepEqual(
    assertExpoSdkAlignedForProductionBuild({
      env: { EAS_BUILD_PROFILE: "preview", EAS_BUILD_PLATFORM: "android" },
      readFile: files({ eas, alignment: pendingRouter }),
    }),
    { checked: false, profile: "preview" },
  );
});

test("satisfiesMatrixRange > given each range shape in the matrix > then it follows npm semver", () => {
  assert.equal(satisfiesMatrixRange("58.0.29", "~58.0.29"), true);
  assert.equal(satisfiesMatrixRange("58.0.30", "~58.0.29"), true);
  assert.equal(satisfiesMatrixRange("58.1.0", "~58.0.29"), false);
  assert.equal(satisfiesMatrixRange("58.0.28", "~58.0.29"), false);
  assert.equal(satisfiesMatrixRange("4.7.1", "4.7.1"), true);
  assert.equal(satisfiesMatrixRange("4.7.0", "4.7.1"), false);
  assert.equal(satisfiesMatrixRange("15.4.0", "^15.0.3"), true);
  assert.equal(satisfiesMatrixRange("16.0.0", "^15.0.3"), false);
  assert.equal(satisfiesMatrixRange("0.2.9", "^0.2.7"), true);
  assert.equal(satisfiesMatrixRange("0.3.0", "^0.2.7"), false);
  assert.equal(satisfiesMatrixRange("58.0.30-canary.1", "~58.0.29"), false);
  assert.throws(() => satisfiesMatrixRange("1.0.0", ">=1.0.0"), /unsupported matrix range/);
});

test("the committed alignment file has the shape this check reads, and holds only the reviewed set", () => {
  const alignment = JSON.parse(fs.readFileSync(EXPO_SDK_ALIGNMENT_FILE, "utf8"));
  assert.match(alignment.expoSdk, /^\d+\.\d+\.\d+$/);
  for (const key of ["pendingBeforeProductionBuild", "heldBelowMatrix", "proofsBeforeProductionBuild"]) {
    assert.equal(typeof alignment[key], "object", `${key} must be an object`);
    for (const [name, reason] of Object.entries(alignment[key])) {
      assert.ok(typeof reason === "string" && reason.trim().length > 0, `${key}.${name} needs a reason`);
    }
  }
  assert.deepEqual(Object.keys(alignment.heldBelowMatrix).sort(), [...REVIEWED_HELD].sort());
});

test("apps/app/package.json runs the check before and after npm ci", () => {
  // EAS Build reads lifecycle hooks only from the app's own package.json, the
  // one next to eas.json; the repo-root scripts are never consulted.
  const appPackageJson = JSON.parse(
    fs.readFileSync(new URL("../apps/app/package.json", import.meta.url), "utf8"),
  );
  assert.equal(
    appPackageJson.scripts?.["eas-build-pre-install"],
    "node ../../scripts/check-expo-sdk-alignment.mjs",
  );
  assert.equal(
    appPackageJson.scripts?.["eas-build-post-install"],
    "node ../../scripts/check-expo-sdk-alignment.mjs --installed",
  );
});

// The CLI is what EAS executes, and EAS fails a build only on its exit status.
// Each case copies the script into a throwaway repo layout with fixture files,
// because the script finds apps/app relative to its own location.
function fixtureRepo({ eas = easConfig, alignment = aligned, installed = {}, matrix = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "expo-sdk-alignment-"));
  fs.mkdirSync(path.join(root, "scripts"));
  fs.mkdirSync(path.join(root, "apps/app"), { recursive: true });
  fs.copyFileSync(scriptFile, path.join(root, "scripts/check-expo-sdk-alignment.mjs"));
  fs.writeFileSync(path.join(root, "apps/app/eas.json"), JSON.stringify(eas));
  fs.writeFileSync(path.join(root, "apps/app/expo-sdk-alignment.json"), JSON.stringify(alignment));
  const write = (name, manifest) => {
    const dir = path.join(root, "node_modules", name);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(manifest));
    return dir;
  };
  if (Object.keys(matrix).length > 0) {
    const expoDir = write("expo", { name: "expo", version: alignment.expoSdk });
    fs.writeFileSync(path.join(expoDir, "bundledNativeModules.json"), JSON.stringify(matrix));
  }
  for (const [name, version] of Object.entries(installed)) write(name, { name, version });
  return root;
}

function runCli(root, env, args = [], scriptPath = path.join(root, "scripts/check-expo-sdk-alignment.mjs")) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: path.join(root, "apps/app"),
    encoding: "utf8",
    env: { PATH: process.env.PATH, ...env },
  });
  return { status: result.status, out: `${result.stdout}${result.stderr}` };
}

test("CLI > exits non-zero for a refused release build, through a real or a symlinked path", () => {
  const root = fixtureRepo({ alignment: pendingRouter });
  const env = { EAS_BUILD: "true", EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "ios" };
  const direct = runCli(root, env);
  assert.equal(direct.status, 1, direct.out);
  assert.match(direct.out, /refusing a release build/);
  const link = `${root}-link`;
  fs.symlinkSync(root, link);
  const viaLink = runCli(root, env, [], path.join(link, "scripts/check-expo-sdk-alignment.mjs"));
  assert.equal(viaLink.status, 1, viaLink.out);
  assert.match(viaLink.out, /refusing a release build/);
});

test("CLI > prints one line and exits 0 for every branch it does not refuse", () => {
  const root = fixtureRepo({ alignment: pendingRouter });
  const preview = runCli(root, { EAS_BUILD: "true", EAS_BUILD_PROFILE: "preview", EAS_BUILD_PLATFORM: "android" });
  assert.equal(preview.status, 0, preview.out);
  assert.match(preview.out, /\[expo-sdk-alignment\] preview: not gated/);
  const outside = runCli(root, {});
  assert.equal(outside.status, 0, outside.out);
  assert.match(outside.out, /\[expo-sdk-alignment\] not an EAS build/);
  const allowed = runCli(fixtureRepo(), { EAS_BUILD: "true", EAS_BUILD_PROFILE: "production" });
  assert.equal(allowed.status, 0, allowed.out);
  assert.match(allowed.out, /\[expo-sdk-alignment\] production: on the Expo SDK 58\.0\.22 matrix/);
});

test("CLI > fails closed on an EAS build without a profile and on an unknown argument", () => {
  const root = fixtureRepo();
  const noProfile = runCli(root, { EAS_BUILD: "true" });
  assert.equal(noProfile.status, 1, noProfile.out);
  assert.match(noProfile.out, /EAS_BUILD_PROFILE is empty/);
  const typo = runCli(root, { EAS_BUILD_PROFILE: "production" }, ["--instaled"]);
  assert.equal(typo.status, 1, typo.out);
  assert.match(typo.out, /unknown argument "--instaled"/);
});

test("CLI --installed > refuses a release build when the installed tree is off the matrix outside the reviewed held set", () => {
  const matrix = {
    "expo-router": "~58.0.29",
    "react-native-svg": "15.16.0",
    "expo-image": "~58.0.18",
  };
  const env = { EAS_BUILD: "true", EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "android" };
  // The archived file says nothing is pending, but the tree still has the old router.
  const stale = runCli(
    fixtureRepo({
      matrix,
      installed: { "expo-router": "58.0.17", "react-native-svg": "15.15.5", "expo-image": "58.0.18" },
    }),
    env,
    ["--installed"],
  );
  assert.equal(stale.status, 1, stale.out);
  assert.match(stale.out, /refusing a release build[\s\S]*installed outside the Expo SDK 58\.0\.22 matrix: expo-router\./);
  const heldOnly = runCli(
    fixtureRepo({
      matrix,
      installed: { "expo-router": "58.0.29", "react-native-svg": "15.15.5", "expo-image": "58.0.19" },
    }),
    env,
    ["--installed"],
  );
  assert.equal(heldOnly.status, 0, heldOnly.out);
  assert.match(heldOnly.out, /installed tree is on the Expo SDK 58\.0\.22 matrix/);
  const preview = runCli(
    fixtureRepo({ matrix, installed: { "expo-router": "58.0.17" } }),
    { EAS_BUILD: "true", EAS_BUILD_PROFILE: "preview", EAS_BUILD_PLATFORM: "android" },
    ["--installed"],
  );
  assert.equal(preview.status, 0, preview.out);
  assert.match(preview.out, /preview: not gated/);
});

test("CLI --installed > fails closed when the installed expo is missing", () => {
  const result = runCli(
    fixtureRepo(),
    { EAS_BUILD: "true", EAS_BUILD_PROFILE: "production", EAS_BUILD_PLATFORM: "ios" },
    ["--installed"],
  );
  assert.equal(result.status, 1, result.out);
  assert.match(result.out, /expo is not installed/);
});
