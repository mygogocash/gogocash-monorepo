import { describe, expect, it } from "vitest";

import {
  MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB,
  resolveMyCashbackInclusionAmount,
  resolveMyCashbackInclusionBlocker,
  resolveWithdrawReceiveTotalTHB,
} from "@mobile/withdraw/mycashbackWithdrawInclusion";

describe("mycashbackWithdrawInclusion > given earn-to-unlock gate", () => {
  it("given MCB ON and founder 25+25 example > then includes 25", () => {
    expect(resolveMyCashbackInclusionAmount(25, 25, true, 50, 20)).toBe(25);
  });

  it("given MCB ON and available GGC below 50 > then includes 0", () => {
    expect(resolveMyCashbackInclusionAmount(25, 25, true, 49, 20)).toBe(0);
  });

  it("given MCB ON and GGC withdraw below 25 > then includes 0", () => {
    expect(resolveMyCashbackInclusionAmount(24, 25, true, 50, 20)).toBe(0);
  });

  it("given MCB ON and GGC cannot cover fee > then includes 0", () => {
    expect(resolveMyCashbackInclusionAmount(25, 25, true, 50, 30)).toBe(0);
  });

  it("given MCB ON and MCB less than GGC but floors pass > then includes full available MCB", () => {
    expect(resolveMyCashbackInclusionAmount(100, 50, true, 100, 20)).toBe(50);
  });

  it("given MCB OFF > then includes 0", () => {
    expect(resolveMyCashbackInclusionAmount(100, 50, false, 100, 20)).toBe(0);
  });

  it("given receive totals > then adds MCB on top of GGC you-will-receive", () => {
    expect(resolveWithdrawReceiveTotalTHB(5, 25)).toBe(30);
    expect(resolveWithdrawReceiveTotalTHB(80, 0)).toBe(80);
  });

  it("given blocker helper and available GGC below floor > then returns earn message", () => {
    const message = resolveMyCashbackInclusionBlocker({
      gogocashWithdrawAmount: 25,
      availableMyCashbackTHB: 25,
      includeMyCashback: true,
      availableGgcThb: 40,
      ggcWithdrawFeeThb: 20,
    });
    expect(message).toContain(String(MCB_WITHDRAW_MIN_AVAILABLE_GGC_THB));
  });
});

describe("mycashbackWithdrawInclusion > given non-finite or empty inputs", () => {
  it("given NaN/null/negative available MCB > then returns 0 even when toggle is on", () => {
    expect(resolveMyCashbackInclusionAmount(80, Number.NaN, true, 100, 20)).toBe(
      0,
    );
    expect(resolveMyCashbackInclusionAmount(80, null, true, 100, 20)).toBe(0);
    expect(resolveMyCashbackInclusionAmount(80, undefined, true, 100, 20)).toBe(
      0,
    );
    expect(resolveMyCashbackInclusionAmount(80, -10, true, 100, 20)).toBe(0);
  });

  it("given non-positive GGC withdraw amount > then returns 0", () => {
    expect(resolveMyCashbackInclusionAmount(0, 50, true, 100, 20)).toBe(0);
    expect(resolveMyCashbackInclusionAmount(-1, 50, true, 100, 20)).toBe(0);
  });

  it("given non-finite receive inputs > then treats them as 0", () => {
    expect(resolveWithdrawReceiveTotalTHB(Number.NaN, 50)).toBe(50);
    expect(resolveWithdrawReceiveTotalTHB(60, Number.NaN)).toBe(60);
  });

  it("given toggle on but inclusion resolves to 0 > then receive total stays GGC-only", () => {
    const included = resolveMyCashbackInclusionAmount(80, 0, true, 100, 20);
    expect(included).toBe(0);
    expect(resolveWithdrawReceiveTotalTHB(60, included)).toBe(60);
    expect(included > 0).toBe(false);
  });
});
