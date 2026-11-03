import { describe, expect, it } from "vitest";

import type { RewardListIntent, RewardListRow } from "@/lib/rewardListCommand";
import type { AdminFeatureStatus } from "@/types/adminModules";

import {
  giveMode,
  listChip,
  listDoneWords,
  listGiveLabel,
  listRowProblem,
  listSummaryWords,
  listTickText,
  rewardListSwitch,
  rowOutcomeWords,
} from "./rewardListModel";
import { MEMBER_A, MEMBER_B } from "./rewardsFixtures";

function intentOf(
  user: string,
  overrides: Partial<RewardListIntent> = {},
): RewardListIntent {
  return {
    user,
    reward_kind: "giveaway",
    reason: "Quiz winner",
    reference: "",
    amount: "30",
    currency: "THB",
    pay_at: null,
    ...overrides,
  };
}

function row(
  user: string,
  overrides: Partial<RewardListRow> = {},
): RewardListRow {
  return {
    id: `row-${user}`,
    intent: intentOf(user),
    key: "admin-reward:k1",
    sent: true,
    answer: null,
    ...overrides,
  };
}

function listFeature(enabled: boolean): AdminFeatureStatus[] {
  return [
    {
      key: "reward_list" as AdminFeatureStatus["key"],
      label: "Give a list of rewards",
      enabled,
      whenOff: "",
    },
  ];
}

