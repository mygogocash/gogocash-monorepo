import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appConfigPath = resolve(__dirname, "../../app.config.js");

type UpdatesConfig = {
  enabled?: boolean;
  url?: string;
  checkAutomatically?: string;
  fallbackToCacheTimeout?: number;
};

function evaluateUpdatesConfig(buildProfile: string): UpdatesConfig {
  const script = [
    "const createConfig = require(process.argv[1]);",
    "const config = createConfig({ config: {} });",
    "process.stdout.write(JSON.stringify(config.updates));",
  ].join("");
  const output = execFileSync(process.execPath, ["-e", script, appConfigPath], {
    cwd: resolve(__dirname, "../.."),
    encoding: "utf8",
    env: {
      ...process.env,
      EAS_BUILD_PROFILE: buildProfile,
      EXPO_PUBLIC_EAS_PROJECT_ID: "0039c25f-f88e-491d-8da9-85b8d6e66558",
    },
  });
  return JSON.parse(output) as UpdatesConfig;
}

const easBuildProfiles = Object.keys(
  (
    JSON.parse(readFileSync(resolve(__dirname, "../../eas.json"), "utf8")) as {
      build: Record<string, unknown>;
    }
  ).build,
);

/** #2995: own channel, no OTA. Every other lane keeps checking on load. */
const DAPP_STORE_BUILD_PROFILES = ["production-dappstore", "dappstore-devnet"];

describe("expo updates config > app.config.js", () => {
  const configSource = readFileSync(
    resolve(__dirname, "../../app.config.js"),
    "utf8",
  );

  it("defines runtimeVersion policy appVersion for OTA compatibility", () => {
    expect(configSource).toContain("runtimeVersion");
    expect(configSource).toContain('policy: "appVersion"');
  });

  it("defines EAS updates URL when project id is available", () => {
    expect(configSource).toContain("updates:");
    expect(configSource).toContain("https://u.expo.dev/");
    expect(configSource).toContain("EXPO_PUBLIC_EAS_PROJECT_ID");
    expect(configSource).toContain("fallbackToCacheTimeout: 0");
  });

  it("lists expo-updates config plugin for native OTA manifest wiring", () => {
    expect(configSource).toContain('"expo-updates"');
  });

  it("evaluates the exact production-gogopass build as OTA-disabled", () => {
    expect(evaluateUpdatesConfig("production-gogopass")).toMatchObject({
      enabled: false,
      url: "https://u.expo.dev/0039c25f-f88e-491d-8da9-85b8d6e66558",
    });
  });

  it.each([
    "production",
    "production-closed",
    "production-gogopass-preview",
    ...DAPP_STORE_BUILD_PROFILES,
  ])("keeps OTA enabled for the distinct %s profile", (buildProfile) => {
    expect(evaluateUpdatesConfig(buildProfile).enabled).toBe(true);
  });

  it("checks for updates on load in every non-dApp Store eas.json profile and with no profile", () => {
    const profiles = easBuildProfiles.filter(
      (name) => !DAPP_STORE_BUILD_PROFILES.includes(name),
    );
    expect(profiles.length).toBeGreaterThanOrEqual(11);
    for (const buildProfile of [...profiles, ""]) {
      expect(
        evaluateUpdatesConfig(buildProfile),
        `${buildProfile || "(no profile)"}`,
      ).toMatchObject({
        enabled: buildProfile !== "production-gogopass",
        checkAutomatically: "ON_LOAD",
        fallbackToCacheTimeout: 0,
      });
    }
  });

  it.each(DAPP_STORE_BUILD_PROFILES)(
    "%s keeps updates enabled (so the channel is reported) but never checks automatically",
    (buildProfile) => {
      expect(easBuildProfiles).toContain(buildProfile);
      expect(evaluateUpdatesConfig(buildProfile)).toEqual({
        enabled: true,
        url: "https://u.expo.dev/0039c25f-f88e-491d-8da9-85b8d6e66558",
        checkAutomatically: "NEVER",
        fallbackToCacheTimeout: 0,
      });
    },
  );
});

/**
 * The guard that was missing.
 *
 * runtimeVersion follows appVersion, so a native module added WITHOUT bumping
 * `version` gets OTA-published to binaries that do not contain it. That is not
 * hypothetical: expo-glass-effect was added at 0.3.2 and the bottom nav calls
 * isLiquidGlassAvailable() at module scope on every screen, so an update would have
 * faulted app-wide. The existing tests pinned the runtimeVersion POLICY but nothing
 * tied the version to the native surface, which is how it slipped through.
 *
 * Adding a native module now means adding a row here and bumping `version`.
 */
