import { describe, expect, it } from "vitest";

import type { RewardListIntent, RewardListRow } from "@/lib/rewardListCommand";
import type { AdminFeatureStatus } from "@/types/adminModules";

import { formatDateTimeLine } from "../format";
import { GIVEN_REWARDS_STATUS_OPTIONS } from "./givenRewardsModel";
import {
  LIST_HELD,
  LIST_HELD_UNKNOWN,
  LIST_OFF_UNRESOLVED_WORDS,
  LIST_PENDING,
  LIST_PENDING_HELD,
  giveMode,
  listChip,
  listClearedWords,
  listDoneWords,
  listGiveLabel,
  listPayAt,
  listRefusedWords,
  listRowProblem,
  listSummaryWords,
  listTickText,
  listUnsureWords,
  paidDateText,
  payNowRefusedWords,
  payNowUnsureWords,
  rewardListSwitch,
  rewardScheduleSwitch,
  rowOutcomeWords,
  type ListRefusal,
} from "./rewardListModel";
import { MEMBER_A, MEMBER_B } from "./rewardsFixtures";

/** A later reward's paid time: 20 Nov 2026, 10:00 in Bangkok. */
const LATER = "2026-11-20T10:00:00+07:00";
const LATER_MS = Date.parse("2026-11-20T03:00:00.000Z");
/** 5 minutes and 1 ms after that time: Pay now instead is offered. */
const PAST_DUE = LATER_MS + 5 * 60_000 + 1;
/** #5421 review round 1, L5: where Given rewards shows a reward an earlier send holds. */
const FIND_IT =
  "look for it in Given rewards under More filters, with Status set to All statuses";
const DO_NOT_GIVE_AGAIN =
  "Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** Round 2, M1: a key that holds nothing shows nothing in Given rewards, yet pays once sent. */
const MAY_STILL_PAY = `If it is not there, it has not been given yet, but the key this browser keeps can still pay it. ${DO_NOT_GIVE_AGAIN}`;
const MAY_STILL_PAY_EACH =
  "If one is not there, it has not been given yet, but the key this browser keeps can still pay it. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.";
/**
 * #5532 round 2 (its fresh review, M2): the sentence every message about a
 * reward an earlier send may have given ends with: where Given rewards shows
 * it, and the guard (#5421 review round 2, M1).
 */
const CHECK_IT = `To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const CHECK_EACH = `To see whether an earlier send gave one, ${FIND_IT}. ${MAY_STILL_PAY_EACH}`;
const NO_ANSWER = `No clear answer yet, so it may have been given. Give the list again: it is sent with the same key and never pays twice. ${CHECK_IT}`;
/** A retried reward not given: it stays, and may still pay (round 1, L5; round 2, M1). */
const EARLIER_SEND = ` An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key. To see whether the earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
/** The way forward for a stuck later reward, its paid time shown in the viewer's zone. */
const payNowWay = (when: string) =>
  `Its paid time, ${when}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice. ${CHECK_IT}`;
/** A refused list's way forward for somchai.k, whose paid time passed. */
const STUCK_ONE = `The paid time for somchai.k has passed: press Pay now instead on its card. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const KEPT_EARLIER = `Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
const KEPT_EARLIER_DONE = `1 reward was kept earlier by an earlier send and not paid now. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/** #5421 review round 1, L4: a later reward held back while paying later is off. */
const HELD_SENT = `Paying later is switched off on the server, so it is held back with its key and not sent: the other rewards can still be given. Once paying later is back on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const HELD_NOT_SENT =
  "Paying later is switched off on the server, so it is held back and not sent. Remove it, or give the list again once paying later is back on.";
/**
 * #5421 review round 2, L1: the same hold while this page cannot tell whether
 * paying later is on (the read is loading, failed, or names no such switch).
 */
const HELD_SENT_UNKNOWN = `This page cannot tell whether paying later is on, so it is held back with its key and not sent: the other rewards can still be given. Once this page reads that paying later is on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${MAY_STILL_PAY}`;
const HELD_NOT_SENT_UNKNOWN =
  "This page cannot tell whether paying later is on, so it is held back and not sent. Remove it, or give the list again once this page reads that paying later is on.";
const FIX_OR_REMOVE =
  "Every reward keeps its key. Fix the cause or remove rewards, then give the list again.";
/**
 * #5532 (the #5515 review, round 3, L1): the summary's ending while a reward
 * an earlier send may have given is in the list.
 */
const SUMMARY_MAY_STILL_PAY = `For each reward an earlier send may have given, ${FIND_IT}. ${MAY_STILL_PAY}`;
/**
 * #5532 round 2 (its fresh review, M1): the summary's ending while a reward
 * kept earlier is in the list.
 */
