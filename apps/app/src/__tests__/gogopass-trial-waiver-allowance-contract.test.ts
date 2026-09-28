import { describe, expect, it } from "vitest";
import {
  isGoGoPassSubscriptionStatus,
  parseGoGoPassSubscriptionStatus,
} from "@gogocash/contracts";

/**
 * `trialFeeWaiverAllowance` (shared contract decision, G1 implements, G3
 * consumes): how many withdrawal-fee waivers the server's trial-benefit
 * policy still grants this member. Sent only while `periodType` is `trial`;
 * 0 or absent otherwise. The tolerant parser drops invalid values instead of
 * rejecting the whole status.
 */
const trialStatus = {
  allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  enabled: true,
  entitlementId: "gogopass",
  isActive: true,
  periodType: "trial",
  status: "active",
} as const;

describe("GoGoPass status contract: trialFeeWaiverAllowance", () => {
  it.each([0, 1, 2])(
    "given a trial status with allowance %i > then the strict guard and the parser keep it",
    (allowance) => {
      const payload = { ...trialStatus, trialFeeWaiverAllowance: allowance };
      expect(isGoGoPassSubscriptionStatus(payload)).toBe(true);
      expect(parseGoGoPassSubscriptionStatus(payload)).toMatchObject({
        trialFeeWaiverAllowance: allowance,
      });
    },
  );

  it.each([
    ["a negative count", -1],
    ["a fraction", 0.5],
    ["a string", "1"],
    ["a non-finite number", Number.POSITIVE_INFINITY],
    ["null", null],
  ])(
    "given %s > then the strict guard rejects it and the tolerant parser drops only that field",
    (_label, allowance) => {
      const payload = { ...trialStatus, trialFeeWaiverAllowance: allowance };
      expect(isGoGoPassSubscriptionStatus(payload)).toBe(false);
      const parsed = parseGoGoPassSubscriptionStatus(payload);
      expect(parsed).not.toBeNull();
      expect(parsed).not.toHaveProperty("trialFeeWaiverAllowance");
      expect(parsed).toMatchObject({ isActive: true, periodType: "trial" });
    },
  );

  it.each([
    ["a paid period", { periodType: "normal" }],
    ["no period", {}],
  ])(
    "given %s > then the parser drops an allowance the server may only send during a trial",
    (_label, period) => {
      const { periodType: _trial, ...rest } = trialStatus;
      const parsed = parseGoGoPassSubscriptionStatus({
        ...rest,
        ...period,
        trialFeeWaiverAllowance: 1,
      });
      expect(parsed).not.toBeNull();
      expect(parsed).not.toHaveProperty("trialFeeWaiverAllowance");
    },
  );

  it("given an unknown period the parser drops > then the allowance tied to it is dropped too", () => {
    const parsed = parseGoGoPassSubscriptionStatus({
      ...trialStatus,
      periodType: "lifetime",
      trialFeeWaiverAllowance: 1,
    });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("periodType");
    expect(parsed).not.toHaveProperty("trialFeeWaiverAllowance");
  });
});
