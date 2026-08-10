import { describe, expect, it } from "vitest";

import { resolveRevenueCatPublicApiKey } from "./revenuecatConfig";

const keys = {
  android: "goog_android_public",
  ios: "appl_ios_public",
  web: "rcb_web_public",
};

describe("resolveRevenueCatPublicApiKey", () => {
  it.each([
    ["android", keys.android],
    ["ios", keys.ios],
    ["web", keys.web],
  ] as const)("selects the %s public SDK key", (platform, expected) => {
    expect(resolveRevenueCatPublicApiKey(platform, keys)).toBe(expected);
  });

  it.each(["android", "ios", "web"] as const)(
    "allows a RevenueCat Test Store key on %s",
    (platform) => {
      expect(
        resolveRevenueCatPublicApiKey(
          platform,
          {
            android: "test_shared_public",
            ios: "test_shared_public",
            web: "test_shared_public",
          },
          "staging",
        ),
      ).toBe("test_shared_public");
    },
  );

  it("rejects a Test Store key when production destination evidence overrides a stale staging label", () => {
    expect(
      resolveRevenueCatPublicApiKey(
        "web",
        { web: "test_shared_public" },
        "staging",
        true,
      ),
    ).toBeNull();
  });

  it.each(["android", "ios", "web"] as const)(
    "rejects a RevenueCat Test Store key on production %s",
    (platform) => {
      expect(
        resolveRevenueCatPublicApiKey(
          platform,
          {
            android: "test_shared_public",
            ios: "test_shared_public",
            web: "test_shared_public",
          },
          "production",
        ),
      ).toBeNull();
    },
  );

  it("fails closed for missing, wrong-platform, or secret-looking keys", () => {
    expect(
      resolveRevenueCatPublicApiKey("ios", { ...keys, ios: "" }),
    ).toBeNull();
    expect(
      resolveRevenueCatPublicApiKey("ios", {
        ...keys,
        ios: "goog_wrong_platform",
      }),
    ).toBeNull();
    expect(
      resolveRevenueCatPublicApiKey("web", {
        ...keys,
        web: "sk_live_not_public",
      }),
    ).toBeNull();
  });

  it("fails closed on unsupported platforms", () => {
    expect(resolveRevenueCatPublicApiKey("windows", keys)).toBeNull();
  });
});
