import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  EXPO_SDK_ALIGNMENT_FILE,
  assertExpoSdkAlignedForProductionBuild,
} from "./check-expo-sdk-alignment.mjs";
import { PRODUCTION_BUILD_PROFILES } from "./validate-production-mobile-build-env.mjs";

const aligned = {
  expoSdk: "58.0.22",
  pendingBeforeProductionBuild: {},
  heldBelowMatrix: {},
  proofsBeforeProductionBuild: {},
};

function fileWith(alignment) {
  return (filePath) => {
    assert.equal(filePath, EXPO_SDK_ALIGNMENT_FILE);
    return JSON.stringify(alignment);
  };
}

test("skips preview and development builds without reading the alignment file", () => {
  for (const profile of ["preview", "development", ""]) {
    assert.deepEqual(
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: profile },
        readFile: () => assert.fail("read the alignment file for a non-production build"),
      }),
      { checked: false, profile: profile || null },
    );
  }
});

test("refuses every store profile while a package is pending alignment", () => {
  assert.deepEqual(
    [...PRODUCTION_BUILD_PROFILES].sort(),
    ["production", "production-closed", "production-gogopass"],
  );
  for (const profile of PRODUCTION_BUILD_PROFILES) {
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env: { EAS_BUILD_PROFILE: profile },
          readFile: fileWith({
            ...aligned,
            pendingBeforeProductionBuild: { "expo-router": "matrix ~58.0.29" },
          }),
        }),
      /refusing a production build[\s\S]*58\.0\.22 matrix first: expo-router\./,
    );
  }
});

test("refuses a production build while a proof is open", () => {
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env: { EAS_BUILD_PROFILE: "production" },
        readFile: fileWith({
          ...aligned,
          proofsBeforeProductionBuild: {
            "android-expo-modules-v2-runtime": "javap or a release smoke",
          },
        }),
      }),
    /Run these proofs first: android-expo-modules-v2-runtime\./,
  );
});

test("allows a production build once nothing is pending; held packages do not block", () => {
  assert.deepEqual(
    assertExpoSdkAlignedForProductionBuild({
      env: { EAS_BUILD_PROFILE: "production" },
      readFile: fileWith({
        ...aligned,
        heldBelowMatrix: { "react-native-svg": "pinned until a device build" },
      }),
    }),
    { checked: true, profile: "production" },
  );
});

test("fails closed when the alignment file is unreadable or malformed", () => {
  const env = { EAS_BUILD_PROFILE: "production" };
  assert.throws(
    () =>
      assertExpoSdkAlignedForProductionBuild({
        env,
        readFile: () => {
          throw new Error("ENOENT: no such file");
        },
      }),
    /ENOENT/,
  );
  assert.throws(
    () => assertExpoSdkAlignedForProductionBuild({ env, readFile: () => "{" }),
    SyntaxError,
  );
  for (const key of ["pendingBeforeProductionBuild", "proofsBeforeProductionBuild"]) {
    const { [key]: _removed, ...withoutKey } = aligned;
    assert.throws(
      () =>
        assertExpoSdkAlignedForProductionBuild({
          env,
          readFile: fileWith(withoutKey),
        }),
      new RegExp(`must have an object ${key}`),
    );
  }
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

test("eas-build-pre-install runs the check on every EAS build", () => {
  const source = fs.readFileSync(
    new URL("./eas-build-pre-install.mjs", import.meta.url),
    "utf8",
  );
  assert.match(
    source,
    /^assertExpoSdkAlignedForProductionBuild\(\{ env: process\.env \}\);$/m,
  );
});
