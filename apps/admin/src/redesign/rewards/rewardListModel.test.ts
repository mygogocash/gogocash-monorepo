import { describe, expect, it } from "vitest";

import type { RewardListIntent, RewardListRow } from "@/lib/rewardListCommand";
import type { AdminFeatureStatus } from "@/types/adminModules";

import { formatDateTimeLine } from "../format";
import { GIVEN_REWARDS_STATUS_OPTIONS } from "./givenRewardsModel";
import {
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
  paidDateText,
  payNowRefusedWords,
  payNowUnsureWords,
  rewardListSwitch,
  rewardScheduleOn,
  rowOutcomeWords,
  type ListRefusal,
} from "./rewardListModel";
import { MEMBER_A, MEMBER_B } from "./rewardsFixtures";

/** A later reward's paid time: 20 Nov 2026, 10:00 in Bangkok. */
const LATER = "2026-11-20T10:00:00+07:00";
const LATER_MS = Date.parse("2026-11-20T03:00:00.000Z");
/** 5 minutes and 1 ms after that time: Pay now instead is offered. */
const PAST_DUE = LATER_MS + 5 * 60_000 + 1;
const NO_ANSWER =
  "No clear answer yet, so it may have been given. Give the list again: it is sent with the same key and never pays twice.";
/** #5421 review round 1, L5: where Given rewards shows a reward an earlier send holds. */
const FIND_IT =
  "look for it in Given rewards under More filters, with Status set to All statuses";
const DO_NOT_GIVE_AGAIN =
  "Unless it shows Cancelled, Not given or Failed there, do not give it again by hand.";
const KEPT_EARLIER = `Kept earlier: an earlier send already holds this reward under its key, so it was not paid now and is never sent again. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
const KEPT_EARLIER_DONE = `1 reward was kept earlier by an earlier send and not paid now. It may still be scheduled, waiting to pay: ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
/** #5421 review round 1, L4: a later reward held back while paying later is off. */
const HELD_SENT = `Paying later is switched off on the server, so it is held back with its key and not sent: the other rewards can still be given. Once paying later is back on, give the list again: it is sent with the same key and never pays twice. To see whether the earlier send kept it, ${FIND_IT}. ${DO_NOT_GIVE_AGAIN}`;
const HELD_NOT_SENT =
  "Paying later is switched off on the server, so it is held back and not sent. Remove it, or give the list again once paying later is back on.";
const FIX_OR_REMOVE =
  "Every reward keeps its key. Fix the cause or remove rewards, then give the list again.";

