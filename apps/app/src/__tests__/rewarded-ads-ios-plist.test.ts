import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const plugin = require("../../plugins/withRewardedAdsIos.js") as {
  applyRewardedAdsIosInfoPlist: (
    plist: Record<string, unknown>,
    props?: { iosAppId?: string; requireAppId?: boolean },
  ) => Record<string, unknown>;
  GOOGLE_SAMPLE_IOS_APP_ID: string;
  USER_TRACKING_USAGE_DESCRIPTION: string;
};

const PROD_APP_ID = "ca-app-pub-5764948750549562~5246807373";

describe("iOS rewarded-ads Info.plist plugin", () => {
  it("is registered from app.config.js and does not use the vendor plugin", () => {
    const appConfig = readFileSync(
      resolve(__dirname, "../../app.config.js"),
      "utf8",
    );
    expect(appConfig).toContain("./plugins/withRewardedAdsIos");
    expect(appConfig).not.toMatch(/\[["']react-native-google-mobile-ads["']/);
  });

  it("writes the AdMob app id, delayed measurement, ATT string, and SKAdNetwork", () => {
    const plist = plugin.applyRewardedAdsIosInfoPlist(
      {},
      { iosAppId: PROD_APP_ID, requireAppId: true },
    );
    expect(plist.GADApplicationIdentifier).toBe(PROD_APP_ID);
    expect(plist.GADDelayAppMeasurementInit).toBe(true);
    expect(plist.NSUserTrackingUsageDescription).toBe(
      plugin.USER_TRACKING_USAGE_DESCRIPTION,
    );
    const items = plist.SKAdNetworkItems as Array<{
      SKAdNetworkIdentifier: string;
    }>;
    expect(items.map((item) => item.SKAdNetworkIdentifier)).toContain(
      "cstr6suwn9.skadnetwork",
    );
    expect(items.length).toBeGreaterThanOrEqual(20);
  });

  it("falls back to Google's sample app id when a non-store build omits the env", () => {
    const plist = plugin.applyRewardedAdsIosInfoPlist(
      {},
      { iosAppId: "", requireAppId: false },
    );
    expect(plist.GADApplicationIdentifier).toBe(plugin.GOOGLE_SAMPLE_IOS_APP_ID);
  });

  it("fails closed on a production profile without a real app id", () => {
    expect(() =>
      plugin.applyRewardedAdsIosInfoPlist(
        {},
        { iosAppId: "", requireAppId: true },
      ),
    ).toThrow(/EXPO_PUBLIC_ADMOB_IOS_APP_ID/);
  });
});