const SUMMARY_KEPT_EARLIER = `Each reward kept earlier is held by an earlier send of its key and may be paid already or still scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/**
 * #5532 round 3 (the round-2 review, N1): a scheduled reward. An earlier
 * send's later payout is answered as scheduled even once it paid, was
 * cancelled, was not given or failed, so this sentence points at its state
 * now and ends with the guard; it never says that it pays.
 */
const SCHEDULED_GUARD =
  "To see its state now, look for it in Given rewards under More filters, with Status set to All statuses. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
const SCHEDULED_GUARD_EACH =
  "To see each scheduled reward's state now, look for it in Given rewards under More filters, with Status set to All statuses. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
/** A refused Give's words for one reward an earlier send may have given. */
const unsureOne = (name: string) =>
  `This press gave nothing, but the reward for ${name} may have been given by an earlier send that had no clear answer. To see whether it was given, ${FIND_IT}. ${MAY_STILL_PAY}`;

/** A refused list as the page reads it: nothing known unless given. */
function refusal(overrides: Partial<ListRefusal> = {}): ListRefusal {
  return {
    status: 400,
    code: null,
    sent: [],
    stuck: [],
    removable: true,
    unsure: [],
    ...overrides,
  };
}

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
    payNow: false,
    answer: null,
    ...overrides,
  };
}

/** Member A's later reward, sent, in the state given. */
function laterRow(overrides: Partial<RewardListRow> = {}): RewardListRow {
  return row(MEMBER_A, {
    intent: intentOf(MEMBER_A, { pay_at: LATER }),
    ...overrides,
  });
}

/**
 * #5421 review round 2, M1: the ways forward that send the admin to Given
 * rewards for a reward this page may still send.
 */
function pointAtGivenWords(): Array<string | null> {
  const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
  const a = { id: "row-a", name: "somchai.k" };
  const b = { id: "row-b", name: "twin.a" };
  const pastTime =
    "Row 1: pay_at must be now or later. Nothing in the list was given.";
  return [
    rowOutcomeWords(laterRow({ answer: frozen })),
    rowOutcomeWords(laterRow({ payNow: true, answer: frozen })),
    rowOutcomeWords(laterRow(), LATER_MS - 60_000, "off"),
    rowOutcomeWords(laterRow({ answer: frozen }), LATER_MS - 60_000, "off"),
    rowOutcomeWords(laterRow(), LATER_MS - 60_000, "unknown"),
    payNowRefusedWords("Refused."),
    listRefusedWords(pastTime, refusal({ sent: [a], stuck: [a] })),
    listRefusedWords(pastTime, refusal({ sent: [a, b], stuck: [a, b] })),
    listRefusedWords(
      "Row 2: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given.",
      refusal({ code: "REWARD_OVER_CAP", sent: [a, b], stuck: [a] }),
    ),
  ];
}

/**
 * The rest of round 2's list, which point at sending it again from this page
 * and, since #5532 round 2, at where Given rewards shows it too.
 */
function sendAgainWords(): Array<string | null> {
  const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
  return [
    rowOutcomeWords(row(MEMBER_A)),
    rowOutcomeWords(laterRow(), PAST_DUE),
    rowOutcomeWords(laterRow({ answer: frozen }), PAST_DUE),
    rowOutcomeWords(laterRow({ answer: frozen }), PAST_DUE, "off"),
    rowOutcomeWords(laterRow({ payNow: true })),
    rowOutcomeWords(
      row(MEMBER_A, { answer: { outcome: "not_given", code: "failed" } }),
    ),
    payNowUnsureWords("No answer."),
    listUnsureWords("No answer."),
    listClearedWords(1),
    listClearedWords(2),
    LIST_PENDING,
    LIST_PENDING_HELD,
    LIST_OFF_UNRESOLVED_WORDS,
  ];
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
    // Both held (the 2a money review, LOW-1): the single reward first, so its
    // Retry can be reached; the kept list waits for that answer.
    expect(
      giveMode({
        ...base,
        listSwitch: "on",
        singlePending: true,
        listSaved: true,
      }),
    ).toBe("single");
    expect(
      giveMode({
        ...base,
        listSwitch: "off",
        singlePending: true,
        listSaved: true,
      }),
    ).toBe("single");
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
    expect(rowOutcomeWords(row(MEMBER_A))).toBe(NO_ANSWER);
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
      `Not given: the account is closed (anonymized, being deleted, or merged into another account).${EARLIER_SEND}`,
    );
    // #5376: a disabled account (it cannot sign in) takes no credit.
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          key: null,
          sent: false,
          answer: { outcome: "not_given", code: "account_disabled" },
        }),
      ),
    ).toBe("Not given: the account is disabled, so the member cannot sign in.");
    // #5862 review round 1, L-3: the admin's own member account, final for
    // its key on a first send; a retry stays on its key like every code.
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          key: null,
          sent: false,
          answer: { outcome: "not_given", code: "own_account" },
        }),
      ),
    ).toBe(
      "Not given: this is your own member account. Ask another admin to give it.",
    );
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          answer: { outcome: "not_given", code: "own_account" },
        }),
      ),
    ).toBe(
      `Not given: this is your own member account. Ask another admin to give it.${EARLIER_SEND}`,
    );
    // A retry the server could not write: its earlier send may still pay
    // (#5421 review round 2, M1). A first send it could not write kept
    // nothing under its key.
    expect(
      rowOutcomeWords(
        row(MEMBER_A, { answer: { outcome: "not_given", code: "failed" } }),
      ),
    ).toBe(
      `Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice. ${CHECK_IT}`,
    );
    expect(
      rowOutcomeWords(
        row(MEMBER_A, {
          sent: false,
          answer: { outcome: "not_given", code: "failed" },
        }),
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
    ).toBe(
      "1 given now, 1 not given. Each reward's answer is on its card below.",
    );
  });

  it("pins a later paid time in the viewer's zone, pays now with both fields empty, and keeps Review off for a time not later than now, more than 90 days ahead, half set, or skipped by the clocks", () => {
    const nowMs = Date.parse("2026-11-04T05:00:00.000Z");
    const bangkok = { timeZone: "Asia/Bangkok", nowMs };
    const both =
      "Enter both a paid date and a paid time, or leave both empty to pay now.";
    expect(listPayAt({ ...bangkok, date: "", time: "" })).toEqual({
      payAt: null,
      problem: null,
    });
    expect(
      listPayAt({ ...bangkok, date: "2026-11-20", time: "10:00" }),
    ).toEqual({ payAt: "2026-11-20T10:00:00+07:00", problem: null });
    expect(
      listPayAt({
        timeZone: "America/Los_Angeles",
        nowMs,
        date: "2026-11-20",
        time: "10:00",
      }),
    ).toEqual({ payAt: "2026-11-20T10:00:00-08:00", problem: null });
    expect(listPayAt({ ...bangkok, date: "2026-11-20", time: "" })).toEqual({
      payAt: null,
      problem: both,
    });
    expect(listPayAt({ ...bangkok, date: "", time: "10:00" }).problem).toBe(
      both,
    );
    expect(
      listPayAt({ ...bangkok, date: "2026-11-04", time: "12:00" }),
    ).toEqual({
      payAt: null,
      problem:
        "Pick a paid time later than now, or leave both empty to pay now.",
    });
    expect(
      listPayAt({ ...bangkok, date: "2026-11-04", time: "12:01" }).payAt,
    ).toBe("2026-11-04T12:01:00+07:00");
    expect(
      listPayAt({ ...bangkok, date: "2027-02-02", time: "12:00" }).payAt,
    ).toBe("2027-02-02T12:00:00+07:00");
    expect(
      listPayAt({ ...bangkok, date: "2027-02-02", time: "12:01" }),
    ).toEqual({
      payAt: null,
      problem: "A reward can be paid at most 90 days ahead.",
    });
    expect(
      listPayAt({
        timeZone: "America/Los_Angeles",
        nowMs,
        date: "2027-03-14",
        time: "02:30",
      }).problem,
    ).toBe(
      "This date and time does not exist in your time zone. Pick another time.",
    );
  });

  it("reads reward_schedule as on or off only when the server reports it, else unknown, and shows a later payout's time in the viewer's zone", () => {
    const schedule = (enabled: boolean): AdminFeatureStatus[] => [
      {
        key: "reward_schedule" as AdminFeatureStatus["key"],
        label: "Pay a reward later",
        enabled,
        whenOff: "",
      },
    ];
    expect(rewardScheduleSwitch(schedule(true))).toBe("on");
    expect(rewardScheduleSwitch(schedule(false))).toBe("off");
    // #5421 review round 2, L1: still loading, a failed read, or a server
    // that names no such switch is not "off": the page cannot tell.
    expect(rewardScheduleSwitch(listFeature(true))).toBe("unknown");
    expect(rewardScheduleSwitch([])).toBe("unknown");
    expect(rewardScheduleSwitch(undefined)).toBe("unknown");
    expect(paidDateText(intentOf(MEMBER_A))).toBeNull();
    expect(
      paidDateText(intentOf(MEMBER_A, { pay_at: "2026-11-20T12:00:00+00:00" })),
    ).toBe(formatDateTimeLine("2026-11-20T12:00:00.000Z"));
  });

  it("names the paid dates in the tick when any reward in the list pays later", () => {
    expect(listTickText(1, true)).toBe(
      "I checked the member, the type, the amount, the reason and the paid date. It goes into the member's wallet on the paid date, and this can't be undone here.",
    );
    expect(listTickText(2, true)).toBe(
      "I checked both members, types, amounts, reasons and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.",
    );
    expect(listTickText(3, true)).toBe(
      "I checked all 3 members, types, amounts, reasons and paid dates. Each reward goes into its member's wallet on its paid date, and this can't be undone here.",
    );
  });

  it("words a scheduled reward from the time the server kept, and one an earlier send scheduled as not scheduled again", () => {
    const at = "2026-11-20T12:00:00.000Z";
    const when = formatDateTimeLine(at);
    const scheduled = (replayed: boolean) =>
      row(MEMBER_A, {
        answer: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: at,
          replayed,
        },
      });
    expect(rowOutcomeWords(scheduled(false))).toBe(
      `Scheduled for ${when}. It goes into the member's wallet then. ${SCHEDULED_GUARD}`,
    );
    expect(rowOutcomeWords(scheduled(true))).toBe(
      `Already scheduled by an earlier send, for ${when}. Not scheduled again. ${SCHEDULED_GUARD}`,
    );
  });

  it("says done in the board's words when rewards pay later: one time, several times, mixed with now, and replayed", () => {
    const at = "2026-11-20T12:00:00.000Z";
    const other = "2026-11-21T12:00:00.000Z";
    const later = (user: string, payAt: string, replayed = false) =>
      row(user, {
        intent: intentOf(user, { pay_at: "2026-11-20T12:00:00+00:00" }),
        answer: {
          outcome: "scheduled",
          scheduled_id: `sch-${user}`,
          pay_at: payAt,
          replayed,
        },
      });
    const paidNow = row(MEMBER_B, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    expect(listDoneWords([later(MEMBER_A, at)], "admin.ad")).toBe(
      `Given. 1 reward (30.00 THB) is scheduled for ${formatDateTimeLine(at)} and goes into the wallet then. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
    );
    expect(
      listDoneWords([later(MEMBER_A, at), later(MEMBER_B, at)], "admin.ad"),
    ).toBe(
      `Given. 2 rewards (60.00 THB) are scheduled for ${formatDateTimeLine(at)} and go into the wallets then. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
    );
    expect(
      listDoneWords([later(MEMBER_A, at), later(MEMBER_B, other)], "admin.ad"),
    ).toBe(
      `Given. 2 rewards (60.00 THB) are scheduled and go into the wallets on their paid dates. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
    );
    expect(listDoneWords([later(MEMBER_A, at), paidNow], "admin.ad")).toBe(
      `Given. 2 rewards (60.00 THB) · 1 in the wallet now, 1 on its paid date. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
    );
    expect(listDoneWords([later(MEMBER_A, at, true)], "admin.ad")).toBe(
      `1 reward was already scheduled by an earlier send and not scheduled again. Logged as given by admin.ad. ${SCHEDULED_GUARD_EACH}`,
    );
  });
});