describe("native runtime roster", () => {
  const configSource = readFileSync(
    resolve(__dirname, "../../app.config.js"),
    "utf8",
  );
  const pkg = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { dependencies: Record<string, string> };

  /** native module -> the app version whose binaries first contain it */
  const NATIVE_RUNTIME = [
    { introducedIn: "0.2.0", pkg: "@react-native-firebase/app" },
    { introducedIn: "0.3.0", pkg: "@react-native-google-signin/google-signin" },
    { introducedIn: "0.4.0", pkg: "expo-glass-effect" },
    { introducedIn: "0.5.0", pkg: "react-native-purchases" },
    { introducedIn: "0.7.0", pkg: "expo-observe" },
    { introducedIn: "0.8.0", pkg: "expo-apple-authentication" },
    { introducedIn: "1.0.3", pkg: "@xmartlabs/react-native-line" },
    { introducedIn: "1.0.4", pkg: "expo-document-picker" },
    { introducedIn: "1.0.5", pkg: "expo-notifications" },
    { introducedIn: "1.0.6", pkg: "react-native-google-mobile-ads" },
    { introducedIn: "1.0.8", pkg: "expo-tracking-transparency" },
    { introducedIn: "1.0.9", pkg: "expo-widgets" },
  ] as const;

  const parse = (v: string) => v.split(".").map(Number);
  const gte = (a: string, b: string) => {
    const [x, y, z] = parse(a);
    const [p, q, r] = parse(b);
    return x !== p ? x > p : y !== q ? y > q : z >= r;
  };

  const configVersion =
    /version: "([\d.]+)"/.exec(configSource)?.[1] ?? "0.0.0";

  it("version > given every native module in the roster > then it is high enough for all of them", () => {
    for (const entry of NATIVE_RUNTIME) {
      if (!pkg.dependencies[entry.pkg]) {
        continue;
      }
      expect(
        gte(configVersion, entry.introducedIn),
        `${entry.pkg} needs version >= ${entry.introducedIn}, config says ${configVersion}`,
      ).toBe(true);
    }
  });

  it("roster > given a native dependency > then it is accounted for", () => {
    // Not exhaustive detection — a roster. Its job is to make the NEXT person
    // adding a native module think about the runtime instead of shipping an OTA
    // that faults on older binaries.
    expect(pkg.dependencies["expo-glass-effect"]).toBeDefined();
    expect(NATIVE_RUNTIME.some((e) => e.pkg === "expo-glass-effect")).toBe(
      true,
    );
    expect(pkg.dependencies["react-native-purchases"]).toBeDefined();
    expect(NATIVE_RUNTIME.some((e) => e.pkg === "react-native-purchases")).toBe(
      true,
    );
    expect(pkg.dependencies["@xmartlabs/react-native-line"]).toBeDefined();
    expect(
      NATIVE_RUNTIME.some((e) => e.pkg === "@xmartlabs/react-native-line"),
    ).toBe(true);
    expect(pkg.dependencies["expo-document-picker"]).toBeDefined();
    expect(
      NATIVE_RUNTIME.some((e) => e.pkg === "expo-document-picker"),
    ).toBe(true);
    expect(pkg.dependencies["expo-notifications"]).toBeDefined();
    expect(
      NATIVE_RUNTIME.some((e) => e.pkg === "expo-notifications"),
    ).toBe(true);
    expect(pkg.dependencies["react-native-google-mobile-ads"]).toBeDefined();
    expect(
      NATIVE_RUNTIME.some((e) => e.pkg === "react-native-google-mobile-ads"),
    ).toBe(true);
    expect(pkg.dependencies["expo-tracking-transparency"]).toBeDefined();
    expect(
      NATIVE_RUNTIME.some((e) => e.pkg === "expo-tracking-transparency"),
    ).toBe(true);
  });

  it("roster > given the iOS Live Activity extension > then expo-widgets is accounted for", () => {
    // expo-widgets adds a WidgetKit app-extension target AND an app-group
    // entitlement to the main app. A 1.0.8 binary has neither, so OTA-ing this
    // JS onto one would leave the click-out card silently dead.
    expect(pkg.dependencies["expo-widgets"]).toBeDefined();
    expect(NATIVE_RUNTIME.some((e) => e.pkg === "expo-widgets")).toBe(true);
  });

  /**
   * Local Expo modules under apps/app/modules never appear in package.json, so
   * the dependency roster above cannot see them. Same rule, keyed by directory.
   */
  const LOCAL_NATIVE_MODULES = [
    { introducedIn: "1.0.10", dir: "modules/play-integrity" },
    { introducedIn: "1.0.10", dir: "modules/secure-window" },
  ] as const;

  it("version > given every local native module > then it is high enough for all of them", () => {
    for (const entry of LOCAL_NATIVE_MODULES) {
      expect(
        existsSync(resolve(__dirname, "../..", entry.dir, "expo-module.config.json")),
        `${entry.dir} is listed but missing`,
      ).toBe(true);
      expect(
        gte(configVersion, entry.introducedIn),
        `${entry.dir} needs version >= ${entry.introducedIn}, config says ${configVersion}`,
      ).toBe(true);
    }
  });

  it("version > given the glass module is present > then this is 0.4.0 or later", () => {
    expect(gte(configVersion, "0.4.0")).toBe(true);
  });

  // 2026-08-25: EAS IPA 0.9.0 (26) `697930d0` uploaded, then ASC rejected
  // (90062 / 90186): CFBundleShortVersionString 0.9.0 is not higher than the
  // previously approved 0.9.0 train, which is closed. 1.0.3 is the Android
  // LINE SDK runtime and remains higher than that closed train.
  it("version > given App Store Connect closed 0.9.0 > then CFBundleShortVersionString stays above it", () => {
    expect(configVersion).toBe("1.0.10");
    expect(gte(configVersion, "0.9.1")).toBe(true);
  });
});