/** A refused list as the page reads it: nothing known unless given. */
function refusal(overrides: Partial<ListRefusal> = {}): ListRefusal {
  return {
    status: 400,
    code: null,
    sent: [],
    stuck: [],
    removable: true,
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
      "Not given: the account is closed (anonymized, being deleted, or merged into another account). An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key, or look for it in Given rewards under More filters, with Status set to All statuses.",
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
      KEPT_EARLIER,
    ],
    [
      "not given, the wallet frozen",
      {
        payNow: true,
        answer: { outcome: "not_given", code: "wallet_frozen" },
      },
      "Not given: the member's wallet is frozen. Unfreeze it, then give the list again. An earlier send had no clear answer, so it stays in the list: give the list again to send it with the same key, or look for it in Given rewards under More filters, with Status set to All statuses.",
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
      "1 given now, 1 with no clear answer yet, 1 not sent yet. Each reward's answer is on its card below.",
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

  it("a refused list names each member whose paid time passed instead of the server's Row N, and points at Pay now instead or Given rewards (the 2b-1 review, LOW-3)", () => {
    const rowWords =
      "Row 1: pay_at must be now or later. Nothing in the list was given.";
    const a = { id: "row-a", name: "somchai.k" };
    const b = { id: "row-b", name: "twin.a" };
    expect(listRefusedWords(rowWords, refusal({ sent: [a], stuck: [a] }))).toBe(
      `Nothing in the list was given. The paid time for somchai.k has passed: press Pay now instead on its card, or ${FIND_IT}. Every reward keeps its key.`,
    );
    expect(
      listRefusedWords(rowWords, refusal({ sent: [a, b], stuck: [a, b] })),
    ).toBe(
      "Nothing in the list was given. The paid times for somchai.k and twin.a have passed: press Pay now instead on each card, or look for them in Given rewards under More filters, with Status set to All statuses. Every reward keeps its key.",
    );
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(listRefusedWords(off)).toBe(`${off} ${FIX_OR_REMOVE}`);
  });

  it("a refusal about something else keeps its way forward, and still names the rewards Pay now instead can send (#5421 review round 1, L2)", () => {
    const a = { id: "row-a", name: "somchai.k" };
    const b = { id: "row-b", name: "twin.a" };
    const stuckWay = `The paid time for somchai.k has passed: press Pay now instead on its card, or ${FIND_IT}.`;
    // Probe B: the cap on row 2, with a stuck reward kept: the server's
    // "Row 2" is named as the member it counts, and Fix the cause stays.
    expect(
      listRefusedWords(
        "Row 2: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given.",
        refusal({ code: "REWARD_OVER_CAP", sent: [a, b], stuck: [a] }),
      ),
    ).toBe(
      `twin.a: A reward is at most 10,000.00 THB or 300.00 USD. Nothing in the list was given. ${FIX_OR_REMOVE} ${stuckWay}`,
    );
    // A switch, sign-in, role, actor or rate refusal would stop Pay now
    // instead too, so it is not pointed at.
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    for (const [status, code] of [
      [503, "REWARD_BATCH_DISABLED"],
      [401, null],
      [403, null],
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
      `Nothing in the list was given. The paid time for twin.a has passed. ${FIX_OR_REMOVE} The paid time for somchai.k has passed: press Pay now instead on its card, or ${FIND_IT}.`,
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
      `Nothing in the list was given. The paid times for somchai.k and twin.a have passed. ${FIX_OR_REMOVE} The paid time for somchai.k has passed: press Pay now instead on its card, or ${FIND_IT}.`,
    );
    // A row number past the rows sent proves nothing: the server's words stay.
    expect(listRefusedWords(words, refusal({ sent: [a], stuck: [a] }))).toBe(
      `${words} ${FIX_OR_REMOVE} The paid time for somchai.k has passed: press Pay now instead on its card, or ${FIND_IT}.`,
    );
  });

  it("a held reward says why it is not sent, keeps its cause, and Pay now instead is its way once it can send it (#5421 review round 1, L4)", () => {
    const when = formatDateTimeLine(LATER_MS);
    const frozen = { outcome: "not_given", code: "wallet_frozen" } as const;
    expect(rowOutcomeWords(laterRow(), LATER_MS - 60_000, true)).toBe(
      `No clear answer yet, so it may have been given. ${HELD_SENT}`,
    );
    expect(
      rowOutcomeWords(laterRow({ answer: frozen }), LATER_MS - 60_000, true),
    ).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. ${HELD_SENT}`,
    );
    expect(rowOutcomeWords(laterRow({ answer: frozen }), PAST_DUE, true)).toBe(
      `Not given: the member's wallet is frozen. An earlier send had no clear answer, so it may have been given. Its paid time, ${when}, has passed: press Pay now instead to send it with the same key and no paid time. It never pays twice.`,
    );
    expect(rowOutcomeWords(laterRow({ sent: false }), undefined, true)).toBe(
      HELD_NOT_SENT,
    );
    expect(
      rowOutcomeWords(
        laterRow({ key: null, sent: false, answer: frozen }),
        undefined,
        true,
      ),
    ).toBe(`Not given: the member's wallet is frozen. ${HELD_NOT_SENT}`);
    // A done reward is never held: its own words stay.
    expect(
      rowOutcomeWords(
        laterRow({
          answer: { outcome: "paid", record_id: "rec-1", replayed: false },
        }),
        undefined,
        true,
      ),
    ).toBe("Given. In the member's wallet now.");
  });

  it("the summary counts a reward held back while paying later is off apart, and nowhere else (#5421 review round 1, L4)", () => {
    const paid = row(MEMBER_B, {
      answer: { outcome: "paid", record_id: "rec-1", replayed: false },
    });
    const held = laterRow({
      answer: { outcome: "not_given", code: "wallet_frozen" },
    });
    expect(listSummaryWords([paid, held], true)).toBe(
      "1 given now, 1 held back while paying later is off. Each reward's answer is on its card below.",
    );
    expect(listSummaryWords([paid, held])).toBe(
      "1 given now, 1 not given. Each reward's answer is on its card below.",
    );
    expect(listSummaryWords([paid, laterRow()], true)).toBe(
      "1 given now, 1 held back while paying later is off. Each reward's answer is on its card below.",
    );
    // A reward marked Pay now instead sends no pay_at, so it is never held.
    expect(listSummaryWords([paid, laterRow({ payNow: true })], true)).toBe(
      "1 given now, 1 with no clear answer yet. Each reward's answer is on its card below.",
    );
  });

  it("Clear list says how many rewards that may have been given stay (#5421 review round 1, L4)", () => {
    expect(listClearedWords(1)).toBe(
      "The other rewards were cleared. 1 reward that may have been given by an earlier send stays in the list with its key.",
    );
    expect(listClearedWords(2)).toBe(
      "The other rewards were cleared. 2 rewards that may have been given by an earlier send stay in the list with their keys.",
    );
  });

  it("words a refused or unclear Pay now: the reward keeps its key, and pressing it again never pays twice", () => {
    const off = "Giving a list of rewards is switched off. Nothing was given.";
    expect(payNowRefusedWords(off)).toBe(
      `${off} Nothing was paid, and the reward keeps its key. Press Pay now instead again once the cause is fixed, or ${FIND_IT}.`,
    );
    expect(payNowUnsureWords("Couldn't reach the server.")).toBe(
      "Couldn't reach the server. It may have been paid. Press Pay now instead again: it is sent with the same key and no paid time, and never pays twice.",
    );
  });
});
