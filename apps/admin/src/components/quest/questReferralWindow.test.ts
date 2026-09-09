import { describe, expect, it } from "vitest";

import { referralSplitNotice } from "./questReferralSplit";
import { questWinnerGate } from "./questWinnerGate";

/**
 * Two things the referral rules changed that admin never mentioned.
 *
 * The friend gets 90 days from signing up to make the purchase that pays the
 * second half. Nobody setting up a task was told that, so nobody could plan a
 * campaign around it.
 *
 * And because that half can land long after the quest closes — the owner
 * allowed late points to join a closed quest's score — "Winners — final" can
 * open while a referral score is still able to move.
 */

const splitTask = {
  task_type: "friend_referral",
  completion_rule: "first_earning_conversion" as const,
  points: 200,
};

describe("the friend's 90-day window is stated where the rule is chosen", () => {
  it("names the window on the split rule", () => {
    expect(referralSplitNotice(splitTask)?.message).toMatch(/90 days/);
  });

  it("still says what each half is worth", () => {
    const message = referralSplitNotice(splitTask)?.message ?? "";
    expect(message).toContain("100");
  });

  it("says nothing about a window on an odd value — that is the error to fix", () => {
    const odd = referralSplitNotice({ ...splitTask, points: 201 });
    expect(odd?.even).toBe(false);
    expect(odd?.message).not.toMatch(/90 days/);
  });

  it("stays silent on an account-only task, which has no purchase to time", () => {
    expect(
      referralSplitNotice({ ...splitTask, completion_rule: "account_created" }),
    ).toBeNull();
  });
});

describe("Winners — final warns when a referral half can still land", () => {
  const settled = {
    startDate: "2026-07-01T00:00:00.000Z",
    endDate: "2026-07-31T00:00:00.000Z",
    rewardDistributionDelayDays: 7,
    now: new Date("2026-09-30T00:00:00.000Z"),
  };

  it("still opens — the gate is not blocked, only qualified", () => {
    const gate = questWinnerGate({
      ...settled,
      hasReferralPurchaseTask: true,
    });
    expect(gate.state).toBe("final");
    expect(gate.open).toBe(true);
  });

  it("says a late referral half can still move the order", () => {
    const gate = questWinnerGate({
      ...settled,
      hasReferralPurchaseTask: true,
    });
    expect(gate.body).toMatch(/referral/i);
    expect(gate.body).toMatch(/90 days/);
  });

  it("leaves the plain message alone for a quest with no such task", () => {
    const gate = questWinnerGate({
      ...settled,
      hasReferralPurchaseTask: false,
    });
    expect(gate.body).toBe("Safe to announce. Contact details ready to copy.");
  });

  it("defaults to the plain message when the caller does not say", () => {
    expect(questWinnerGate(settled).body).toBe(
      "Safe to announce. Contact details ready to copy.",
    );
  });
});
