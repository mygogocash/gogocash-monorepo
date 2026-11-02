#!/usr/bin/env node
/**
 * Production EAS builds refuse to start while apps/app/expo-sdk-alignment.json
 * lists a package that must move onto the Expo SDK matrix, or a proof that must
 * run, before the first store binary of the current runtime (#5161).
 *
 * runtimeVersion follows appVersion. A store binary built before the alignment
 * carries older native code than a later binary of the same runtime, and OTAs
 * built from the aligned JS would reach both. Preview and development builds
 * are not gated: the proofs need them.
 *
 * The app suite (apps/app/src/__tests__/expo-sdk-alignment.test.ts) keeps the
 * file equal to the installed tree. This check reads only the committed file,
 * so it runs in eas-build-pre-install, before npm ci.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { PRODUCTION_BUILD_PROFILES } from "./validate-production-mobile-build-env.mjs";

export const EXPO_SDK_ALIGNMENT_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../apps/app/expo-sdk-alignment.json",
);

const BLOCKING_KEYS = [
  "pendingBeforeProductionBuild",
  "proofsBeforeProductionBuild",
];

export function assertExpoSdkAlignedForProductionBuild({
  env = process.env,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const profile = String(env.EAS_BUILD_PROFILE ?? "").trim();
  if (!PRODUCTION_BUILD_PROFILES.includes(profile)) {
    return { checked: false, profile: profile || null };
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
      `[expo-sdk-alignment] ${profile}: refusing a production build (#5161).`,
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
      "Then delete them from apps/app/expo-sdk-alignment.json. A store binary built before that would share its runtimeVersion with binaries that carry different native code.",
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
