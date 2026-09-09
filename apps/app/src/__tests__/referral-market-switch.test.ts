import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { buildReferralRewardCards } from "@mobile/referral/referralRewardCards";

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(resolve(here, "..", rel), "utf8");

/**
 * `feature.referral` is the per-market kill switch an operator flips in the
 * admin Country OS. Deleting the ฿20 reward flag also deleted the only code
 * that read it, so setting a market to "hidden" quietly changed nothing while
 * the API still wrote an audit line saying it had.
 *
 * It now gates the reward cards — the money promises — which is the same thing
 * it always gated, minus the reward that no longer exists.
 */

describe("the per-market referral switch still switches something", () => {
  it("the referral screen reads the market state", () => {
    const screen = read("screens/CustomerReferralScreen.tsx");
    expect(screen).toContain("features.referral");
    expect(screen).toContain("resolveMarketLiveFeature");
  });

  it("the FAQs page reads it too, so the answers cannot outlive the switch", () => {
    const faqs = read("screens/CustomerFaqsScreen.tsx");
    expect(faqs).toContain("features.referral");
  });

  it("a hidden market promises nothing at all", () => {
    // The gate is applied by passing no rewards through, so this is the shape
    // the screen renders when the market is off.
    expect(
      buildReferralRewardCards({ bonusPercent: null, questTasks: [] }),
    ).toEqual([]);
  });

  it("does not resurrect the dead ฿20 environment flag to do it", () => {
    const screen = read("screens/CustomerReferralScreen.tsx");
    expect(screen).not.toContain("isReferralRewardEnabled");
  });
});
