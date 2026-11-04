import { describe, expect, it } from "vitest";

import type { RewardListIntent, RewardListRow } from "@/lib/rewardListCommand";
import type { AdminFeatureStatus } from "@/types/adminModules";

import { formatDateTimeLine } from "../format";
import {
  giveMode,
  listChip,
  listDoneWords,
  listGiveLabel,
  listPayAt,
  listRefusedWords,
  listRowProblem,
  listSummaryWords,
  listTickText,
  paidDateText,
  payNowRefusedWords,
  payNowUnsureWords,
  rewardListSwitch,
  rewardScheduleOn,
  rowOutcomeWords,
} from "./rewardListModel";
import { MEMBER_A, MEMBER_B } from "./rewardsFixtures";

/** A later reward's paid time: 20 Nov 2026, 10:00 in Bangkok. */
const LATER = "2026-11-20T10:00:00+07:00";
const LATER_MS = Date.parse("2026-11-20T03:00:00.000Z");
/** 5 minutes and 1 ms after that time: Pay now instead is offered. */
const PAST_DUE = LATER_MS + 5 * 60_000 + 1;
const NO_ANSWER =
  "No clear answer yet, so it may have been given. Give the list again: it is sent with the same key and never pays twice.";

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
      "Not given: the account is closed (anonymized, being deleted, or merged into another account). An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key, or check Given rewards.",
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

  it("reads reward_schedule as on only when the server reports it on, and shows a later payout's time in the viewer's zone", () => {
    const schedule = (enabled: boolean): AdminFeatureStatus[] => [
      {
        key: "reward_schedule" as AdminFeatureStatus["key"],
        label: "Pay a reward later",
        enabled,
        whenOff: "",
      },
    ];
    expect(rewardScheduleOn(schedule(true))).toBe(true);
    expect(rewardScheduleOn(schedule(false))).toBe(false);
    expect(rewardScheduleOn(listFeature(true))).toBe(false);
    expect(rewardScheduleOn(undefined)).toBe(false);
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
      `Scheduled for ${when}. It goes into the member's wallet then.`,
    );
    expect(rowOutcomeWords(scheduled(true))).toBe(
      `Already scheduled by an earlier send, for ${when}. Not scheduled again.`,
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
      `Given. 1 reward (30.00 THB) is scheduled for ${formatDateTimeLine(at)} and goes into the wallet then. Logged as given by admin.ad.`,
    );
    expect(
      listDoneWords([later(MEMBER_A, at), later(MEMBER_B, at)], "admin.ad"),
    ).toBe(
      `Given. 2 rewards (60.00 THB) are scheduled for ${formatDateTimeLine(at)} and go into the wallets then. Logged as given by admin.ad.`,
    );
    expect(
      listDoneWords([later(MEMBER_A, at), later(MEMBER_B, other)], "admin.ad"),
    ).toBe(
      "Given. 2 rewards (60.00 THB) are scheduled and go into the wallets on their paid dates. Logged as given by admin.ad.",
    );
    expect(listDoneWords([later(MEMBER_A, at), paidNow], "admin.ad")).toBe(
      "Given. 2 rewards (60.00 THB) · 1 in the wallet now, 1 on its paid date. Logged as given by admin.ad.",
    );
    expect(listDoneWords([later(MEMBER_A, at, true)], "admin.ad")).toBe(
      "1 reward was already scheduled by an earlier send and not scheduled again. Logged as given by admin.ad.",
    );
  });
});

describe("rewardListModel: Pay now instead and stuck rows (#5421)", () => {
  it("a later reward that can be paid now says so, with its time, once that time is more than 5 minutes past", () => {
    const when = formatDateTimeLine(LATER_MS);
    expect(rowOutcomeWords(laterRow(), PAST_DUE)).toBe(
      `No clear answer yet, so it may have been given. Its paid time, ${when}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice.`,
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
      `Not given: the member's wallet is frozen. Unfreeze it, then give the list again. Its paid time, ${when}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice.`,
    );
  });

  it.each<[string, Partial<RewardListRow>, string]>([
    [
      "sent with no answer yet",
      { payNow: true },
      "Sent to pay now with no clear answer yet, so it may have been given. Give the list again or press Pay now instead: it is sent with the same key and no paid time, and never pays twice.",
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
      "Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. Check Given rewards for it.",
    ],
    [
      "not given, the wallet frozen",
      {
        payNow: true,
        answer: { outcome: "not_given", code: "wallet_frozen" },
      },
      "Not given: the member's wallet is frozen. Unfreeze it, then give the list again. An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key, or check Given rewards.",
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
      "Not given: the server could not write it. Give the list again: it is sent with the same key and never pays twice.",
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
      "1 given now, 1 scheduled, 1 kept earlier, 1 not given. Each reward's answer is on its card below.",
    );
    expect(listSummaryWords([scheduled, notGiven])).toBe(
      "1 scheduled, 1 not given. Each reward's answer is on its card below.",
    );
    expect(listSummaryWords([paid, row(MEMBER_B, { id: "row-waiting" })])).toBe(
      "1 given now, 1 with no clear answer yet. Each reward's answer is on its card below.",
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
    expect(listDoneWords([paidNow, kept], "admin.ad")).toBe(
      "Given. 1 reward (30.00 THB) is in the member's wallet now. 1 reward was kept earlier by an earlier send and not paid now: check Given rewards. Logged as given by admin.ad.",
    );
    expect(listDoneWords([kept], "admin.ad")).toBe(
      "1 reward was kept earlier by an earlier send and not paid now: check Given rewards. Logged as given by admin.ad.",
    );
  });

  it("a refused list names each member whose paid time passed instead of the server's Row N, and points at Pay now instead or Given rewards (the 2b-1 review, LOW-3)", () => {
    const rowWords =
      "Row 1: pay_at must be now or later. Nothing in the list was given.";
    expect(listRefusedWords(rowWords, ["somchai.k"])).toBe(
      "Nothing in the list was given. The paid time for somchai.k has passed: press Pay now instead on its card, or check Given rewards. Every reward keeps its key.",
    );
    expect(listRefusedWords(rowWords, ["somchai.k", "twin.a"])).toBe(
      "Nothing in the list was given. The paid times for somchai.k and twin.a have passed: press Pay now instead on each card, or check Given rewards. Every reward keeps its key.",
    );
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(listRefusedWords(off, ["somchai.k", "twin.a", "twin.b"])).toBe(
      `${off} The paid times for somchai.k, twin.a and twin.b have passed: press Pay now instead on each card, or check Given rewards. Every reward keeps its key.`,
    );
    expect(listRefusedWords(off)).toBe(
      `${off} Every reward keeps its key. Fix the cause or remove rewards, then give the list again.`,
    );
  });

  it("words a refused or unclear Pay now: the reward keeps its key, and pressing it again never pays twice", () => {
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(payNowRefusedWords(off)).toBe(
      `${off} Nothing was paid, and the reward keeps its key. Press Pay now instead again once the cause is fixed, or check Given rewards.`,
    );
    expect(payNowUnsureWords("Couldn't reach the server.")).toBe(
      "Couldn't reach the server. It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice.",
    );
  });
});
