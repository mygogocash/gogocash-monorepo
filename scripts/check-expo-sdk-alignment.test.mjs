import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  EAS_CONFIG_FILE,
  EXPO_SDK_ALIGNMENT_FILE,
  assertExpoSdkAlignedForProductionBuild,
  isReleaseBuild,
  resolveBuildProfile,
} from "./check-expo-sdk-alignment.mjs";

const aligned = {
  expoSdk: "58.0.22",
  pendingBeforeProductionBuild: {},
  heldBelowMatrix: {},
  proofsBeforeProductionBuild: {},
};

// The same shapes as apps/app/eas.json: store by default, internal profiles,
// and an internal profile on the production environment through `extends`.
const easConfig = {
  build: {
    development: { developmentClient: true, distribution: "internal" },
    preview: { distribution: "internal", environment: "preview" },
    closedtest: { environment: "preview" },
    production: { environment: "production" },
    "production-gototrack": { extends: "production", distribution: "internal" },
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

test("skips a run that is not an EAS build without reading anything", () => {
  assert.deepEqual(
    assertExpoSdkAlignedForProductionBuild({
      env: {},
      readFile: () => assert.fail("read a file outside an EAS build"),
    }),
    { checked: false, profile: null },
  );
});

test("does not gate internal builds off the production environment", () => {
  for (const profile of ["development", "preview"]) {
    assert.deepEqual(
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: profile },
        readFile: (filePath) => {
          assert.equal(filePath, EAS_CONFIG_FILE, "read the alignment file for an internal build");
          return JSON.stringify(easConfig);
        },
      }),
      { checked: false, profile },
    );
  }
});

test("refuses store builds and production-environment builds while a package is pending", () => {
  for (const profile of ["closedtest", "production", "production-gototrack"]) {
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env: { EAS_BUILD_PROFILE: profile },
          readFile: files({ alignment: pendingRouter }),
        }),
      /refusing a release build[\s\S]*58\.0\.22 matrix first: expo-router\./,
      profile,
    );
  }
});

test("refuses a release build while a proof is open", () => {
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: "production" },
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
      env: { EAS_BUILD_PROFILE: "production" },
      readFile: files({
        alignment: {
          ...aligned,
          heldBelowMatrix: { "react-native-svg": "pinned" },
        },
      }),
    }),
    { checked: true, profile: "production" },
  );
});

test("fails closed on an unknown profile, an extends loop or a bad alignment file", () => {
  const env = { EAS_BUILD_PROFILE: "production" };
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
      resolveBuildProfile(
        { build: { a: { extends: "b" }, b: { extends: "a" } } },
        "a",
      ),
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
        readFile: (filePath) =>
          filePath === EAS_CONFIG_FILE ? JSON.stringify(easConfig) : "{",
      }),
    SyntaxError,
  );
  for (const key of ["pendingBeforeProductionBuild", "proofsBeforeProductionBuild"]) {
    const { [key]: _removed, ...withoutKey } = aligned;
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env,
          readFile: files({ alignment: withoutKey }),
        }),
      new RegExp(`must have an object ${key}`),
    );
  }
});

test("resolveBuildProfile > a child's fields win over the profile it extends", () => {
  assert.deepEqual(resolveBuildProfile(easConfig, "production-gototrack"), {
    distribution: "internal",
    environment: "production",
  });
  assert.deepEqual(resolveBuildProfile(easConfig, "closedtest"), {
    distribution: "store",
    environment: "preview",
  });
  assert.equal(isReleaseBuild({ distribution: "internal", environment: "preview" }), false);
  assert.equal(isReleaseBuild({ distribution: "internal", environment: "production" }), true);
  assert.equal(isReleaseBuild({ distribution: "store", environment: "preview" }), true);
});

test("apps/app/eas.json > only development, preview and gototrack skip the gate", () => {
  const eas = JSON.parse(fs.readFileSync(EAS_CONFIG_FILE, "utf8"));
  const exempt = Object.keys(eas.build)
    .filter((name) => !isReleaseBuild(resolveBuildProfile(eas, name)))
    .sort();
  assert.deepEqual(
    exempt,
    ["development", "gototrack", "preview"],
    "a new profile skips the release gate: give it store distribution or the production environment, or review it here (#5161)",
  );
});

test("the committed alignment file has the shape this check reads", () => {
  const alignment = JSON.parse(fs.readFileSync(EXPO_SDK_ALIGNMENT_FILE, "utf8"));
  assert.match(alignment.expoSdk, /^\d+\.\d+\.\d+$/);
  for (const key of [
    "pendingBeforeProductionBuild",
    "heldBelowMatrix",
    "proofsBeforeProductionBuild",
  ]) {
    assert.equal(typeof alignment[key], "object", `${key} must be an object`);
    for (const [name, reason] of Object.entries(alignment[key])) {
      assert.ok(
        typeof reason === "string" && reason.trim().length > 0,
        `${key}.${name} needs a reason`,
      );
    }
  }
});

test("apps/app/package.json runs this check as its EAS pre-install hook", () => {
  // EAS Build reads lifecycle hooks only from the app's own package.json, the
  // one next to eas.json; the repo-root scripts are never consulted.
  const appPackageJson = JSON.parse(
    fs.readFileSync(new URL("../apps/app/package.json", import.meta.url), "utf8"),
  );
  assert.equal(
    appPackageJson.scripts?.["eas-build-pre-install"],
    "node ../../scripts/check-expo-sdk-alignment.mjs",
  );
});
