import { describe, expect, it } from "vitest";

import { ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES } from "@gogocash/contracts";

import {
  normalizeRewardGrantIntent,
  rewardKeyReleased,
} from "@/lib/rewardGrantCommand";

import { formatDateTimeLine } from "../format";
import { isRefusal } from "../ui/refusal";
import {
  MEMBER_A,
  MEMBER_B,
  REWARDS_SUMMARY,
  historyRow,
  lookupHit,
} from "./rewardsFixtures";
import {
  amountProblem,
  doneWords,
  draftProblem,
  duplicateWords,
  earlierSameReference,
  mayGiveReward,
  memberIdNote,
  moneyText,
  payoutLine,
  pendingPayoutLine,
  pendingRewardOf,
  readyMember,
  rewardFrames,
  rewardIntent,
  rewardPayload,
  typedMoneyText,
  unsureWords,
  type RewardReview,
} from "./rewardsModel";

const REASON = "LINE OA birthday giveaway winner";

const REVIEW: RewardReview = {
  id: 1,
  memberId: MEMBER_A,
  memberName: "somchai.k",
  kind: "giveaway",
  reference: "Campaign LINE-1014",
  currency: "THB",
  amount: "30",
  reason: REASON,
};

describe("rewardsModel (#4373)", () => {
  it("lets only a head-office Super Admin or Accountant give", () => {
    expect(mayGiveReward("super_admin", "superadmin", true)).toBe(true);
    expect(mayGiveReward("accountant", "accountant", true)).toBe(true);
    expect(mayGiveReward(undefined, "superadmin", true)).toBe(true);
    expect(mayGiveReward("super_admin", "superadmin", false)).toBe(false);
    expect(mayGiveReward("admin", "approver", true)).toBe(false);
    expect(mayGiveReward("editor", "support", true)).toBe(false);
    expect(mayGiveReward("viewer", "viewer", true)).toBe(false);
    expect(mayGiveReward(undefined, undefined, true)).toBe(false);
  });

  it("reads the amount as text into whole minor units and pre-checks the cap", () => {
    expect(amountProblem("30", "THB")).toBeNull();
    expect(amountProblem(" 30.5 ", "THB")).toBeNull();
    expect(amountProblem("10000", "THB")).toBeNull();
    expect(amountProblem("10000.01", "THB")).toBe(
      "A reward can be at most 10,000.00 THB.",
    );
    expect(amountProblem("300", "USD")).toBeNull();
    expect(amountProblem("300.01", "USD")).toBe(
      "A reward can be at most 300.00 USD.",
    );
    for (const bad of ["", "0", "1,290.00", "75.555", "007", "1e3", "-5"]) {
      expect(amountProblem(bad, "THB")).toBe(
        "A number above 0, up to 2 decimals, no commas.",
      );
    }
  });

  it("lets Review use only a member found by its member ID, for the text in the box, with a wallet that is not frozen", () => {
    const found = { text: MEMBER_A, member: lookupHit(MEMBER_A, "somchai.k") };
    expect(readyMember(found, MEMBER_A)?.userId).toBe(MEMBER_A);
    expect(readyMember(found, ` ${MEMBER_A.toUpperCase()} `)?.userId).toBe(
      MEMBER_A,
    );
    expect(readyMember(found, "665f0c0ffee00000000000a4")).toBeNull();
    expect(readyMember(null, MEMBER_A)).toBeNull();
    const frozen = {
      text: MEMBER_A,
      member: lookupHit(MEMBER_A, "nok.p", { walletFrozen: true }),
    };
    expect(readyMember(frozen, MEMBER_A)).toBeNull();
    const byEmail = {
      text: "member1@example.test",
      member: lookupHit(MEMBER_A, "somchai.k", { matchedBy: "email" }),
    };
    expect(readyMember(byEmail, "member1@example.test")).toBeNull();
    expect(memberIdNote(byEmail, "member1@example.test")).toBe(
      "Rewards go by member ID. Paste the 24-character member ID from their profile.",
    );
    expect(memberIdNote(found, MEMBER_A)).toBeNull();
  });

  it("keeps Review off until a type, an amount and a reason are set, and always for compensation", () => {
    const draft = {
      kind: "giveaway" as const,
      reference: "",
      currency: "THB" as const,
      amount: "30",
      reason: "Quiz winner",
    };
    expect(draftProblem(draft)).toBeNull();
    expect(draftProblem({ ...draft, kind: "" })).toBe("Choose a type.");
    expect(draftProblem({ ...draft, kind: "compensation" })).toBe(
      "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. A compensation with no order comes here once the server allows it.",
    );
    expect(draftProblem({ ...draft, reason: "   " })).toBe("Enter a reason.");
    expect(draftProblem({ ...draft, reason: "x".repeat(201) })).toBe(
      "A reason is at most 200 characters.",
    );
    expect(draftProblem({ ...draft, reference: "x".repeat(201) })).toBe(
      "A reference is at most 200 characters.",
    );
    expect(draftProblem({ ...draft, amount: "10000.01" })).toBe(
      "A reward can be at most 10,000.00 THB.",
    );
  });

  it("checks a not-for-an-order ticket the way the server does, and leaves an order compensation blocked", () => {
    const marked = {
      kind: "compensation" as const,
      notForOrder: true,
      reference: "CS-2041",
      currency: "THB" as const,
      amount: "30",
      reason: "Payout was three days late",
    };
    const invalid =
      ADMIN_V2_COMPENSATION_NOT_FOR_ORDER_MESSAGES.COMPENSATION_TICKET_INVALID;
    expect(draftProblem({ ...marked, reference: "12" })).toBe(invalid);
    expect(draftProblem({ ...marked, reference: `1${"a".repeat(100)}` })).toBe(
      invalid,
    );
    expect(draftProblem({ ...marked, reference: "CS-\n2041" })).toBe(invalid);
    expect(draftProblem({ ...marked, reference: "no-digit" })).toBe(invalid);
    expect(draftProblem(marked)).toBeNull();
    expect(draftProblem({ ...marked, notForOrder: false })).toBe(
      "Compensation must name its order. Give it from the member's page with Add extra cashback, type Compensation. A compensation with no order comes here once the server allows it.",
    );
  });

  it("sends Type, Reference and Reason with the reward, the reason naming it", () => {
    expect(rewardPayload(REVIEW)).toEqual({
      reward_type: REASON,
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "giveaway",
      reason: REASON,
      reference: "Campaign LINE-1014",
    });
    expect(rewardPayload({ ...REVIEW, reference: "", amount: "0.29" })).toEqual(
      {
        reward_type: REASON,
        reward_amount: 0.29,
        reward_currency: "THB",
        user: MEMBER_A,
        reward_kind: "giveaway",
        reason: REASON,
      },
    );
    expect(payoutLine(REVIEW)).toBe("Giveaway · Campaign LINE-1014");
    expect(payoutLine({ ...REVIEW, kind: "prize", reference: "" })).toBe(
      "Prize",
    );
    const marked: RewardReview = {
      ...REVIEW,
      kind: "compensation",
      reference: "CS-2041",
      reason: "Payout was three days late",
      notForOrder: true,
    };
    expect(rewardPayload(marked)).toEqual({
      reward_type: "Payout was three days late",
      reward_amount: 30,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "compensation",
      reason: "Payout was three days late",
      reference: "CS-2041",
      not_for_order: true,
    });
    expect(rewardPayload(marked)).not.toHaveProperty("order_partner");
    expect(rewardPayload(marked)).not.toHaveProperty("order_shop_offer_id");
    expect(rewardPayload(marked)).not.toHaveProperty("order_number");
    expect(
      rewardPayload({ ...REVIEW, kind: "compensation" }),
    ).not.toHaveProperty("not_for_order");
  });

  it("finds an earlier reward with the whole reference, case and spaces ignored, and words the warning", () => {
    const rows = [
      historyRow({ reference: "Campaign LINE-1012" }),
      historyRow({ reference: " campaign line-1014 " }),
    ];
    expect(earlierSameReference(rows, "Campaign LINE-1014")).toBe(rows[1]);
    expect(earlierSameReference(rows, "Campaign LINE-101")).toBeNull();
    expect(earlierSameReference(rows, "  ")).toBeNull();
    expect(duplicateWords(rows[1], " Campaign LINE-1014 ", "somchai.k")).toBe(
      `somchai.k already got Campaign LINE-1014 on ${formatDateTimeLine("2026-10-14T12:00:00.000Z")}. Check before giving it again.`,
    );
  });

  it("writes money from whole minor units: cut, never rounded", () => {
    expect(moneyText(75.559, "THB")).toBe("75.55 THB");
    expect(moneyText(12345678.9, "USD")).toBe("12,345,678.90 USD");
    expect(moneyText(0, "THB")).toBe("0.00 THB");
    expect(typedMoneyText("30", "THB")).toBe("30.00 THB");
    expect(typedMoneyText("1234.5", "USD")).toBe("1,234.50 USD");
  });

  it("builds the drawn frames from the server's totals, in the Bangkok month", () => {
    const frames = rewardFrames(REWARDS_SUMMARY);
    expect(frames.totals).toEqual([
      expect.objectContaining({
        label: "Given in October 2026",
        value: "620.00",
        unit: "THB",
        sub: "5 rewards · 5 members",
        barLabel: "Prizes 89%, Giveaways 5%, Compensation 6%",
        segments: [
          { value: 55000, color: "gold" },
          { value: 3000, color: "green" },
          { value: 4000, color: "violet" },
        ],
      }),
      expect.objectContaining({
        label: "Given in 2026",
        value: "14,870.00",
        unit: "THB",
        sub: "112 rewards · 64 members",
        barLabel: "Prizes 70%, Giveaways 20%, Compensation 10%",
      }),
    ]);
    expect(
      frames.types.map((type) => [type.key, type.value, type.pct, type.sub]),
    ).toEqual([
      ["prize", "550.00", "89%", "3 rewards this month"],
      ["giveaway", "30.00", "5%", "1 reward this month"],
      ["compensation", "40.00", "6%", "1 reward this month"],
    ]);
    expect(frames.types[0]).toMatchObject({
      title: "Show only prizes in Given rewards",
      pressedTitle: "Show all types in Given rewards",
    });
    expect(frames.others).toEqual([
      "Also given in USD: 0.00 USD in October 2026, 25.50 USD in 2026.",
    ]);
    const november = rewardFrames({
      ...REWARDS_SUMMARY,
      asOf: "2026-10-31T17:30:00.000Z",
    });
    expect(november.totals[0]?.label).toBe("Given in November 2026");
  });

  it("releases a first send's key on the classic sure refusals and a merge, and keeps a retry's key on every refusal but a 400 or a 422 (#5410)", () => {
    const first = (error: unknown) => rewardKeyReleased(error, false);
    const retry = (error: unknown) => rewardKeyReleased(error, true);
    for (const status of [400, 401, 403, 404, 422]) {
      expect(first({ status })).toBe(true);
    }
    expect(
      first({ status: 409, code: "ADMIN_ACTOR_PRECONDITION_FAILED" }),
    ).toBe(true);
    expect(first({ status: 409, code: "MEMBER_ACCOUNT_MERGED" })).toBe(true);
    expect(first({ status: 409 })).toBe(false);
    expect(first({ status: 0 })).toBe(false);
    expect(first({ status: 503 })).toBe(false);
    expect(first(new Error("lost"))).toBe(false);
    expect(retry({ status: 400 })).toBe(true);
    expect(retry({ status: 422 })).toBe(true);
    expect(retry({ status: 403, code: "MEMBER_WALLET_FROZEN" })).toBe(false);
    expect(retry({ status: 403, code: "MEMBER_ACCOUNT_CLOSED" })).toBe(false);
    expect(retry({ status: 403 })).toBe(false);
    expect(retry({ status: 401 })).toBe(false);
    expect(retry({ status: 404 })).toBe(false);
    expect(
      retry({ status: 409, code: "ADMIN_ACTOR_PRECONDITION_FAILED" }),
    ).toBe(false);
    expect(retry({ status: 409, code: "MEMBER_ACCOUNT_MERGED" })).toBe(false);
    expect(retry({ status: 0 })).toBe(false);
    const switchedOff = {
      status: 503,
      code: "COMPENSATION_NOT_FOR_ORDER_OFF",
    };
    expect(first(switchedOff)).toBe(true);
    expect(retry(switchedOff)).toBe(true);
    expect(first({ status: 503, code: "SOMETHING_ELSE" })).toBe(false);
    expect(retry({ status: 503, code: "COMPENSATION_NOT_FOR_ORDER_OFF" })).toBe(
      true,
    );
    expect(first({ status: 0, code: "COMPENSATION_NOT_FOR_ORDER_OFF" })).toBe(
      false,
    );
    expect(isRefusal(switchedOff)).toBe(false);
    expect(isRefusal({ status: 403 })).toBe(true);
    expect(isRefusal({ status: 500 })).toBe(false);
    expect(isRefusal(null)).toBe(false);
  });

  it("never lets a lookup hit for another member ID enable Review", () => {
    expect(
      readyMember(
        { text: MEMBER_B, member: lookupHit(MEMBER_A, "somchai.k") },
        MEMBER_B,
      ),
    ).toBeNull();
  });

  it("reads a pending reward from its stored intent, and replays only what this page can send again", () => {
    const stored = normalizeRewardGrantIntent(rewardPayload(REVIEW));
    const pending = pendingRewardOf(stored);
    expect(pending).toEqual({
      memberId: MEMBER_A,
      amount: "30",
      currency: "THB",
      kind: "giveaway",
      reference: "Campaign LINE-1014",
      reason: REASON,
      review: {
        memberId: MEMBER_A,
        memberName: null,
        kind: "giveaway",
        reference: "Campaign LINE-1014",
        currency: "THB",
        amount: "30",
        reason: REASON,
      },
    });
    expect(
      normalizeRewardGrantIntent(
        rewardPayload({
          id: 9,
          ...(pending?.review ?? { ...REVIEW, amount: "0" }),
        }),
      ),
    ).toBe(stored);
    expect(pending && pendingPayoutLine(pending)).toBe(
      "Giveaway · Campaign LINE-1014",
    );
    // #5377 item 1: a compensation the classic form left waiting is rebuilt
    // too, so Retry replays exactly its stored intent (and so its key).
    const compensationIntent = normalizeRewardGrantIntent({
      reward_type: "Order not tracked",
      reward_amount: 75,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "compensation",
      reason: "Order not tracked",
      reference: "Ticket 4855",
    });
    const compensation = pendingRewardOf(compensationIntent);
    expect(compensation).toMatchObject({
      kind: "compensation",
      amount: "75",
      review: {
        memberId: MEMBER_A,
        memberName: null,
        kind: "compensation",
        reference: "Ticket 4855",
        currency: "THB",
        amount: "75",
        reason: "Order not tracked",
      },
    });
    expect(
      compensation?.review && rewardIntent({ id: 3, ...compensation.review }),
    ).toBe(compensationIntent);
    expect(
      compensation?.review && payoutLine({ id: 3, ...compensation.review }),
    ).toBe("Compensation · Ticket 4855");
    expect(compensation && pendingPayoutLine(compensation)).toBe(
      "Compensation · Ticket 4855",
    );
    expect(compensation?.review).not.toHaveProperty("notForOrder");
    const markedIntent = normalizeRewardGrantIntent({
      reward_type: "Payout was three days late",
      reward_amount: 50,
      reward_currency: "THB",
      user: MEMBER_A,
      reward_kind: "compensation",
      reason: "Payout was three days late",
      reference: "CS-2041",
      not_for_order: true,
    });
    const markedPending = pendingRewardOf(markedIntent);
    expect(markedPending?.review).toMatchObject({
      kind: "compensation",
      reference: "CS-2041",
      notForOrder: true,
    });
    expect(
      markedPending?.review && rewardIntent({ id: 4, ...markedPending.review }),
    ).toBe(markedIntent);
    const untyped = pendingRewardOf(
      normalizeRewardGrantIntent({
        reward_type: "Manual quest grant",
        reward_amount: 75,
        reward_currency: "THB",
        user: MEMBER_A,
      }),
    );
    expect(untyped).toMatchObject({
      kind: null,
      reason: "Manual quest grant",
      review: null,
    });
    expect(untyped && pendingPayoutLine(untyped)).toBe("No type");
    expect(pendingRewardOf("not json")).toBeNull();
  });

  it("words the outcome from the server's answer only", () => {
    expect(doneWords(REVIEW, "admin.ad", true, true)).toBe(
      "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad.",
    );
    expect(doneWords(REVIEW, "", true, false)).toBe(
      "Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by you. The server kept it as a conversion named by the reason, without its type or reference.",
    );
    expect(doneWords(REVIEW, "admin.ad", false, true)).toBe(
      "This exact reward is already confirmed. It was not sent again.",
    );
    expect(unsureWords("Couldn't reach the server.")).toBe(
      "Couldn't reach the server. It may have been given. Tick the box and press Give 1 reward again: the same request is replayed and never pays twice.",
    );
  });
});
