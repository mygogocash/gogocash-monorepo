import { describe, expect, it } from "vitest";

import {
  GOOGLE_SAMPLE_ANDROID_REWARDED_UNIT_ID,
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
  });
});
