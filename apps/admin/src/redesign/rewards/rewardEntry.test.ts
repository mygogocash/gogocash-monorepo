import { describe, expect, it } from "vitest";

import {
  memberIdHint,
  normalizedRewardEntry,
  rewardEntryProblems,
} from "./rewardEntry";

const MEMBER_ID = "507f1f77bcf86cd799439011";

const ready = {
  rewardName: "Manual quest grant",
  amount: "75",
  currency: "THB",
  memberId: MEMBER_ID,
};

describe("rewardEntryProblems", () => {
  it("accepts the grant the current route already takes", () => {
    expect(rewardEntryProblems(ready)).toBeNull();
    expect(normalizedRewardEntry(ready)).toEqual({
      reward_type: "Manual quest grant",
      reward_amount: 75,
      reward_currency: "THB",
      user: MEMBER_ID,
    });
  });

  it("lowercases the member ID and uppercases the currency", () => {
    expect(
      normalizedRewardEntry({
        ...ready,
        currency: "usd",
        memberId: MEMBER_ID.toUpperCase(),
      }),
    ).toMatchObject({ reward_currency: "USD", user: MEMBER_ID });
  });

  it("rejects an email, a short ID, commas and a third decimal", () => {
    expect(
      rewardEntryProblems({ ...ready, memberId: "member@example.com" })?.member,
    ).toMatch(/24-character member ID/);
    expect(rewardEntryProblems({ ...ready, memberId: "abc" })?.member).toMatch(
      /valid 24-character/,
    );
    expect(
      rewardEntryProblems({ ...ready, amount: "1,290.00" })?.amount,
    ).toMatch(/no commas/);
    expect(rewardEntryProblems({ ...ready, amount: "75.555" })?.amount).toMatch(
      /2 decimals/,
    );
    expect(rewardEntryProblems({ ...ready, amount: "0" })?.amount).toBeTruthy();
    expect(
      rewardEntryProblems({ ...ready, amount: "100000000.01" })?.amount,
    ).toMatch(/100,000,000/);
  });
});

describe("memberIdHint", () => {
  it("counts characters and does not call a full ID found", () => {
    expect(memberIdHint("")).toMatchObject({ state: "default" });
    expect(memberIdHint("507f1f77bcf8").help).toBe("12 of 24 characters");
    expect(memberIdHint(MEMBER_ID)).toMatchObject({
      state: "default",
      help: expect.stringMatching(/checked when you give/),
    });
    expect(memberIdHint("member@example.com").state).toBe("invalid");
  });
});
