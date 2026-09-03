import { createElement } from "react";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { DailyBonusSection } from "./DailyBonusSection";
import { createRewardedAdPlatformClient } from "./rewardedAdClient.web";
import { DAILY_BONUS_COPY } from "./dailyBonusCopy";

describe("DailyBonusSection", () => {
  it("does not mount the Daily Bonus card on web even when the JS flag is on", () => {
    const { container, queryByText } = render(
      createElement(DailyBonusSection, {
        client: createRewardedAdPlatformClient(),
        enabled: true,
      }),
    );
    expect(queryByText(DAILY_BONUS_COPY.title)).toBeNull();
    expect(container.textContent).toBe("");
  });

  it("does not mount when the fail-open flag is pinned off", () => {
    const { container } = render(
      createElement(DailyBonusSection, {
        client: {
          supportsRewardedAd: true,
          configure: async () => undefined,
          load: async () => undefined,
          show: async () => ({ outcome: "dismissed_early" as const }),
        },
        enabled: false,
      }),
    );
    expect(container.textContent).toBe("");
  });
});
