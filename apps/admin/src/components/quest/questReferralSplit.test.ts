import { describe, expect, it } from "vitest";

import { referralSplitNotice } from "./questReferralSplit";
import { questTaskErrors } from "./questTaskEditor";

describe("referralSplitNotice", () => {
  it("given a non-referral task > says nothing", () => {
    expect(
      referralSplitNotice({ task_type: "brand_purchase", points: 11 }),
    ).toBeNull();
  });

  it("given account-only referral > says nothing, nothing is split", () => {
    expect(
      referralSplitNotice({
        task_type: "friend_referral",
        completion_rule: "account_created",
        points: 11,
      }),
    ).toBeNull();
  });

  it("given account+purchase with an even value > shows both halves", () => {
    expect(
      referralSplitNotice({
        task_type: "friend_referral",
        completion_rule: "first_earning_conversion",
        points: 10,
      }),
    ).toEqual({
      even: true,
      joined: 5,
      purchased: 5,
      message:
        "Splits in half: 5 points when the friend joins, 5 more when their cashback is approved. The friend has 90 days from signing up to buy.",
    });
  });

  it("given account+purchase with an odd value > refuses it and says why", () => {
    expect(
      referralSplitNotice({
        task_type: "friend_referral",
        completion_rule: "first_earning_conversion",
        points: 11,
      }),
    ).toEqual({
      even: false,
      joined: 5,
      purchased: 6,
      message:
        "11 cannot split in half. Use an even number of points for this rule.",
    });
  });

  it("given a referral task with no rule chosen yet > treats it as account-only", () => {
    expect(
      referralSplitNotice({ task_type: "friend_referral", points: 11 }),
    ).toBeNull();
  });
});

describe("questTaskErrors blocks an unsplittable referral", () => {
  const draft = (
    points: number,
    completionRule: "account_created" | "first_earning_conversion",
  ) => ({
    clientId: "c1",
    task_type: "friend_referral" as const,
    points,
    enabled: true,
    wording_en: "Invite a friend",
    completion_rule: completionRule,
  });

  it("given account+purchase with an odd value > returns the split error", () => {
    expect(questTaskErrors([draft(11, "first_earning_conversion")])).toEqual([
      "11 cannot split in half. Use an even number of points for this rule.",
    ]);
  });

  it("given account+purchase with an even value > accepts it", () => {
    expect(questTaskErrors([draft(10, "first_earning_conversion")])).toEqual([
      null,
    ]);
  });

  it("given account-only with an odd value > accepts it", () => {
    expect(questTaskErrors([draft(11, "account_created")])).toEqual([null]);
  });
});
