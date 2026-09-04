import { describe, expect, it } from "vitest";

import {
  GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
  GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID,
  resolvePlatformRewardedAdUnitId,
  resolveRewardedAdUnitId,
} from "./rewardedAdConfig";

describe("resolveRewardedAdUnitId", () => {
  it("uses Google's sample rewarded unit when unset outside production", () => {
    expect(resolveRewardedAdUnitId({ configured: undefined })).toBe(
      GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
    );
    expect(resolveRewardedAdUnitId({ configured: "  " })).toBe(
      GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
    );
  });

  it("prefers a configured unit in every environment", () => {
    expect(
      resolveRewardedAdUnitId({
        configured: " ca-app-pub-123/rewarded ",
        isProductionDestination: true,
        appEnv: "production",
      }),
    ).toBe("ca-app-pub-123/rewarded");
  });

  it("fails closed in production when no unit is configured", () => {
    expect(
      resolveRewardedAdUnitId({
        configured: "",
        appEnv: "production",
      }),
    ).toBeNull();
    expect(
      resolveRewardedAdUnitId({
        configured: undefined,
        isProductionDestination: true,
      }),
    ).toBeNull();
  });

  it("rejects Google's sample unit on a production host", () => {
    expect(
      resolveRewardedAdUnitId({
        configured: GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
        appEnv: "production",
      }),
    ).toBeNull();
    expect(
      resolveRewardedAdUnitId({
        configured: ` ${GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID} `,
        isProductionDestination: true,
      }),
    ).toBeNull();
    expect(
      resolveRewardedAdUnitId({
        configured: GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID,
        appEnv: "production",
      }),
    ).toBeNull();
  });

  it("picks the iOS unit and iOS sample by platform", () => {
    expect(
      resolvePlatformRewardedAdUnitId({
        platformOS: "ios",
        iosUnitId: " ca-app-pub-ios/rewarded ",
        androidUnitId: "ca-app-pub-android/rewarded",
      }),
    ).toBe("ca-app-pub-ios/rewarded");
    expect(
      resolvePlatformRewardedAdUnitId({
        platformOS: "ios",
      }),
    ).toBe(GOOGLE_SAMPLE_IOS_REWARDED_UNIT_ID);
    expect(
      resolvePlatformRewardedAdUnitId({
        platformOS: "android",
      }),
    ).toBe(GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID);
  });
});
