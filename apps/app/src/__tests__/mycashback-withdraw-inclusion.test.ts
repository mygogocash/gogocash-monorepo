import { describe, expect, it } from "vitest";

import {
  resolveMyCashbackInclusionAmount,
  resolveWithdrawReceiveTotalTHB,
} from "@mobile/withdraw/mycashbackWithdrawInclusion";

describe("mycashbackWithdrawInclusion > given #1159 examples", () => {
  it("given MCB ON and equal/greater MCB > then includes amount matching GGC", () => {
    expect(resolveMyCashbackInclusionAmount(80, 100, true)).toBe(80);
  });

  it("given MCB ON and MCB less than GGC > then includes full available MCB", () => {
    expect(resolveMyCashbackInclusionAmount(100, 50, true)).toBe(50);
  });

  it("given MCB OFF > then includes 0", () => {
    expect(resolveMyCashbackInclusionAmount(100, 50, false)).toBe(0);
  });

  it("given receive totals > then adds MCB on top of GGC you-will-receive", () => {
    // Example 1: GGC 80 − fee 20 = 60 receive from preview; + MCB 80 → 140
    expect(resolveWithdrawReceiveTotalTHB(60, 80)).toBe(140);
    // Example 2: 100 − 20 = 80 + 50 → 130
    expect(resolveWithdrawReceiveTotalTHB(80, 50)).toBe(130);
    // Example 3: OFF
    expect(resolveWithdrawReceiveTotalTHB(80, 0)).toBe(80);
  });
});
