// @solana-mobile/mobile-wallet-adapter-protocol 2.3.0 logs every wallet call
// with its params: "invoke `$method` with params $params" at debug level, and
// again at error level when the call fails. A silent re-authorize therefore
// writes the cached auth_token to logcat, and sign_messages writes the consent
// payload (found in the B0 emulator spike, #2993). Release builds keep Log.d
// unless R8 strips it, and a debug-only strip would not reach the error line,
// so this drops the params from both lines and keeps the method name.
//
// Every log call in the module must then be one we have read and know to be
// safe. A new or changed call fails the build, so an upstream release cannot
// put the token back in logcat unnoticed.
//
// Android autolinks the package on every build (only iOS excludes it in
// package.json expo.autolinking), so this runs on every Android prebuild.
// Prebuild runs after dependency install on EAS, Depot and local builds, so
// the rewrite lands before Gradle compiles the module. A local
// `expo run:android` or Gradle build against an existing android/ skips
// prebuild, so after a fresh install run `npx expo prebuild --platform android`
// first. Remove this plugin once upstream stops logging params.

const fs = require("node:fs/promises");
const { existsSync, readFileSync } = require("node:fs");
const path = require("node:path");

const {
  createRunOncePlugin,
  withDangerousMod,
} = require("@expo/config-plugins");

const PACKAGE_NAME = "@solana-mobile/mobile-wallet-adapter-protocol";
const MODULE_FILE =
  "android/src/main/java/com/solanamobile/mobilewalletadapter/reactnative/SolanaMobileWalletAdapterModule.kt";

const PARAMS_IN_LOG_MESSAGE = / with params \$params(?=")/g;
const REDACTED_INVOKE_CALLS = [
  'd(TAG, "invoke `$method`")',
  'e(TAG, "Failed to invoke `$method`", e)',
];
// Every log call in the 2.3.0 module after the rewrite, whitespace collapsed.
// None carries the auth_token, call params or a wallet result. `config` is the
// startSession config, which only holds the wallet's baseUri.
const SAFE_LOG_CALLS = new Set([
  'd(TAG, "startSession with config $config")',
  'w(TAG, "Failed to finish headless JS task", e)',
  'd(TAG, "Local association cancelled by user, ending session")',
  'e(TAG, "Found no installed wallet that supports the mobile wallet protocol", e)',
  'e(TAG, "Timed out waiting for local association to be ready", e)',
  'w(TAG, "Interrupted while waiting for local association to be ready", e)',
  'e(TAG, "Failed establishing local association with wallet", e.cause)',
  'e(TAG, "Failed to start session", e)',
  ...REDACTED_INVOKE_CALLS,
  'd(TAG, "endSession")',
  'e(TAG, "Timed out waiting for local association to close", e)',
  'e(TAG, "Failed to end session", e)',
]);
const OTHER_LOGGERS =
  /\bprintln\s*\(|\bprint\s*\(|\bTimber\.|\bSystem\.(out|err)\b/;

// The argument list of every `Log.<level>(` call, parens balanced across
// lines, ignoring parens inside string literals but not inside `${...}`.
function logCalls(contents) {
  const calls = [];
  const start = /\bLog\.(\w+)\s*\(/g;
  let match;
  while ((match = start.exec(contents))) {
    let i = start.lastIndex;
    let depth = 1;
    let inString = false;
    let template = 0;
    for (; i < contents.length && depth > 0; i++) {
      const c = contents[i];
      if (inString && template === 0) {
        if (c === "\\") i++;
        else if (c === '"') inString = false;
        else if (c === "$" && contents[i + 1] === "{") {
          template = 1;
          i++;
        }
      } else if (c === '"') inString = true;
      else if (template > 0 && c === "{") template++;
      else if (template > 0 && c === "}") template--;
      else if (c === "(") depth++;
      else if (c === ")") depth--;
    }
    const args = contents
      .slice(start.lastIndex, i - 1)
      .replace(/\s+/g, " ")
      .trim();
    calls.push(`${match[1]}(${args})`);
  }
  return calls;
}

function redactMobileWalletAdapterLogs(contents) {
  const redacted = contents.replace(PARAMS_IN_LOG_MESSAGE, "");
  // Loud, not lenient: an upstream change we have not read must be looked at,
  // not shipped with the auth_token back in logcat.
  const unknown = logCalls(redacted).filter(
    (call) => !SAFE_LOG_CALLS.has(call),
  );
  if (unknown.length > 0 || OTHER_LOGGERS.test(redacted)) {
    throw new Error(
      `SolanaMobileWalletAdapterModule.kt has logging withMobileWalletAdapterLogRedaction does not recognise (${unknown.map((call) => `Log.${call}`).join("; ") || "a non-Log logger"}). Check it logs no auth_token, params or wallet result, then update SAFE_LOG_CALLS.`,
    );
  }
  const calls = logCalls(redacted);
  if (!REDACTED_INVOKE_CALLS.every((call) => calls.includes(call))) {
    throw new Error(
      "SolanaMobileWalletAdapterModule.kt no longer has the invoke log lines — review @solana-mobile/mobile-wallet-adapter-protocol and drop or update withMobileWalletAdapterLogRedaction.",
    );
  }
  return redacted;
}

// The package's exports map does not expose package.json, so resolve the
// entry point and walk up to the package root.
function mobileWalletAdapterModulePath(projectRoot) {
  let dir = path.dirname(
    require.resolve(PACKAGE_NAME, { paths: [projectRoot] }),
  );
  while (dir !== path.dirname(dir)) {
    const manifest = path.join(dir, "package.json");
    if (
      existsSync(manifest) &&
      JSON.parse(readFileSync(manifest, "utf8")).name === PACKAGE_NAME
    ) {
      return path.join(dir, MODULE_FILE);
    }
    dir = path.dirname(dir);
  }
  throw new Error(`Could not find the ${PACKAGE_NAME} package root`);
}

function withMobileWalletAdapterLogRedaction(config) {
  return withDangerousMod(config, [
    "android",
    async (modConfig) => {
      const file = mobileWalletAdapterModulePath(
        modConfig.modRequest.projectRoot,
      );
      const contents = await fs.readFile(file, "utf8");
      const redacted = redactMobileWalletAdapterLogs(contents);
      if (redacted !== contents) {
        await fs.writeFile(file, redacted, "utf8");
      }
      return modConfig;
    },
  ]);
}

module.exports = createRunOncePlugin(
  withMobileWalletAdapterLogRedaction,
  "withMobileWalletAdapterLogRedaction",
  "1.0.0",
);
module.exports.redactMobileWalletAdapterLogs = redactMobileWalletAdapterLogs;
module.exports.mobileWalletAdapterModulePath = mobileWalletAdapterModulePath;
module.exports.logCalls = logCalls;
