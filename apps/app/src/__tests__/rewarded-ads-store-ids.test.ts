import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID } from "@mobile/ads/rewardedAdConfig";

/**
 * Store Android prebuild fails closed without a real AdMob App ID (#2319).
 * The IDs are public (they compile into the APK). Pin them on every store-
 * shaped eas.json profile so a clone does not depend on the EAS dashboard.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const ANDROID_APP_ID = "ca-app-pub-5764948750549562~7310824395";
const ANDROID_REWARDED_UNIT_ID = "ca-app-pub-5764948750549562/6198877100";
const IOS_APP_ID = "ca-app-pub-5764948750549562~5246807373";
const IOS_REWARDED_UNIT_ID = "ca-app-pub-5764948750549562/9016380623";

function quotedNames(block: string): string[] {
  return [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
}

function profileList(appConfig: string, constName: string): string[] {
  const block =
    new RegExp(`const ${constName} = \\[([\\s\\S]*?)\\]\\.includes`).exec(
      appConfig,
    )?.[1] ?? "";
  return quotedNames(block);
}

type EasBuildProfile = {
  extends?: string;
  env?: Record<string, string>;
};

function readEas(): { build: Record<string, EasBuildProfile> } {
  return JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
  ) as { build: Record<string, EasBuildProfile> };
}

function resolveBuildEnv(
  eas: { build: Record<string, EasBuildProfile> },
  profileName: string,
  seen: string[] = [],
): Record<string, string> {
  if (seen.includes(profileName)) {
    throw new Error(
      `eas.json profile cycle: ${[...seen, profileName].join(" -> ")}`,
    );
  }
  const profile = eas.build[profileName];
  if (!profile) {
    throw new Error(`eas.json is missing build profile ${profileName}`);
  }
  const parent = profile.extends
    ? resolveBuildEnv(eas, profile.extends, [...seen, profileName])
    : {};
  return { ...parent, ...(profile.env ?? {}) };
}

describe("store AdMob identifiers (#2319)", () => {
  const eas = readEas();
  const appConfig = fs.readFileSync(
    path.join(mobileRoot, "app.config.js"),
    "utf8",
  );
  const pluginSource = fs.readFileSync(
    path.join(mobileRoot, "plugins/withRewardedAdsAndroid.js"),
    "utf8",
  );
  const sampleAppId = /GOOGLE_SAMPLE_ANDROID_APP_ID = "([^"]+)"/.exec(
    pluginSource,
  )?.[1];
  const storeAdsProfiles = profileList(appConfig, "isStoreAdsBuildProfile");
  const productionBuildProfiles = profileList(
    appConfig,
    "isProductionBuildProfile",
  );
  const requireAppIdProfiles = [
    ...new Set([
      ...storeAdsProfiles,
      ...productionBuildProfiles,
      ...Object.keys(eas.build).filter(
        (profile) =>
          resolveBuildEnv(eas, profile).EXPO_PUBLIC_APP_ENV === "production",
      ),
    ]),
  ];
  const internalProfiles = Object.keys(eas.build).filter(
    (profile) => !requireAppIdProfiles.includes(profile),
  );

  it("reads Google's sample App ID from the Android plugin", () => {
    expect(sampleAppId).toMatch(/^ca-app-pub-\d+~\d+$/);
  });

  it("classifies production and closedtest as App ID required", () => {
    expect(requireAppIdProfiles).toEqual(
      expect.arrayContaining(["production", "closedtest", "beta"]),
    );
  });

  it.each(requireAppIdProfiles)(
    "%s pins the real Android App ID and rejects Google's sample",
    (profile) => {
      const env = resolveBuildEnv(eas, profile);
      expect(env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID).toBe(ANDROID_APP_ID);
      expect(env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID).not.toBe(sampleAppId);
    },
  );

  it.each(requireAppIdProfiles)(
    "%s pins the real iOS App ID",
    (profile) => {
      const env = resolveBuildEnv(eas, profile);
      expect(env.EXPO_PUBLIC_ADMOB_IOS_APP_ID).toBe(IOS_APP_ID);
    },
  );

  it.each(requireAppIdProfiles)(
    "%s pins the real rewarded unit and rejects Google's sample",
    (profile) => {
      const env = resolveBuildEnv(eas, profile);
      expect(env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID).toBe(
        ANDROID_REWARDED_UNIT_ID,
      );
      expect(env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID).not.toBe(
        GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
      );
      expect(env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID).toBe(
        IOS_REWARDED_UNIT_ID,
      );
    },
  );

  /**
   * Rewarded ads went live on 24 Oct 2026 (founder call): every profile that
   * carries the real App ID ships with the JS flag on, so closed test and beta
   * rehearse the release. Closed test still plays Google's sample units (its
   * app env is not production), so testers never see paid ads.
   */
  it("turns the JS ads flag on for every profile that requires an App ID", () => {
    for (const profile of requireAppIdProfiles) {
      expect(
        resolveBuildEnv(eas, profile).EXPO_PUBLIC_ENABLE_REWARDED_ADS,
        profile,
      ).toBe("1");
    }
    expect(requireAppIdProfiles).toEqual(
      expect.arrayContaining(["production", "closedtest", "beta"]),
    );
  });

  it("does not pin the production App ID on internal non-store profiles", () => {
    expect(internalProfiles.length).toBeGreaterThan(0);
    for (const profile of internalProfiles) {
      const env = resolveBuildEnv(eas, profile);
      expect(env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID, profile).toBeUndefined();
      expect(
        env.EXPO_PUBLIC_ADMOB_ANDROID_REWARDED_UNIT_ID,
        profile,
      ).toBeUndefined();
      expect(env.EXPO_PUBLIC_ADMOB_IOS_APP_ID, profile).toBeUndefined();
      expect(
        env.EXPO_PUBLIC_ADMOB_IOS_REWARDED_UNIT_ID,
        profile,
      ).toBeUndefined();
    }
  });
});