describe("rewardListModel (#4373 slice 2a)", () => {
  it("draws the list only while the server reports reward_list on; a kept list always, a waiting single reward first", () => {
    expect(rewardListSwitch({ data: undefined, isError: false })).toBe(
      "loading",
    );
    expect(rewardListSwitch({ data: undefined, isError: true })).toBe("off");
    expect(rewardListSwitch({ data: listFeature(true), isError: false })).toBe(
      "on",
    );
    expect(rewardListSwitch({ data: listFeature(false), isError: false })).toBe(
      "off",
    );
    expect(rewardListSwitch({ data: [], isError: false })).toBe("off");
    const base = { ready: true, singlePending: false, listSaved: false };
    expect(giveMode({ ...base, listSwitch: "on" })).toBe("list");
    expect(giveMode({ ...base, listSwitch: "off" })).toBe("single");
    expect(giveMode({ ...base, listSwitch: "loading" })).toBe("loading");
    expect(giveMode({ ...base, ready: false, listSwitch: "on" })).toBe(
      "loading",
    );
    expect(giveMode({ ...base, listSwitch: "off", listSaved: true })).toBe(
      "list",
    );
    expect(giveMode({ ...base, listSwitch: "on", singlePending: true })).toBe(
      "single",
    );
  });

  it("keeps Review off until a giveaway or prize, an amount within the cap and a reason of at most 500 characters are set", () => {
    const draft = {
      kind: "giveaway" as const,
      reference: "",
      currency: "THB" as const,
      amount: "30",
      reason: "Quiz winner",
    };
    expect(listRowProblem(draft)).toBeNull();
    expect(listRowProblem({ ...draft, kind: "" })).toBe("Choose a type.");
    expect(listRowProblem({ ...draft, kind: "compensation" })).toBe(
      "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. A compensation with no order comes here once the server allows it.",
    );
    expect(listRowProblem({ ...draft, amount: "10000.01" })).toBe(
      "A reward can be at most 10,000.00 THB.",
    );
    expect(
      listRowProblem({ ...draft, currency: "USD", amount: "300.01" }),
    ).toBe("A reward can be at most 300.00 USD.");
    expect(listRowProblem({ ...draft, reason: "x".repeat(500) })).toBeNull();
    expect(listRowProblem({ ...draft, reason: "x".repeat(501) })).toBe(
      "A reason is at most 500 characters.",
    );
    expect(listRowProblem({ ...draft, reference: "x".repeat(201) })).toBe(
      "A reference is at most 200 characters.",
    );
  });

  it("counts the list and adds each currency in whole minor units, never across currencies", () => {
    const a = intentOf(MEMBER_A);
    expect(listChip([a])).toBe("1 reward · 30.00 THB");
    expect(listChip([a, intentOf(MEMBER_B, { amount: "1234.5" })])).toBe(
      "2 rewards · 1,264.50 THB",
    );
    expect(
      listChip([a, intentOf(MEMBER_B, { amount: "0.29", currency: "USD" })]),
    ).toBe("2 rewards · 30.00 THB · 0.29 USD");
    expect(listGiveLabel(1)).toBe("Give 1 reward");
    expect(listGiveLabel(3)).toBe("Give 3 rewards");
    expect(listTickText(1)).toBe(
      "I checked the member, the type, the amount and the reason. It goes into the member's wallet now, and this can't be undone here.",
    );
    expect(listTickText(2)).toBe(
      "I checked both members, types, amounts and reasons. Each reward goes into its member's wallet now, and this can't be undone here.",
    );
    expect(listTickText(3)).toBe(
      "I checked all 3 members, types, amounts and reasons. Each reward goes into its member's wallet now, and this can't be undone here.",
    );
  });

  it("words each row's answer from the server's code, and says when an earlier send may have given it", () => {
    expect(rowOutcomeWords(row(MEMBER_A))).toBe(
      "No clear answer yet, so it may have been given. Give the list again: it is sent with the same key and never pays twice.",
    );
    expect(rowOutcomeWords(row(MEMBER_A, { sent: false }))).toBeNull();
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          answer: { outcome: "paid", record_id: "rec-1", replayed: false },
        }),
      ),
    ).toBe("Given. In the member's wallet now.");
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          answer: { outcome: "paid", record_id: "rec-1", replayed: true },
        }),
      ),
    ).toBe("Already given by an earlier send. Not paid again.");
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          key: null,
          sent: false,
          answer: { outcome: "not_given", code: "wallet_frozen" },
        }),
      ),
    ).toBe(
      "Not given: the member's wallet is frozen. Unfreeze it, then give the list again.",
    );
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          answer: { outcome: "not_given", code: "account_closed" },
        }),
      ),
    ).toBe(
      "Not given: the account is closed (anonymized, being deleted, or merged into another account). An earlier send had no clear answer, so check Given rewards before giving it again.",
    );
    expect(
      rowOutcomeWords(
        row(MEMBER_A, { answer: { outcome: "not_given", code: "failed" } }),
      ),
    ).toBe(
      "Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice.",
    );
  });

  it("says done from the proven answers only: a replayed reward is never counted as given now", () => {
    const paid = (user: string, replayed = false) =>
      row(user, { answer: { outcome: "paid", record_id: "rec-1", replayed } });
    expect(listDoneWords([paid(MEMBER_A)], "admin.ad")).toBe(
      "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad.",
    );
    expect(listDoneWords([paid(MEMBER_A), paid(MEMBER_B)], "")).toBe(
      "Given. 2 rewards (60.00 THB) are in the members' wallets now. Logged as given by you.",
    );
    expect(
      listDoneWords([paid(MEMBER_A), paid(MEMBER_B, true)], "admin.ad"),
    ).toBe(
      "Given. 1 reward (30.00 THB) is in the member's wallet now. 1 reward was already given by an earlier send and not paid again. Logged as given by admin.ad.",
    );
    expect(listDoneWords([paid(MEMBER_A, true)], "admin.ad")).toBe(
      "1 reward was already given by an earlier send and not paid again. Logged as given by admin.ad.",
    );
    expect(
      listSummaryWords([
        paid(MEMBER_A),
        row(MEMBER_B, {
          key: null,
          sent: false,
          answer: { outcome: "not_given", code: "wallet_frozen" },
        }),
      ]),
    ).toBe("1 given, 1 not given. Each reward's answer is on its card below.");
  });
});
