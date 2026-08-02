#!/usr/bin/env node

/**
 * Agent-checkable EAS capability probe (GGC-208 / M1 of
 * docs/prd-android-closed-track-milestones.md).
 *
 * The offline store-release preflight validates env *names*, Play assets, and
 * the closed-test API posture, but it never asserts a fresh Cloud Agent boot
 * can actually talk to EAS. This closes that gap: it fails closed when
 * EXPO_TOKEN is empty/unset, otherwise confirms `eas whoami --non-interactive`
 * resolves to an account handle.
 *
 * Security contract (M1 AC "never paste the token into chat or git"): this
 * prints only the resolved account handle — never the token. Any subprocess
 * output surfaced in an error message is redacted against EXPO_TOKEN first.
 *
 * Idiom copied from .depot/workflows/native-android.yml and
 * scripts/ota-update-staging.sh: `if [ -z "${EXPO_TOKEN:-}" ]; then fail`.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Expo account handles: alphanumeric start, then [A-Za-z0-9._-], <= 64 chars. */
const HANDLE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function dirnameFromMeta() {
  return path.dirname(fileURLToPath(import.meta.url));
}

/** EAS project dir (apps/app) so `eas` reads the pinned CLI/config; falls back to repo root. */
function defaultAppDir() {
  const appDir = path.resolve(dirnameFromMeta(), "..", "apps/app");
  return fs.existsSync(appDir) ? appDir : path.resolve(dirnameFromMeta(), "..");
}

/** Replace every occurrence of `secret` with `***` so it can never reach stdout/logs. */
export function redactSecret(text, secret) {
  const value = String(text ?? "");
  const needle = typeof secret === "string" ? secret.trim() : "";
  if (!needle) return value;
  return value.split(needle).join("***");
}

/**
 * Fail closed when EXPO_TOKEN is missing or blank. Mirrors the shell guard used
 * by the native build workflow and the OTA publish script.
 */
export function assertExpoTokenPresent(env = process.env) {
  const token = typeof env.EXPO_TOKEN === "string" ? env.EXPO_TOKEN.trim() : "";
  if (!token) {
    return {
      ok: false,
      errors: [
        "EXPO_TOKEN is empty or unset. Set it on the Cursor Cloud env `gogocash` " +
          "(expo.dev -> Account -> Access Tokens). It injects only on a NEW agent boot.",
      ],
    };
  }
  return { ok: true, errors: [] };
}

/**
 * Extract the account handle from `eas whoami` stdout. Any diagnostic text
 * ("Not logged in", multi-word errors) fails the handle shape and is rejected.
 */
export function parseWhoamiHandle(stdout) {
  const line = String(stdout ?? "")
    .split(/\r?\n/)
    .map((value) => value.trim())
    .find((value) => value.length > 0);
  if (!line) {
    return {
      ok: false,
      handle: null,
      errors: ["eas whoami produced no output"],
    };
  }
  if (!HANDLE_PATTERN.test(line)) {
    return {
      ok: false,
      handle: null,
      errors: [
        "eas whoami did not resolve to an account handle (agent is not logged in)",
      ],
    };
  }
  return { ok: true, handle: line, errors: [] };
}

/** Default subprocess runner: `eas whoami --non-interactive`. Injectable for tests. */
function defaultRunWhoami({ env = process.env } = {}) {
  const result = spawnSync("eas", ["whoami", "--non-interactive"], {
    cwd: defaultAppDir(),
    env,
    encoding: "utf8",
    timeout: 60_000,
  });
  if (result.error) {
    return {
      code: 127,
      stdout: "",
      stderr: result.error.message ?? String(result.error),
    };
  }
  return {
    code: typeof result.status === "number" ? result.status : 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
  };
}

/**
 * Full capability check. Returns { ok, handle, loggedIn, errors }. Never
 * includes the token in the result or any error string.
 */
export function evaluateEasCapability({
  env = process.env,
  runWhoami = defaultRunWhoami,
} = {}) {
  const tokenCheck = assertExpoTokenPresent(env);
  if (!tokenCheck.ok) {
    return { ok: false, handle: null, loggedIn: false, errors: tokenCheck.errors };
  }

  const { code, stdout, stderr } = runWhoami({ env });
  if (code !== 0) {
    const raw = String(stderr || stdout || "").trim().split(/\r?\n/)[0] ?? "";
    const detail = redactSecret(raw, env.EXPO_TOKEN);
    return {
      ok: false,
      handle: null,
      loggedIn: false,
      errors: [
        `eas whoami --non-interactive failed (exit ${code})${detail ? `: ${detail}` : ""}`,
      ],
    };
  }

  const parsed = parseWhoamiHandle(stdout);
  if (!parsed.ok) {
    return { ok: false, handle: null, loggedIn: false, errors: parsed.errors };
  }
  return { ok: true, handle: parsed.handle, loggedIn: true, errors: [] };
}

function parseArgs(argv) {
  const options = { json: false, help: false };
  for (const argument of argv) {
    if (argument === "--json") options.json = true;
    else if (argument === "-h" || argument === "--help") options.help = true;
    else throw new Error(`unknown argument '${argument}'`);
  }
  return options;
}

function usage() {
  console.log(`Usage: node scripts/eas-agent-capability.mjs [--json]

Fails closed when EXPO_TOKEN is empty/unset, otherwise confirms
\`eas whoami --non-interactive\` resolves and prints ONLY the account handle.
The token is never printed. Requires the EAS CLI on PATH (agent VM).`);
}

function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  if (options.help) {
    usage();
    return 0;
  }

  const result = evaluateEasCapability();

  if (options.json) {
    // Only publish the handle — never the token.
    console.log(
      JSON.stringify(
        {
          ok: result.ok,
          loggedIn: result.loggedIn,
          handle: result.handle,
          errors: result.errors,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`[eas-agent-capability] ${result.ok ? "PASS" : "FAIL"}`);
    if (result.ok) {
      console.log(`- authenticated as: ${result.handle}`);
    } else {
      console.error("Errors:");
      for (const error of result.errors) console.error(`- ${error}`);
    }
  }

  return result.ok ? 0 : 1;
}

function isDirectExecution() {
  return (
    process.argv[1] &&
    path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  );
}

if (isDirectExecution()) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
