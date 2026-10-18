import { describe, expect, it } from "vitest";

import { missingClaimSteps, missingStatus } from "@mobile/screens/guide/missing/missingGuideModel";
import { walletAmountTone, walletStatusColor } from "@mobile/screens/guide/wallet/walletGuideModel";
import { GUIDE, GUIDE_DARK } from "@mobile/design/guide/guideTokens";
import { guideDayPaletteReads } from "@mobile/test-support/guideDarkGuard";

/* Design-mix dark mode, money pages: every colour follows the theme (useGuide), including the colours the page models hand back. */
describe("design-mix dark mode · money pages", () => {
  it("source > given Wallet, Missing orders, payout methods, Withdraw and New member > no day-palette reads", () => {
    expect(
      guideDayPaletteReads([
        "src/screens/guide/wallet",
        "src/screens/guide/missing",
        "src/screens/guide/method",
        "src/screens/guide/withdraw",
        "src/screens/guide/newMember",
      ]),
    ).toEqual([]);
  });

  it("models > given the night palette > amounts, statuses and steps take the night colours; none given > the day's", () => {
    const paid = { amount: "+12.00", status: "success" } as Parameters<typeof walletAmountTone>[0];
    expect(walletAmountTone(paid, GUIDE_DARK).color).toBe(GUIDE_DARK.greenText);
    expect(walletAmountTone(paid).color).toBe(GUIDE.greenText);
    expect(walletStatusColor("pending", GUIDE_DARK)).toBe(GUIDE_DARK.amber);
    expect(missingStatus("approved", GUIDE_DARK).color).toBe(GUIDE_DARK.greenText);
    const steps = missingClaimSteps({ resolvedAt: null, status: "pending", submittedDate: "2026-10-01T00:00:00.000Z" }, "en", undefined, GUIDE_DARK);
    expect(steps.map((step) => step.dotColor)).toEqual([GUIDE_DARK.green, GUIDE_DARK.green, GUIDE_DARK.lineStrong]);
  });
});
