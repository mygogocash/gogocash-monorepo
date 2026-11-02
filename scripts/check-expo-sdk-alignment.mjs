#!/usr/bin/env node
/**
 * Release EAS builds refuse to start while apps/app/expo-sdk-alignment.json
 * lists a package that must move onto the Expo SDK matrix, or a proof that must
 * run, before the first release binary of the current runtime (#5161).
 *
 * runtimeVersion follows appVersion. A release binary built before the
 * alignment would carry older native code than a later binary of the same
 * runtime, and OTAs built from the aligned JS would reach both.
 *
 * A release build is a store build, or any build on the production EAS
 * environment, with the profile's `extends` applied from apps/app/eas.json. A
 * profile missing from eas.json fails closed. Internal builds on other
 * environments (development, preview, gototrack today) are not gated: the
 * proofs need them.
 *
 * EAS runs lifecycle hooks only from the app's own package.json, so
 * apps/app/package.json runs this file as its eas-build-pre-install script,
 * before npm ci. It imports only Node built-ins and reads the alignment file as
 * archived for the build. The app suite
 * (apps/app/src/__tests__/expo-sdk-alignment.test.ts) keeps that file equal to
 * the installed tree.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const appDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../apps/app",
);
export const EXPO_SDK_ALIGNMENT_FILE = path.join(appDir, "expo-sdk-alignment.json");
export const EAS_CONFIG_FILE = path.join(appDir, "eas.json");

const BLOCKING_KEYS = [
  "pendingBeforeProductionBuild",
  "proofsBeforeProductionBuild",
];

/** The two fields the gate reads, with the profile's `extends` chain applied. */
export function resolveBuildProfile(easConfig, name) {
  const seen = new Set();
  let distribution;
  let environment;
  for (let current = name; current !== undefined; ) {
    if (seen.has(current)) {
      throw new Error(
        `[expo-sdk-alignment] eas.json build profile ${JSON.stringify(current)} extends itself`,
      );
    }
    seen.add(current);
    const profile = easConfig?.build?.[current];
    if (profile === null || typeof profile !== "object") {
      throw new Error(
        `[expo-sdk-alignment] eas.json has no build profile ${JSON.stringify(current)}`,
      );
    }
    distribution ??= profile.distribution;
    environment ??= profile.environment;
    current = profile.extends;
  }
  return { distribution: distribution ?? "store", environment: environment ?? null };
}

/** Store binaries, and any build on the production environment, are gated. */
export function isReleaseBuild({ distribution, environment }) {
  return distribution === "store" || environment === "production";
}

export function assertExpoSdkAlignedForProductionBuild({
  env = process.env,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const profile = String(env.EAS_BUILD_PROFILE ?? "").trim();
  if (profile === "") {
    return { checked: false, profile: null };
  }

  const resolved = resolveBuildProfile(
    JSON.parse(readFile(EAS_CONFIG_FILE)),
    profile,
  );
  if (!isReleaseBuild(resolved)) {
    console.log(
      `[expo-sdk-alignment] ${profile}: not gated (${resolved.distribution} distribution, ${resolved.environment ?? "no"} environment)`,
    );
    return { checked: false, profile };
  }

  const alignment = JSON.parse(readFile(EXPO_SDK_ALIGNMENT_FILE));
  for (const key of BLOCKING_KEYS) {
    const value = alignment?.[key];
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(
        `[expo-sdk-alignment] ${EXPO_SDK_ALIGNMENT_FILE} must have an object ${key}`,
      );
    }
  }

  const pending = Object.keys(alignment.pendingBeforeProductionBuild);
  const proofs = Object.keys(alignment.proofsBeforeProductionBuild);
  if (pending.length > 0 || proofs.length > 0) {
    const lines = [
      `[expo-sdk-alignment] ${profile}: refusing a release build (#5161).`,
    ];
    if (pending.length > 0) {
      lines.push(
        `Align these to the Expo SDK ${alignment.expoSdk} matrix first: ${pending.join(", ")}.`,
      );
    }
    if (proofs.length > 0) {
      lines.push(`Run these proofs first: ${proofs.join(", ")}.`);
    }
    lines.push(
      "Then delete them from apps/app/expo-sdk-alignment.json. A release binary built before the alignment would share its runtimeVersion with later binaries whose native code differs.",
    );
    throw new Error(lines.join("\n"));
  }

  console.log(
    `[expo-sdk-alignment] ${profile}: on the Expo SDK ${alignment.expoSdk} matrix, no open proofs`,
  );
  return { checked: true, profile };
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  try {
    assertExpoSdkAlignedForProductionBuild();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
