import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import {
  SPEND_PIE_SHARE_UNLOCK_IMPORTS,
  isSpendPieShareUnlocked,
} from "@mobile/spend/spendShare";

describe("GoGoSpend LINE pie share unlock (#2121 P1)", () => {
  it("keeps share locked below 20 successful imports", () => {
    expect(SPEND_PIE_SHARE_UNLOCK_IMPORTS).toBe(20);
    expect(isSpendPieShareUnlocked(0)).toBe(false);
    expect(isSpendPieShareUnlocked(19)).toBe(false);
    expect(isSpendPieShareUnlocked(Number.NaN)).toBe(false);
    expect(isSpendPieShareUnlocked(-1)).toBe(false);
  });

  it("unlocks share at 20 successful imports", () => {
    expect(isSpendPieShareUnlocked(20)).toBe(true);
    expect(isSpendPieShareUnlocked(21)).toBe(true);
  });

  it("translates the locked copy to Thai and Vietnamese", () => {
    const english = "Share unlocks after 20 successful imports";
    expect(translateCopy(english, "th")).not.toBe(english);
    expect(translateCopy(english, "vi")).not.toBe(english);
  });
});
