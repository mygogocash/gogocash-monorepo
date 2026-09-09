import { describe, expect, it } from "vitest";

import { webWalletCashbackSummary } from "@mobile/design/webDesignParity";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * "Total earned" used to be purchase cashback and nothing else, so its hint
 * said so. It now also holds GoGoQuest prize money and referral bonus cash —
 * both paid as real approved conversions — and a customer reading the old hint
 * cannot account for the difference between it and what they spent.
 */

const totalEarned = webWalletCashbackSummary.metrics.find(
  (m) => m.metricId === "totalEarned",
);

describe("wallet Total earned > its hint names every source", () => {
  it("still exists as the primary metric", () => {
    expect(totalEarned).toBeDefined();
    expect(totalEarned?.primary).toBe(true);
  });

  it("no longer claims the total is only purchase cashback", () => {
    expect(totalEarned?.hint).not.toContain("from your GoGoCash purchases");
  });

  it("names all three things that add to it", () => {
    const hint = totalEarned?.hint ?? "";
    expect(hint).toMatch(/cashback/i);
    expect(hint).toMatch(/referral/i);
    expect(hint).toMatch(/GoGoQuest/i);
  });

  for (const locale of ["th", "vi"] as const) {
    it(`reads in ${locale}, not English`, () => {
      const hint = totalEarned?.hint ?? "";
      expect(translateCopy(hint, locale)).not.toBe(hint);
    });
  }
});
