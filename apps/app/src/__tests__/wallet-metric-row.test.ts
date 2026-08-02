import { describe, expect, it } from "vitest";

import {
  WALLET_METRIC_MIN_CARD_WIDTH,
  walletMetricRowIsCramped,
} from "@mobile/account/walletMetricRow";

// #1226 — the four Cashback Summary cards were laid out side by side whenever the
// VIEWPORT said desktop, but the width that matters is the account shell's right
// pane. At ~115px per card React Native Web broke the 18px/700 labels mid-word
// ("Withdrawa / ble — …") and wrapped each hint to five or six lines.
describe("walletMetricRowIsCramped", () => {
  it("given a pane too narrow for four cards > then the row is cramped", () => {
    // The observed desktop failure: sidebar-narrowed pane, four cards.
    expect(walletMetricRowIsCramped(520, 4)).toBe(true);
  });

  it("given a pane that seats four cards at the floor > then it is not cramped", () => {
    const gap = 10;
    const exact = 4 * WALLET_METRIC_MIN_CARD_WIDTH + 3 * gap;
    expect(walletMetricRowIsCramped(exact, 4)).toBe(false);
    expect(walletMetricRowIsCramped(exact - 1, 4)).toBe(true);
  });

  it("given fewer cards > then the same pane can afford the row", () => {
    // Two cards fit where four did not — the check scales with the count rather
    // than hardcoding the four that happen to ship today.
    expect(walletMetricRowIsCramped(520, 2)).toBe(false);
  });

  it("given an unmeasured container > then it does not pre-emptively stack", () => {
    // First paint has no layout yet; stacking then unstacking would flash.
    expect(walletMetricRowIsCramped(null, 4)).toBe(false);
  });

  it("given a single card > then the row is never cramped", () => {
    expect(walletMetricRowIsCramped(10, 1)).toBe(false);
  });
});
