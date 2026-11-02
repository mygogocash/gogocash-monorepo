#!/usr/bin/env node
/**
 * EAS Build runs on images that still ship npm 10.x (e.g. ubuntu-26.04 /
 * Node 22 → npm 10.9.8). This repo's packageManager + devEngines require
 * npm 12.0.1 (see #1131 Gate 1 failure on build 214aa052). Upgrade before
 * `npm ci` so EBADDEVENGINES cannot fail Install dependencies.
 */
import { execFileSync } from "node:child_process";
import { assertExpoSdkAlignedForProductionBuild } from "./check-expo-sdk-alignment.mjs";
import { validateProductionMobileBuildEnv } from "./validate-production-mobile-build-env.mjs";

const REQUIRED = "12.0.1";

validateProductionMobileBuildEnv({ env: process.env });
assertExpoSdkAlignedForProductionBuild({ env: process.env });

function currentNpm() {
  try {
    return execFileSync("npm", ["--version"], { encoding: "utf8" }).trim();
  } catch {
    return "unknown";
  }
}

const before = currentNpm();
if (before === REQUIRED) {
  console.log(`[eas-build-pre-install] npm ${before} already matches`);
  process.exit(0);
}

console.log(`[eas-build-pre-install] upgrading npm ${before} → ${REQUIRED}`);
execFileSync("npm", ["install", "-g", `npm@${REQUIRED}`], {
  stdio: "inherit",
});
const after = currentNpm();
if (after !== REQUIRED) {
  console.error(
    `[eas-build-pre-install] expected npm ${REQUIRED} after upgrade, got ${after}`,
  );
  process.exit(1);
}
console.log(`[eas-build-pre-install] npm ${after} ready`);
