import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { RewardedAdsSurface } from "./RewardedAdsSurface";
import { createRewardedAdPlatformClient } from "./rewardedAdClient.web";
import { shouldMountRewardedAdsSurface } from "./rewardedAdClient.types";

describe("RewardedAdsSurface", () => {
  it("does not mount on web even when the JS flag is on", () => {
    const client = createRewardedAdPlatformClient();
    expect(
      shouldMountRewardedAdsSurface({
        enabled: true,
        supportsRewardedAd: client.supportsRewardedAd,
      }),
    ).toBe(false);
    const { container } = render(
      createElement(RewardedAdsSurface, {
        client,
        enabled: true,
        children: createElement("div", { "data-testid": "ad-host" }, "Watch"),
      }),
    );
    expect(container.innerHTML).toBe("");
  });

  it("mounts only when the flag is on and the platform supports ads", () => {
    const client = {
      supportsRewardedAd: true,
      configure: async () => undefined,
      load: async () => undefined,
      show: async () => ({ outcome: "dismissed_early" as const }),
    };
    const { container } = render(
      createElement(RewardedAdsSurface, {
        client,
        enabled: true,
        children: createElement("div", null, "Watch"),
      }),
    );
    expect(container.textContent).toBe("Watch");
  });
});
