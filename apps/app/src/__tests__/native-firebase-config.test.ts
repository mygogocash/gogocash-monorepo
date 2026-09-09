import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

const requireCjs = createRequire(import.meta.url);
const configPath = resolve(__dirname, "../../app.config.js");

function loadConfig(): (ctx: { config: Record<string, unknown> }) => {
  version: string;
  android: { googleServicesFile?: string };
  ios: { googleServicesFile?: string };
  plugins: unknown[];
  extra: { eas: { projectId?: string } };
} {
  delete requireCjs.cache[requireCjs.resolve(configPath)];
  return requireCjs(configPath);
}

describe("native firebase config > app.config.js", () => {
  afterEach(() => {
    delete process.env.GOOGLE_SERVICES_JSON;
    delete process.env.GOOGLE_SERVICE_INFO_PLIST;
    delete process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
    delete process.env.EXPO_PUBLIC_APP_ENV;
  });

  it("pins the canonical EAS project id so eas-cli resolves the org project without build-profile env", () => {
    // eas submit does not inject build-profile env, so extra.eas.projectId must
    // not depend on EXPO_PUBLIC_EAS_PROJECT_ID — otherwise eas-cli fails to find
    // @gogocash/gogocash-mobile and tries to create a personal project.
    delete process.env.EXPO_PUBLIC_EAS_PROJECT_ID;
    const config = loadConfig()({ config: {} });
    expect(config.extra.eas.projectId).toBe(
      "0039c25f-f88e-491d-8da9-85b8d6e66558",
    );
  });

  it("honors EXPO_PUBLIC_EAS_PROJECT_ID when the build env provides it", () => {
    process.env.EXPO_PUBLIC_EAS_PROJECT_ID =
      "0039c25f-f88e-491d-8da9-85b8d6e66558";
    const config = loadConfig()({ config: {} });
    expect(config.extra.eas.projectId).toBe(
      "0039c25f-f88e-491d-8da9-85b8d6e66558",
    );
  });

  it("falls back to the canonical project id when the env var is present but empty", () => {
    process.env.EXPO_PUBLIC_EAS_PROJECT_ID = "";
    const config = loadConfig()({ config: {} });
    expect(config.extra.eas.projectId).toBe(
      "0039c25f-f88e-491d-8da9-85b8d6e66558",
    );
  });

  it("bumps the app version so new native modules get their own OTA runtime", () => {
    const config = loadConfig()({ config: {} });
    // Runtime history (policy "appVersion" — version IS the OTA runtime):
    // 0.1.0 = pre-RNFB APKs; 0.2.0 = RNFB native module (vc40..vc43, incl. the
    // Play closed-test build); 0.3.0 added @react-native-google-signin;
    // 0.3.2 adds the iOS phone-auth callback plugin; 0.3.1 isolated production
    // closed testing from the dirty 0.3.0 OTA line; 0.4.0 adds expo-glass-effect.
    // JS built at 0.3.x must never OTA onto 0.2.0 binaries that lack the
    // google-signin native module, and 0.4.0 JS must never reach 0.3.x binaries
    // that lack the glass module — the bottom nav probes it on every screen.
    //
    // Asserted as ">= the RNFB runtime" rather than an exact string: this test owns
    // the RNFB invariant, and pinning the literal made every unrelated native bump
    // edit three files. native-runtime roster in expo-updates-config.test.ts owns
    // the version-to-module mapping.
    const [major, minor] = String(config.version).split(".").map(Number);
    expect(major > 0 || minor >= 2).toBe(true);
  });

  it("given GOOGLE_SERVICES_JSON is set (EAS file secret) > then wires the android googleServicesFile and the RNFB plugin", () => {
    process.env.GOOGLE_SERVICES_JSON = "/tmp/eas-secrets/google-services.json";
    const config = loadConfig()({ config: {} });

    expect(config.android.googleServicesFile).toBe(
      "/tmp/eas-secrets/google-services.json",
    );
    expect(config.plugins).toContain("@react-native-firebase/app");
    expect(config.plugins).toContain("@react-native-firebase/auth");
  });

  it("given the committed google-services.json > then wires the local file and the RNFB plugin", () => {
    // apps/app/google-services.json is committed (generated 2026-07-10 via
    // `firebase apps:sdkconfig` for co.gogocash.app in gogocash-staging), so
    // the default state is native-Firebase-enabled. The config still degrades
    // gracefully if the file is removed — the env-override test above pins the
    // precedence, and the omission branch stays in app.config.js as a guard.
    const config = loadConfig()({ config: {} });

    expect(config.android.googleServicesFile).toBe("./google-services.json");
    // The RNFB plugin runs BOTH platform mods when enabled — its iOS mod hard-
    // fails prebuild without a plist (CodeQL swift run on PR #192), so the iOS
    // file must ship alongside the android one.
    expect(config.ios.googleServicesFile).toBe("./GoogleService-Info.plist");
    expect(config.plugins).toContain("@react-native-firebase/app");
    expect(config.plugins).toContain("@react-native-firebase/auth");
  });

  it("given production without file secrets > then never falls back to committed staging Firebase files", () => {
    process.env.EXPO_PUBLIC_APP_ENV = "production";
    const config = loadConfig()({ config: {} });

    expect(config.android.googleServicesFile).toBeUndefined();
    expect(config.ios.googleServicesFile).toBeUndefined();
    expect(config.plugins).not.toContain("@react-native-firebase/app");
    expect(config.plugins).not.toContain("@react-native-firebase/auth");
  });

  it("always builds iOS with static frameworks — the RNFB pods install via autolinking regardless", () => {
    // pod install fails outright without this: FirebaseAuth's ObjC deps
    // (GoogleUtilities et al.) define no modules, so Swift pods cannot
    // integrate as static libraries (CodeQL swift run 29081966292). The
    // firebase-ios-sdk requirement on Expo is useFrameworks: "static", and it
    // must be UNCONDITIONAL because autolinking pulls the pods from
    // package.json even when the @react-native-firebase/app plugin is omitted.
    const config = loadConfig()({ config: {} });

    const buildProperties = config.plugins.find(
      (plugin) =>
        Array.isArray(plugin) && plugin[0] === "expo-build-properties",
    ) as
      | [
          string,
          {
            android: Record<string, unknown>;
            ios: { useFrameworks: string };
          },
        ]
      | undefined;

    expect(buildProperties?.[1].ios).toEqual({ useFrameworks: "static" });
    expect(buildProperties?.[1].android.compileSdkVersion).toBe(36);
    expect(buildProperties?.[1].android.targetSdkVersion).toBe(36);
    expect(buildProperties?.[1].android.enableMinifyInReleaseBuilds).toBe(true);
  });
});
