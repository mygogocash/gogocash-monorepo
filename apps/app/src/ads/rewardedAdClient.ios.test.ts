import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { createRewardedAdPlatformClient } from "./rewardedAdClient.ios";

describe("iOS rewarded-ad client", () => {
  it("reports rewarded ads as unsupported so ATT/SKAdNetwork stay out", () => {
    const client = createRewardedAdPlatformClient();
    expect(client.supportsRewardedAd).toBe(false);
  });

  it("does not import an ad SDK", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(
      resolve(here, "rewardedAdClient.ios.ts"),
      "utf8",
    );
    expect(source).not.toContain("react-native-google-mobile-ads");
  });
});
