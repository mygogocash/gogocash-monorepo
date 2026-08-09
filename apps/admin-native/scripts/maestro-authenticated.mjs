#!/usr/bin/env node
/**
 * Runs the authenticated Maestro flows against a real device/simulator.
 *
 * Exists so a missing credential fails with a sentence an operator can act on
 * instead of a Maestro timeout on the sign-in screen, which looks identical to
 * the app being broken.
 *
 * Credentials belong to a DEDICATED preview e2e admin (viewer role) and are
 * read from the environment only — never a file, never a default.
 */
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

/** Flow → the env vars it cannot run without. */
export const AUTHENTICATED_FLOWS = {
  ".maestro/flows/authenticated/executive-read.yaml": [
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD",
  ],
  ".maestro/flows/authenticated/popup-history-read.yaml": [
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD",
  ],
  ".maestro/flows/authenticated/money-path-interstitial.yaml": [
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD",
  ],
  ".maestro/flows/authenticated/rbac-viewer.yaml": [
    "ADMIN_EMAIL",
    "ADMIN_PASSWORD",
    "BRAND_ID",
  ],
};

/**
 * Which flows can run, and which cannot and why. Returning both rather than
 * throwing on the first gap means one run reports every missing variable.
 */
export function planAuthenticatedRun(env, flows = AUTHENTICATED_FLOWS) {
  const runnable = [];
  const skipped = [];
  for (const [flow, required] of Object.entries(flows)) {
    const missing = required.filter((key) => !String(env[key] ?? "").trim());
    if (missing.length === 0) runnable.push(flow);
    else skipped.push({ flow, missing });
  }
  return { runnable, skipped };
}

/** Only pass through what the flows reference. */
export function maestroEnvArgs(env, keys = ["ADMIN_EMAIL", "ADMIN_PASSWORD", "BRAND_ID"]) {
  return keys
    .filter((key) => String(env[key] ?? "").trim())
    .flatMap((key) => ["-e", `${key}=${env[key]}`]);
}

function main() {
  const { runnable, skipped } = planAuthenticatedRun(process.env);

  for (const { flow, missing } of skipped) {
    console.error(`SKIP ${flow} — missing ${missing.join(", ")}`);
  }

  if (runnable.length === 0) {
    console.error(
      "\nNo authenticated flow can run. These need a DEDICATED preview e2e admin\n" +
        "(viewer role), provisioned by a superadmin through the admin invite flow:\n\n" +
        "  ADMIN_EMAIL=...      the e2e admin's email\n" +
        "  ADMIN_PASSWORD=...   its password (local environment only, never committed)\n" +
        "  BRAND_ID=...         a preview brand with an offer awaiting review\n\n" +
        "The target API also needs ADMIN_NATIVE_SESSION_ENABLED=true, or\n" +
        "POST /admin/session/native/login 404s and sign-in stalls.\n",
    );
    process.exit(1);
  }

  const cwd = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
  const args = ["test", ...runnable, ...maestroEnvArgs(process.env)];
  console.error(`maestro ${args.join(" ")}`);
  const result = spawnSync("maestro", args, { cwd, stdio: "inherit" });

  if (result.error?.code === "ENOENT") {
    console.error(
      "maestro is not installed: https://maestro.mobile.dev/docs/getting-started/installation",
    );
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
