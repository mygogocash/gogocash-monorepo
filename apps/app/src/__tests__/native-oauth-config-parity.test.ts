import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = resolve(__dirname, "../..");

const readAppFile = (rel: string) =>
  readFileSync(resolve(appRoot, rel), "utf8");

describe("native oauth config parity", () => {
  it(".env.example documents the native OAuth dormancy env", () => {
    const envExample = readAppFile(".env.example");
    expect(envExample).toContain("EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS=");
  });

  it("eas.json non-production store builds carry the Google web client id", () => {
    // eas.json's schema REJECTS empty-string env values ("is not allowed to be
    // empty" — it broke the staging OTA publish), so the dormant
    // EXPO_PUBLIC_NATIVE_OAUTH_PROVIDERS flag must stay ABSENT here until it
    // gets a real value (dormancy = unset). Only non-empty envs live in
    // eas.json; pin both directions.
    const easJson = JSON.parse(readAppFile("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    for (const profile of ["closedtest", "preview", "beta"] as const) {
      const env = easJson.build[profile]?.env ?? {};
      expect(env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID).toBeTruthy();
      for (const value of Object.values(env)) {
        expect(value).not.toBe("");
      }
    }
    expect(easJson.build["production-closed"]?.extends).toBe("production");
  });

  it("eas.json > given a Google WEB client id > then pins the matching iOS client id (#1118)", () => {
    // Native Google Sign-In needs WEB for Firebase credential exchange and IOS
    // for iosUrlScheme / GoogleSignin.configure. WEB alone still falls back to
    // Safari Firebase redirect — the #1118 bounce. Staging profiles use the
    // committed GoogleService-Info.plist CLIENT_ID; production gogocash-7518f
    // IDs stay on the EAS production environment until those files land.
    const easJson = JSON.parse(readAppFile("eas.json")) as {
      build: Record<string, { env?: Record<string, string> }>;
    };
    const plist = readAppFile("GoogleService-Info.plist");
    const plistIosClient = plist.match(
      /<key>CLIENT_ID<\/key>\s*<string>([^<]+\.apps\.googleusercontent\.com)<\/string>/,
    )?.[1];
    expect(plistIosClient).toBeTruthy();

    for (const profile of [
      "preview",
      "closedtest",
      "beta",
      "gototrack",
    ] as const) {
      const env = easJson.build[profile]?.env ?? {};
      if (!env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID) continue;
      expect(
        env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID,
        `${profile} missing EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`,
      ).toBe(plistIosClient);
    }

    // Production must not silently pin staging Google clients against
    // gogocash-7518f. Either both unset here (EAS production env supplies
    // prod IDs) or both set to non-empty prod values together.
    const productionEnv = easJson.build.production?.env ?? {};
    const prodWeb = productionEnv.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID;
    const prodIos = productionEnv.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
    if (prodWeb || prodIos) {
      expect(prodWeb).toBeTruthy();
      expect(prodIos).toBeTruthy();
      expect(prodIos).not.toBe(plistIosClient);
    }
  });

  it("OTA-safety guard: the native Facebook/Apple flow must not add OAuth native modules", () => {
    // The RNFB hosted-OAuth design rides native code already shipped in
    // runtime 0.3.x binaries (vc44+). Feature-specific native packages may be
    // added by a release that explicitly requires new store binaries (for
    // example GoGoPass); this guard only bans alternate OAuth implementations.
    const pkg = JSON.parse(readAppFile("package.json")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };
    for (const banned of [
      "expo-auth-session",
      "expo-web-browser",
      "react-native-fbsdk-next",
    ]) {
      expect(allDeps[banned]).toBeUndefined();
    }
  });
});