describe("rewardListModel: Pay now instead and stuck rows (#5421)", () => {
  it("a later reward that can be paid now says so, with its time, once that time is more than 5 minutes past", () => {
    const when = formatDateTimeLine(LATER_MS);
    expect(rowOutcomeWords(laterRow(), PAST_DUE)).toBe(
      `No clear answer yet, so it may have been given. ${payNowWay(when)}`,
    );
    expect(rowOutcomeWords(laterRow(), LATER_MS + 5 * 60_000)).toBe(NO_ANSWER);
    expect(rowOutcomeWords(laterRow())).toBe(NO_ANSWER);
    expect(rowOutcomeWords(row(MEMBER_A), PAST_DUE)).toBe(NO_ANSWER);
  });

  it("a retried later reward not given, whose time passed, says to pay it now instead", () => {
    const when = formatDateTimeLine(LATER_MS);
    expect(
      rowOutcomeWords(
        laterRow({ answer: { outcome: "not_given", code: "wallet_frozen" } }),
        PAST_DUE,
      ),
    ).toBe(
      `Not given: the member's wallet is frozen. Unfreeze it, then give the list again. ${payNowWay(when)}`,
    );
  });

  it.each<[string, Partial<RewardListRow>, string]>([
    [
      "sent with no answer yet",
      { payNow: true },
      `Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`,
    ],
    [
      "paid now instead",
      {
        payNow: true,
        answer: { outcome: "paid", record_id: "rec-1", replayed: false },
      },
      "Given now instead of at its paid time. In the member's wallet now.",
    ],
    [
      "kept earlier",
      {
        payNow: true,
        answer: { outcome: "not_given", code: "key_conflict" },
      },
      KEPT_EARLIER,
    ],
    [
      "not given, the wallet frozen",
      {
        payNow: true,
        answer: { outcome: "not_given", code: "wallet_frozen" },
      },
      `Not given: the member's wallet is frozen. Unfreeze it, then give the list again.${EARLIER_SEND}`,
    ],
    [
      "already paid by an earlier Pay now",
      {
        payNow: true,
        answer: { outcome: "paid", record_id: "rec-1", replayed: true },
      },
      "Already given by an earlier send. Not paid again.",
    ],
    [
      "not given, the server could not write it",
      { payNow: true, answer: { outcome: "not_given", code: "failed" } },
      `Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice. ${CHECK_IT}`,
    ],
  ])("words a pay-now reward %s", (_name, overrides, words) => {
    expect(rowOutcomeWords(laterRow(overrides), PAST_DUE)).toBe(words);
  });

  it("the summary counts given now, scheduled, kept earlier and not given apart (the 2b-1 review, INFO-2)", () => {
    const paid = row(MEMBER_A, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    const scheduled = row(MEMBER_B, {
      intent: intentOf(MEMBER_B, { pay_at: LATER }),
      answer: {
        outcome: "scheduled",
        scheduled_id: "sch-1",
        pay_at: "2026-11-20T03:00:00.000Z",
        replayed: false,
      },
    });
    const kept = laterRow({
      id: "row-kept",
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    const notGiven = row(MEMBER_A, {
      id: "row-not-given",
      key: null,
      sent: false,
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    expect(listSummaryWords([paid, scheduled, kept, notGiven])).toBe(
      `1 given now, 1 scheduled, 1 kept earlier, 1 not given. Each reward's answer is on its card below. ${SUMMARY_KEPT_EARLIER} ${SCHEDULED_GUARD_EACH}`,
    );
    expect(listSummaryWords([scheduled, notGiven])).toBe(
      `1 scheduled, 1 not given. Each reward's answer is on its card below. ${SCHEDULED_GUARD_EACH}`,
    );
    expect(listSummaryWords([paid, row(MEMBER_B, { id: "row-waiting" })])).toBe(
      `1 given now, 1 with no clear answer yet. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
  });

  it("the summary counts a reward never sent as not sent yet, never as one with no clear answer (#5421 review round 1, L1)", () => {
    const paidNow = laterRow({
      payNow: true,
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    // A refused Give saves each new reward this way: its key, never sent.
    const neverSent = row(MEMBER_B, {
      id: "row-saved",
      key: "admin-reward:k2",
      sent: false,
    });
    expect(listSummaryWords([paidNow, neverSent])).toBe(
      "1 given now, 1 not sent yet. Each reward's answer is on its card below.",
    );
    expect(
      listSummaryWords([
        paidNow,
        neverSent,
        row(MEMBER_A, { id: "row-waiting", key: "admin-reward:k3" }),
      ]),
    ).toBe(
      `1 given now, 1 with no clear answer yet, 1 not sent yet. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
  });

  it("done counts a reward paid now instead as given now, and one kept earlier apart", () => {
    const paidNow = laterRow({
      payNow: true,
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    const kept = row(MEMBER_B, {
      intent: intentOf(MEMBER_B, { pay_at: LATER }),
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    // #5421 review round 1, L5: "Logged as given" names only what was given,
    // and kept earlier says where Given rewards shows it and not to give it
    // again by hand.
    expect(listDoneWords([paidNow, kept], "admin.ad")).toBe(
      `Given. 1 reward (30.00 THB) is in the member's wallet now. Logged as given by admin.ad. ${KEPT_EARLIER_DONE}`,
    );
    expect(listDoneWords([kept], "admin.ad")).toBe(KEPT_EARLIER_DONE);
    expect(
      listDoneWords([kept, { ...kept, id: "row-kept-2" }], "admin.ad"),
    ).toBe(
      "2 rewards were kept earlier by earlier sends and not paid now. They may still be scheduled, waiting to pay: look for them in Given rewards under More filters, with Status set to All statuses. Unless one shows Cancelled, Not given or Failed there, do not give it again by hand.",
    );
  });

  it("kept earlier points at the Given rewards Status filter that lists a payout still waiting, by its own words (#5421 review round 1, L5)", () => {
    const label = (value: string) =>
      GIVEN_REWARDS_STATUS_OPTIONS.find((option) => option.value === value)
        ?.label;
    // The words name options the Status filter really has: All statuses
    // lists records and every later payout, Scheduled the ones still waiting.
    expect(label("all")).toBe("All statuses");
    expect(label("scheduled")).toBe("Scheduled");
    expect(label("cancelled")).toBe("Cancelled");
    expect(label("not_given")).toBe("Not given");
    expect(label("failed")).toBe("Failed");
    const kept = laterRow({
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    for (const words of [
      rowOutcomeWords(kept, PAST_DUE),
      listDoneWords([kept], "admin.ad"),
    ]) {
      expect(words).toContain("Status set to All statuses");
      expect(words).toContain("scheduled, waiting to pay");
      expect(words).toContain("do not give it again by hand");
      expect(words).not.toContain("Logged as given");
    }
  });

  it("every way forward for a reward that may have paid names the Status filter, never the default list alone (#5421 review round 1, L5)", () => {
    const retried = laterRow({
      answer: { outcome: "not_given", code: "account_closed" },
    });
    const stuck = [{ id: "row-a", name: "somchai.k" }];
    for (const words of [
      rowOutcomeWords(retried),
      payNowRefusedWords("Refused."),
      listRefusedWords(
        "Row 1: pay_at must be now or later. Nothing in the list was given.",
        refusal({ sent: stuck, stuck }),
      ),
    ]) {
      expect(words).toContain(
        "Given rewards under More filters, with Status set to All statuses",
      );
      expect(words).not.toMatch(/check Given rewards/i);
    }
  });

  it("every way forward for a reward that may still pay says not to give it again by hand, says a reward Given rewards does not show is not given yet, and never says nothing was paid (#5421 review round 2, M1)", () => {
    // Each sends the admin to Given rewards, where a key that holds nothing
    // shows nothing, so each says what "not there" means.
    const pointAtGiven = pointAtGivenWords();
    for (const words of pointAtGiven) {
      expect(words).toMatch(
        /If (it|one) is not there, it has not been given yet, but the key this browser keeps can still pay it\. Unless (it|one) shows Cancelled, Not given or Failed there, do not give it again by hand\.$/,
      );
    }
    // The rest point at sending it again from this page.
    const sendAgain = sendAgainWords();
    for (const words of [...pointAtGiven, ...sendAgain]) {
      expect(words).toMatch(/do not give (it|them) again by hand/i);
      expect(words).not.toMatch(/nothing was paid/i);
    }
    // A refused Pay now paid nothing by this press alone: an earlier send
    // of its key may have.
    expect(payNowRefusedWords("Refused.")).toContain("This press paid nothing");
  });

  it("a refused list names each member whose paid time passed instead of the server's Row N, and points at Pay now instead or Given rewards (the 2b-1 review, LOW-3)", () => {
    const rowWords =
      "Row 1: pay_at must be now or later. Nothing in the list was given.";
    const a = { id: "row-a", name: "somchai.k" };
    const b = { id: "row-b", name: "twin.a" };
    expect(listRefusedWords(rowWords, refusal({ sent: [a], stuck: [a] }))).toBe(
      `Nothing in the list was given. Every reward keeps its key. ${STUCK_ONE}`,
    );
    expect(
      listRefusedWords(rowWords, refusal({ sent: [a, b], stuck: [a, b] })),
    ).toBe(
      `Nothing in the list was given. Every reward keeps its key. The paid times for somchai.k and twin.a have passed: press Pay now instead on each card. To see whether an earlier send gave one, look for it in Given rewards under More filters, with Status set to All statuses. ${MAY_STILL_PAY_EACH}`,
    );
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(listRefusedWords(off)).toBe(`${off} ${FIX_OR_REMOVE}`);
  });

  it("a refusal about something else keeps its way forward, and still names the rewards Pay now instead can send (#5421 review round 1, L2)", () => {
    const a = { id: "row-a", name: "somchai.k" };
    const b = { id: "row-b", name: "twin.a" };
    // Probe B: the cap on row 2, with a stuck reward kept: the server's
    // "Row 2" is named as the member it counts, and Fix the cause stays.
    expect(
      listRefusedWords(
        "Row 2: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given.",
        refusal({ code: "REWARD_OVER_CAP", sent: [a, b], stuck: [a] }),
      ),
    ).toBe(
      `twin.a: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given. ${FIX_OR_REMOVE} ${STUCK_ONE}`,
    );
    // A switch, sign-in, role, missing route, actor or rate refusal would
    // stop Pay now instead too, so it is not pointed at (#5421 review round
    // 2, L3: the 404 case).
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    for (const [status, code] of [
      [503, "REWARD_BATCH_DISABLED"],
      [401, null],
      [403, null],
      [404, null],
      [409, "ADMIN_ACTOR_PRECONDITION_FAILED"],
      [429, null],
    ] as const) {
      expect(
        listRefusedWords(off, refusal({ status, code, sent: [a], stuck: [a] })),
      ).toBe(`${off} ${FIX_OR_REMOVE}`);
    }
    // Paying later off: the later rewards are held back, the others go.
    const scheduleOff =
      "Paying a reward later is switched off. Nothing in the list was given.";
    expect(
      listRefusedWords(
        scheduleOff,
        refusal({ status: 503, code: "REWARD_SCHEDULE_DISABLED", sent: [b] }),
      ),
    ).toBe(
      `${scheduleOff} Every reward keeps its key. While paying later is off, a reward that pays later is held back in the list with its key, and the other rewards can still be given: give the list again.`,
    );
    // Nothing left that can be removed: the words do not say to remove one.
    expect(
      listRefusedWords(off, refusal({ status: 503, removable: false })),
    ).toBe(
      `${off} Every reward keeps its key. Fix the cause, then give the list again.`,
    );
  });

  it("a past paid time on a reward Pay now instead cannot send is named, never dropped, with the way forward kept (#5421 review round 1, L2)", () => {
    const a = { id: "row-a", name: "somchai.k" };
    const b = { id: "row-b", name: "twin.a" };
    const words =
      "Row 2: pay_at must be now or later. Nothing in the list was given.";
    // twin.a, never sent, holds row 2; somchai.k can be paid now.
    expect(listRefusedWords(words, refusal({ sent: [a, b], stuck: [a] }))).toBe(
      `Nothing in the list was given. The paid time for twin.a has passed. ${FIX_OR_REMOVE} ${STUCK_ONE}`,
    );
    expect(listRefusedWords(words, refusal({ sent: [a, b] }))).toBe(
      `Nothing in the list was given. The paid time for twin.a has passed. ${FIX_OR_REMOVE}`,
    );
    expect(
      listRefusedWords(
        "Rows 1 and 2: pay_at must be now or later. Nothing in the list was given.",
        refusal({ sent: [a, b], stuck: [a] }),
      ),
    ).toBe(
      `Nothing in the list was given. The paid times for somchai.k and twin.a have passed. ${FIX_OR_REMOVE} ${STUCK_ONE}`,
    );
    // A row number past the rows sent proves nothing: the server's words stay.
    expect(listRefusedWords(words, refusal({ sent: [a], stuck: [a] }))).toBe(
      `${words} ${FIX_OR_REMOVE} ${STUCK_ONE}`,
    );
  });

  it("a held reward says why it is not sent, keeps its cause, and Pay now instead is its way once it can send it (#5421 review round 1, L4)", () => {
    const when = formatDateTimeLine(LATER_MS);
    const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
    expect(rowOutcomeWords(laterRow(), LATER_MS - 60_000, "off")).toBe(
      `No clear answer yet, so it may have been given. ${HELD_SENT}`,
    );
    expect(
      rowOutcomeWords(laterRow({ answer: frozen }), LATER_MS - 60_000, "off"),
    ).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${HELD_SENT}`,
    );
    expect(rowOutcomeWords(laterRow({ answer: frozen }), PAST_DUE, "off")).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${payNowWay(when)}`,
    );
    expect(rowOutcomeWords(laterRow({ sent: false }), undefined, "off")).toBe(
      HELD_NOT_SENT,
    );
    expect(
      rowOutcomeWords(
        laterRow({ key: null, sent: false, answer: frozen }),
        undefined,
        "off",
      ),
    ).toBe(`Not given: the member's wallet is frozen. ${HELD_NOT_SENT}`);
    // A done reward is never held: its own words stay.
    expect(
      rowOutcomeWords(
        laterRow({
          answer: { outcome: "paid", record_id: "rec-1", replayed: false },
        }),
        undefined,
        "off",
      ),
    ).toBe("Given. In the member's wallet now.");
    // With paying later on, the same reward is not held.
    expect(rowOutcomeWords(laterRow(), LATER_MS - 60_000, "on")).toBe(
      NO_ANSWER,
    );
  });

  it("while this page cannot tell whether paying later is on, a held reward is held the same way, and its words never say the server switched it off (#5421 review round 2, L1)", () => {
    const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
    expect(rowOutcomeWords(laterRow(), LATER_MS - 60_000, "unknown")).toBe(
      `No clear answer yet, so it may have been given. ${HELD_SENT_UNKNOWN}`,
    );
    expect(
      rowOutcomeWords(
        laterRow({ answer: frozen }),
        LATER_MS - 60_000,
        "unknown",
      ),
    ).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${HELD_SENT_UNKNOWN}`,
    );
    expect(
      rowOutcomeWords(laterRow({ sent: false }), undefined, "unknown"),
    ).toBe(HELD_NOT_SENT_UNKNOWN);
    expect(LIST_HELD).toBe(
      "Paying later is switched off on the server, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once paying later is back on.",
    );
    expect(LIST_HELD_UNKNOWN).toBe(
      "This page cannot tell whether paying later is on, so a reward in this list that pays later is held back: it keeps its key and is not sent, and the other rewards can still be given. It is sent with the same key once this page reads that paying later is on.",
    );
    const paid = row(MEMBER_B, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    expect(listSummaryWords([paid, laterRow()], "unknown")).toBe(
      `1 given now, 1 held back while this page cannot tell whether paying later is on. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    for (const words of [
      rowOutcomeWords(laterRow(), LATER_MS - 60_000, "unknown"),
      rowOutcomeWords(laterRow({ sent: false }), undefined, "unknown"),
      LIST_HELD_UNKNOWN,
      listSummaryWords([paid, laterRow()], "unknown"),
    ]) {
      expect(words).not.toMatch(/switched off/);
    }
  });

  it("the summary counts a reward held back while paying later is off apart, and nowhere else (#5421 review round 1, L4)", () => {
    const paid = row(MEMBER_B, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    const held = laterRow({
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    expect(listSummaryWords([paid, held], "off")).toBe(
      `1 given now, 1 held back while paying later is off. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    // #5532: a retry not given may still pay by its earlier send.
    expect(listSummaryWords([paid, held])).toBe(
      `1 given now, 1 not given this time but maybe given by an earlier send. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    expect(listSummaryWords([paid, laterRow()], "off")).toBe(
      `1 given now, 1 held back while paying later is off. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    // A reward marked Pay now instead sends no pay_at, so it is never held.
    expect(listSummaryWords([paid, laterRow({ payNow: true })], "off")).toBe(
      `1 given now, 1 with no clear answer yet. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    // #5421 review round 2, L3: a later reward already scheduled is done,
    // never held, and a held reward never sent is counted once, as held.
    const scheduled = laterRow({
      id: "row-scheduled",
      answer: {
        outcome: "scheduled",
        scheduled_id: "sch-1",
        pay_at: "2026-11-20T03:00:00.000Z",
        replayed: false,
      },
    });
    const heldNeverSent = row(MEMBER_B, {
      id: "row-held",
      intent: intentOf(MEMBER_B, { pay_at: LATER }),
      key: null,
      sent: false,
    });
    expect(listSummaryWords([scheduled, heldNeverSent], "off")).toBe(
      `1 scheduled, 1 held back while paying later is off. Each reward's answer is on its card below. ${SCHEDULED_GUARD_EACH}`,
    );
  });

  it("Clear list says how many rewards that may have been given stay, and not to give them again by hand (#5421 review round 1, L4; round 2, M1)", () => {
    expect(listClearedWords(1)).toBe(
      `The other rewards were cleared. 1 reward that may have been given by an earlier send stays in the list with its key. ${CHECK_IT}`,
    );
    expect(listClearedWords(2)).toBe(
      `The other rewards were cleared. 2 rewards that may have been given by an earlier send stay in the list with their keys. ${CHECK_EACH}`,
    );
  });

  it("words a refused or unclear Pay now: the reward keeps its key, pressing it again never pays twice, and it is never given by hand (#5421 review round 2, M1)", () => {
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(payNowRefusedWords(off)).toBe(
      `${off} This press paid nothing, and the reward keeps its key. Press Pay now instead again once the cause is fixed. To see whether an earlier send gave it, ${FIND_IT}. ${MAY_STILL_PAY}`,
    );
    expect(payNowUnsureWords("Couldn't reach the server.")).toBe(
      `Couldn't reach the server. It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice. ${CHECK_IT}`,
    );
  });

  it("the list's own lines for rewards that may have been given say not to give them again by hand (#5421 review round 2, M1)", () => {
    expect(LIST_PENDING).toBe(
      `Rewards in this list were sent from this browser with no clear answer, so they may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. Each stays in the list until its answer is clear: Clear list keeps it and clears the rest. ${CHECK_EACH}`,
    );
    expect(LIST_PENDING_HELD).toBe(
      `Rewards in this list were sent from this browser with no clear answer, so they may have been given. Each stays in the list until its answer is clear: Clear list keeps it and clears the rest. ${CHECK_EACH}`,
    );
    expect(LIST_OFF_UNRESOLVED_WORDS).toBe(
      `Giving a list is switched off on the server. These rewards may have been given, and can be sent again only once it is back on. Until then this browser cannot give rewards. ${CHECK_EACH}`,
    );
    expect(listUnsureWords("Couldn't reach the server.")).toBe(
      `Couldn't reach the server. Some rewards may have been given. Tick the box and press Give again: each is sent with the same key and never pays twice. ${CHECK_EACH}`,
    );
  });
});

describe("rewardListModel: rewards that may still pay, and a clock behind the server's (#5532, the #5515 review round 3)", () => {
  const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
  const a = { id: "row-a", name: "somchai.k" };
  const b = { id: "row-b", name: "twin.a" };
  const off = "Giving a list of rewards is switched off. Nothing was given.";

  it("a refused Give says this press gave nothing, then names each reward an earlier send may have given, where Given rewards shows it, and not to give it again by hand (L1)", () => {
    // The review's case: 503 REWARD_BATCH_DISABLED, nothing left to remove.
    expect(
      listRefusedWords(
        off,
        refusal({
          status: 503,
          code: "REWARD_BATCH_DISABLED",
          sent: [a],
          removable: false,
          unsure: [a],
        }),
      ),
    ).toBe(
      `${off} Every reward keeps its key. Fix the cause, then give the list again. ${unsureOne("somchai.k")}`,
    );
    expect(
      listRefusedWords(
        off,
        refusal({ status: 401, sent: [a, b], unsure: [a, b] }),
      ),
    ).toBe(
      `${off} ${FIX_OR_REMOVE} This press gave nothing, but the rewards for somchai.k and twin.a may have been given by earlier sends that had no clear answer. To see whether one was given, ${FIND_IT}. ${MAY_STILL_PAY_EACH}`,
    );
    // Nothing that may still pay: the server's words and the way forward.
    expect(listRefusedWords(off, refusal({ status: 503, sent: [a] }))).toBe(
      `${off} ${FIX_OR_REMOVE}`,
    );
  });

  it("a reward the stuck words already name is not named again, and any other one is (L1)", () => {
    const pastTime =
      "Row 1: pay_at must be now or later. Nothing in the list was given.";
    expect(
      listRefusedWords(
        pastTime,
        refusal({ sent: [a, b], stuck: [a], unsure: [a, b] }),
      ),
    ).toBe(
      `Nothing in the list was given. Every reward keeps its key. ${STUCK_ONE} ${unsureOne("twin.a")}`,
    );
    expect(
      listRefusedWords(
        pastTime,
        refusal({ sent: [a], stuck: [a], unsure: [a] }),
      ),
    ).toBe(
      `Nothing in the list was given. Every reward keeps its key. ${STUCK_ONE}`,
    );
    expect(
      listRefusedWords(
        "Row 2: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given.",
        refusal({
          code: "REWARD_OVER_CAP",
          sent: [a, b],
          stuck: [a],
          unsure: [a],
        }),
      ),
    ).toBe(
      `twin.a: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given. ${FIX_OR_REMOVE} ${STUCK_ONE}`,
    );
    // A refusal that stops Pay now instead too names the stuck reward here.
    expect(
      listRefusedWords(
        off,
        refusal({
          status: 503,
          code: "REWARD_BATCH_DISABLED",
          sent: [a],
          stuck: [a],
          unsure: [a],
        }),
      ),
    ).toBe(`${off} ${FIX_OR_REMOVE} ${unsureOne("somchai.k")}`);
  });

  it("the summary counts a reward not given this time that an earlier send may have given on its own, and while any reward may still pay, ends with where Given rewards shows it and the guard (L1)", () => {
    const paid = row(MEMBER_B, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    // The review's case: a Pay now answered wallet_frozen.
    expect(listSummaryWords([laterRow({ payNow: true, answer: frozen })])).toBe(
      `1 not given this time but maybe given by an earlier send. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    // A first send not given kept nothing: plainly not given, and no guard.
    const firstNotGiven = row(MEMBER_A, {
      id: "row-first",
      key: null,
      sent: false,
      answer: frozen,
    });
    expect(listSummaryWords([paid, firstNotGiven])).toBe(
      "1 given now, 1 not given. Each reward's answer is on its card below.",
    );
    expect(
      listSummaryWords([
        paid,
        firstNotGiven,
        laterRow({ id: "row-retried", answer: frozen }),
      ]),
    ).toBe(
      `1 given now, 1 not given, 1 not given this time but maybe given by an earlier send. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
    // One with no clear answer yet may still pay too.
    expect(listSummaryWords([paid, row(MEMBER_A, { id: "row-waiting" })])).toBe(
      `1 given now, 1 with no clear answer yet. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY}`,
    );
  });

  it("the summary ends with where Given rewards shows a reward kept earlier and the guard, in words true for a key an earlier send already holds (round 2, M1)", () => {
    const keptEarlier = laterRow({
      id: "row-kept",
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    const notSentYet = row(MEMBER_B, { id: "row-new", key: null, sent: false });
    // The review's probe D: kept earlier beside a reward not sent yet.
    expect(listSummaryWords([keptEarlier, notSentYet])).toBe(
      `1 kept earlier, 1 not sent yet. Each reward's answer is on its card below. ${SUMMARY_KEPT_EARLIER}`,
    );
    // Its key is never sent again, so the words never say it can pay it.
    expect(listSummaryWords([keptEarlier, notSentYet])).not.toContain(
      "can still pay",
    );
    // Beside a reward that may still pay, both endings, the guard last.
    expect(
      listSummaryWords([keptEarlier, row(MEMBER_B, { id: "row-waiting" })]),
    ).toBe(
      `1 kept earlier, 1 with no clear answer yet. Each reward's answer is on its card below. ${SUMMARY_MAY_STILL_PAY} ${SUMMARY_KEPT_EARLIER}`,
    );
  });

  it("every message about a reward that may still pay or is scheduled says where Given rewards shows it and ends with the conditional guard: round 2's lists, the refused Give, the summary, a reward kept earlier and a scheduled reward (round 2, M2 and AC1; round 3, N1)", () => {
    const keptEarlier = laterRow({
      id: "row-kept",
      payNow: true,
      answer: { outcome: "not_given", code: "key_conflict" },
    });
    const notSentYet = row(MEMBER_B, { id: "row-new", key: null, sent: false });
    const every: Array<string | null> = [
      // #5421 review round 2, M1: every way forward.
      ...pointAtGivenWords(),
      ...sendAgainWords(),
      // #5532 round 1: the refused Give and the summary.
      listRefusedWords(
        off,
        refusal({
          status: 503,
          code: "REWARD_BATCH_DISABLED",
          sent: [a],
          unsure: [a],
        }),
      ),
      listRefusedWords(
        off,
        refusal({ status: 401, sent: [a, b], unsure: [a, b] }),
      ),
      listSummaryWords([laterRow({ payNow: true, answer: frozen })]),
      listSummaryWords([laterRow()], "off"),
      listSummaryWords([row(MEMBER_A)]),
      // #5532 round 2: a reward kept earlier, on its card, in done and in
      // the summary.
      rowOutcomeWords(keptEarlier),
      listDoneWords([keptEarlier], "admin.ad"),
      listSummaryWords([keptEarlier, notSentYet]),
    ];
    expect(every).toHaveLength(30);
    for (const [index, words] of every.entries()) {
      expect(words, `message ${index}`).toContain(
        "Given rewards under More filters, with Status set to All statuses",
      );
      expect(words, `message ${index}`).toMatch(
        /Unless (it|one) shows Cancelled, Not given or Failed there, do not give it again by hand\.$/,
      );
    }
    // A reward scheduled to pay later, now or by an earlier send, on its
    // card, in done and in the summary (AC1). Its payout may since have
    // paid, been cancelled, been not given or failed (round 3, N1).
    const scheduled = (replayed: boolean) =>
      laterRow({
        id: replayed ? "row-replayed" : "row-scheduled",
        answer: {
          outcome: "scheduled",
          scheduled_id: "sch-1",
          pay_at: "2026-11-20T03:00:00.000Z",
          replayed,
        },
      });
    const waiting: Array<string | null> = [
      rowOutcomeWords(scheduled(false)),
      rowOutcomeWords(scheduled(true)),
      listDoneWords([scheduled(false)], "admin.ad"),
      listDoneWords([scheduled(true)], "admin.ad"),
      listSummaryWords([scheduled(false), notSentYet]),
      listSummaryWords([scheduled(true), notSentYet]),
    ];
    for (const [index, words] of waiting.entries()) {
      expect(words, `scheduled message ${index}`).toMatch(
        /To see (its|each scheduled reward's) state now, look for it in Given rewards under More filters, with Status set to All statuses\. Unless it shows Cancelled, Not given or Failed there, do not give it again by hand\.$/,
      );
    }
    // Round 2's scheduled words are gone from every message: their promise
    // ("even before it pays") and their outright ban ("Do not give it again
    // by hand.").
    for (const [index, words] of [...every, ...waiting].entries()) {
      expect(words, `message ${index}`).not.toMatch(
        /before it pays|Do not give/,
      );
    }
  });

  it("a later reward the server refused as past says to pay it now instead, whatever this browser's clock says (L2)", () => {
    const when = formatDateTimeLine(LATER_MS);
    // This browser's clock: 3 minutes past the paid time, behind the server.
    const behind = LATER_MS + 3 * 60_000;
    expect(rowOutcomeWords(laterRow(), behind)).toBe(NO_ANSWER);
    expect(rowOutcomeWords(laterRow(), behind, "on", true)).toBe(
      `No clear answer yet, so it may have been given. ${payNowWay(when)}`,
    );
    expect(rowOutcomeWords(laterRow(), undefined, "on", true)).toBe(
      `No clear answer yet, so it may have been given. ${payNowWay(when)}`,
    );
    expect(
      rowOutcomeWords(laterRow({ answer: frozen }), behind, "off", true),
    ).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${payNowWay(when)}`,
    );
    // Never for a reward Pay now instead cannot send.
    expect(
      rowOutcomeWords(laterRow({ sent: false }), behind, "on", true),
    ).toBeNull();
    expect(rowOutcomeWords(row(MEMBER_A), behind, "on", true)).toBe(NO_ANSWER);
  });
});
