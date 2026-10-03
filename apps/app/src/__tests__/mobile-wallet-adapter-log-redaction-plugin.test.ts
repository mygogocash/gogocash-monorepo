import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Plain CJS config plugin — imported directly so the source rewrite is
// unit-testable without a prebuild.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withMobileWalletAdapterLogRedaction.js");

const appRoot = resolve(__dirname, "../..");

// The upstream 2.3.0 shape, inline: the installed copy may already have been
// rewritten by a local prebuild, which would skip the rewrite branch.
const UPSTREAM_SOURCE = `    override fun invoke(method: String, params: ReadableMap?, promise: Promise): Unit =
        sessionState?.let {
            Log.d(TAG, "invoke \`$method\` with params $params")
            try {
                promise.resolve(convertJsonToMap(result))
            } catch (e: Throwable) {
                Log.e(TAG, "Failed to invoke \`$method\` with params $params", e)
                promise.reject(e)
            }
        }

    override fun endSession(promise: Promise) {
        Log.d(TAG, "endSession")
    }
`;

function installedModuleSource() {
  return readFileSync(plugin.mobileWalletAdapterModulePath(appRoot), "utf8");
}

function pluginsForProfile(buildProfile: string): string[] {
  const script = [
    "const createConfig = require(process.argv[1]);",
    "process.stdout.write(JSON.stringify(createConfig({ config: {} }).plugins.filter((p) => typeof p === 'string')));",
  ].join("");
  const output = execFileSync(
    process.execPath,
    ["-e", script, join(appRoot, "app.config.js")],
    {
      cwd: appRoot,
      encoding: "utf8",
      env: { ...process.env, EAS_BUILD_PROFILE: buildProfile },
    },
  );
  return JSON.parse(output) as string[];
}

const easBuildProfiles = Object.keys(
  (
    JSON.parse(readFileSync(join(appRoot, "eas.json"), "utf8")) as {
      build: Record<string, unknown>;
    }
  ).build,
);

describe("Mobile Wallet Adapter log redaction", () => {
  it("drops the params, and with them the auth_token, from both invoke log lines", () => {
    const redacted = plugin.redactMobileWalletAdapterLogs(UPSTREAM_SOURCE);

    expect(redacted).toContain('Log.d(TAG, "invoke `$method`")');
    expect(redacted).toContain('Log.e(TAG, "Failed to invoke `$method`", e)');
    expect(redacted).not.toContain("$params");
  });

  it("leaves an already redacted module unchanged", () => {
    const redacted = plugin.redactMobileWalletAdapterLogs(UPSTREAM_SOURCE);

    expect(plugin.redactMobileWalletAdapterLogs(redacted)).toBe(redacted);
  });

  it("recognises every log call in the installed module, whether upstream or already rewritten", () => {
    const redacted = plugin.redactMobileWalletAdapterLogs(
      installedModuleSource(),
    );

    expect(plugin.logCalls(redacted)).toHaveLength(13);
    expect(redacted).toContain('Log.d(TAG, "invoke `$method`")');
    expect(redacted).not.toMatch(/\$\{?params\b/);
  });

  it("redacts an invoke log call split across lines", () => {
    const multiLine = UPSTREAM_SOURCE.replace(
      'Log.d(TAG, "invoke `$method` with params $params")',
      'Log.d(\n                TAG,\n                "invoke `$method` with params $params"\n            )',
    );

    const redacted = plugin.redactMobileWalletAdapterLogs(multiLine);

    expect(redacted).not.toContain("$params");
  });

  it.each([
    [
      "concatenates the params",
      'Log.d(TAG, "invoke `$method` with params " + params)',
    ],
    [
      "interpolates an expression over the params",
      'Log.d(TAG, "invoke `$method` ${convertMapToJson(params)}")',
    ],
    ["logs the wallet result", 'Log.d(TAG, "result $result")'],
    ["adds a new log line", 'Log.i(TAG, "authorize response received")'],
    ["prints instead of logging", 'println("invoke $method $params")'],
    ["logs through Timber", 'Timber.d("invoke %s", params)'],
  ])("fails loudly when upstream %s", (_case, line) => {
    const changed = UPSTREAM_SOURCE.replace(
      'Log.d(TAG, "endSession")',
      `Log.d(TAG, "endSession")\n        ${line}`,
    );

    expect(() => plugin.redactMobileWalletAdapterLogs(changed)).toThrow(
      /does not recognise/,
    );
  });

  it("fails loudly when the invoke log lines are gone", () => {
    expect(() =>
      plugin.redactMobileWalletAdapterLogs(
        'class SolanaMobileWalletAdapterModule {\n    fun endSession() { Log.d(TAG, "endSession") }\n}\n',
      ),
    ).toThrow(/no longer has the invoke log lines/);
  });

  it.each(["", ...easBuildProfiles])(
    "is applied to every build profile, because Android always autolinks the module (%s)",
    (buildProfile) => {
      expect(pluginsForProfile(buildProfile)).toContain(
        "./plugins/withMobileWalletAdapterLogRedaction",
      );
    },
  );
});
