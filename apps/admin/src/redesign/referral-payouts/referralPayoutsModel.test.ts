/**
 * Referral payouts (page 13, #4196): the words, money and periods the page
 * draws, worked out away from the screen.
 */
import type { AdminV2ReferralPayoutsSummary } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import type { ReferralPayoutRow } from "@/types/adminModules";

import {
  EXPORT_LIMIT,
  OWED_CSV_COLUMNS,
  PAYOUT_CSV_COLUMNS,
  bonusAmount,
  bonusWords,
  emptyState,
  exportFileName,
  exportedWords,
  isPayoutView,
  isRefusal,
  lineNote,
  liveRules,
  money,
  owedCsvRows,
  panelMoney,
  owedLine,
  payoutCsvRows,
  payoutFrames,
  periodOf,
  rateWords,
  reasonParam,
  reasonWords,
  ruleLine,
  slotsWords,
} from "./referralPayoutsModel";

function summary(
  extra: Partial<AdminV2ReferralPayoutsSummary> = {},
): AdminV2ReferralPayoutsSummary {
  return {
    counts: { paid: 128, not_paid: 6, paid_currency_unknown: 1 },
    totals: { paid: { amount: 6420.5, currency: "THB" } },
    items: {
      USD: {
        counts: { paid: 2 },
        totals: { paid: { amount: 3.5, currency: "USD" } },
      },
    },
    asOf: "2026-11-02T03:00:00.000Z",
    ...extra,
  };
}

function row(extra: Partial<ReferralPayoutRow> = {}): ReferralPayoutRow {
  return {
    id: "pay_1",
    state: "paid",
    paidAt: "2026-10-25T19:00:00.000Z",
    conversionId: "4419023",
    inviterId: "64f2a1c9e3b07d5a1c2e9f40",
    inviterName: "nattaya.s",
    friendId: "6512be03a9d4c71e8f0b2a63",
    friendName: "pimchanok.l",
    bonus: 18.45,
    bonusCurrency: "THB",
    ...extra,
  };
}

describe("ruleLine: the live rate, never a fixed number", () => {
  it("prints the rate from the fee record and the program's limit", () => {
    expect(ruleLine(10, 10)).toBe(
      "An inviter earns the Referral program rate (10% today) of a friend's cashback, on the friend's first 10 approved conversions. Paid from GoGoCash's fee. Thailand only.",
    );
  });

  it("follows a changed rate and limit", () => {
    expect(ruleLine(12.5, 5)).toContain("(12.5% today)");
    expect(ruleLine(12.5, 5)).toContain("first 5 approved conversions");
  });

  it("names no number it does not have", () => {
    const line = ruleLine(null, null);
    expect(line).toBe(
      "An inviter earns the Referral program rate of a friend's cashback, on the friend's first approved conversions, up to the program's limit. Paid from GoGoCash's fee. Thailand only.",
    );
    expect(line).not.toMatch(/\d/);
  });
});

describe("liveRules: the rate and limit the payout engine runs on", () => {
  it("reads GET /point/referral-programme's rate and limit", () => {
    expect(
      liveRules({ referral_bonus_percent: 10, inviter_max_conversions: 10 }),
    ).toEqual({ rate: 10, maxConversions: 10 });
    expect(
      liveRules({ referral_bonus_percent: 12.5, inviter_max_conversions: 5 }),
    ).toEqual({ rate: 12.5, maxConversions: 5 });
  });

  it("drops a value it cannot read, never guessing one", () => {
    expect(liveRules(undefined)).toEqual({ rate: null, maxConversions: null });
    expect(liveRules({})).toEqual({ rate: null, maxConversions: null });
    expect(
      liveRules({
        referral_bonus_percent: "10",
        inviter_max_conversions: Number.NaN,
      }),
    ).toEqual({ rate: null, maxConversions: null });
    expect(
      liveRules({ referral_bonus_percent: -1, inviter_max_conversions: 2.5 }),
    ).toEqual({ rate: null, maxConversions: null });
    expect(
      liveRules({ referral_bonus_percent: 101, inviter_max_conversions: 0 }),
    ).toEqual({ rate: null, maxConversions: null });
  });
});

describe("periodOf: the 7D / 30D / 90D / All windows on Bangkok days", () => {
  // 2 Nov 2026, 18:30 UTC is already 3 Nov in Bangkok.
  const LATE = Date.UTC(2026, 10, 2, 18, 30);

  it("30D runs from 29 days before Bangkok's today to today", () => {
    expect(periodOf("30D", LATE)).toEqual({
      from: "2026-10-05",
      to: "2026-11-03",
    });
  });

  it("7D and 90D count the same way", () => {
    expect(periodOf("7D", LATE)).toEqual({
      from: "2026-10-28",
      to: "2026-11-03",
    });
    expect(periodOf("90D", LATE)).toEqual({
      from: "2026-08-06",
      to: "2026-11-03",
    });
  });

  it("All sends no dates", () => {
    expect(periodOf("All", LATE)).toEqual({});
  });
});

describe("payoutFrames: Paid, Waiting or voided, and Not paid", () => {
  const frames = payoutFrames({
    summary: summary(),
    owed: { total: 41, owedTotal: 486 },
    range: "30D",
  });

  it("draws three frames in order, each a filter of the list", () => {
    expect(frames.map((frame) => [frame.key, frame.label])).toEqual([
      ["paid", "Paid"],
      ["not_paid", "Waiting or voided"],
      ["owed", "Not paid"],
    ]);
  });

  it("Paid counts every paid row and puts other currencies beside THB, never added (R102)", () => {
    const paid = frames[0];
    expect(paid.value).toBe("128");
    expect(paid.unit).toBe("bonuses");
    expect(paid.sub).toBe(
      "6,420.50 THB · 3.50 USD · 1 in an unknown currency · last 30 days",
    );
    // The sum 6,424.00 never appears.
    expect(String(paid.sub)).not.toContain("6,424");
  });

  it("Paid leaves out the unknown count when the server does not send it", () => {
    const [paid] = payoutFrames({
      summary: summary({
        counts: { paid: 125, not_paid: 0 },
        items: {},
      }),
      owed: { total: 0, owedTotal: 0 },
      range: "All",
    });
    expect(paid.sub).toBe("6,420.50 THB · all time");
  });

  it("lists other currencies A to Z", () => {
    const [paid] = payoutFrames({
      summary: summary({
        counts: { paid: 4, not_paid: 0 },
        items: {
          VND: {
            counts: { paid: 1 },
            totals: { paid: { amount: 25000, currency: "VND" } },
          },
          USD: {
            counts: { paid: 1 },
            totals: { paid: { amount: 1.2, currency: "USD" } },
          },
        },
      }),
      owed: { total: 0, owedTotal: 0 },
      range: "7D",
    });
    expect(paid.sub).toBe(
      "6,420.50 THB · 1.20 USD · 25,000.00 VND · last 7 days",
    );
  });

  it("Waiting or voided reads counts.not_paid (R101), not the owed list", () => {
    const waiting = frames[1];
    expect(waiting.value).toBe("6");
    expect(waiting.sub).toBe("last 30 days");
  });

  it("Not paid is the owed list with its own total", () => {
    const owed = frames[2];
    expect(owed.value).toBe("41");
    expect(owed.sub).toBe("486.00 THB the system could not pay");
  });

  it("cuts every total to 2 decimals, never rounds (#3106)", () => {
    const cut = payoutFrames({
      summary: summary({
        totals: { paid: { amount: 6420.509, currency: "THB" } },
        items: {
          USD: {
            counts: { paid: 2 },
            totals: { paid: { amount: 3.509, currency: "USD" } },
          },
        },
      }),
      owed: { total: 41, owedTotal: 486.999 },
      range: "30D",
    });
    expect(cut[0].sub).toBe(
      "6,420.50 THB · 3.50 USD · 1 in an unknown currency · last 30 days",
    );
    expect(cut[2].sub).toBe("486.99 THB the system could not pay");
  });

  it("Not paid says nothing is owed at zero", () => {
    const owed = payoutFrames({
      summary: summary(),
      owed: { total: 0, owedTotal: 0 },
      range: "30D",
    })[2];
    expect(owed.value).toBe("0");
    expect(owed.sub).toBe("Nothing owed");
  });

  it("one bonus is singular", () => {
    const [paid] = payoutFrames({
      summary: summary({ counts: { paid: 1, not_paid: 1 }, items: {} }),
      owed: { total: 1, owedTotal: 2 },
      range: "30D",
    });
    expect(paid.unit).toBe("bonus");
  });

  it("each frame says what a press does", () => {
    expect(frames.map((frame) => frame.title)).toEqual([
      "Show the paid bonuses",
      "Show the bonuses waiting for the partner or voided",
      "Show the bonuses the system could not pay",
    ]);
  });
});

describe("isPayoutView", () => {
  it("knows the three frames only", () => {
    expect(["paid", "not_paid", "owed"].every(isPayoutView)).toBe(true);
    expect(isPayoutView("all")).toBe(false);
  });
});

describe("bonusAmount: each bonus in its own currency", () => {
  it("prints two decimals and the row's currency", () => {
    expect(bonusAmount(18.45, "THB")).toBe("18.45 THB");
    expect(bonusAmount(3.5, "USD")).toBe("3.50 USD");
  });

  it("never calls an unreadable currency THB", () => {
    expect(bonusAmount(7.2, null)).toBe("7.20, currency unknown");
  });

  it("cuts to 2 decimals, never rounds (#3106)", () => {
    expect(bonusAmount(1.239, "THB")).toBe("1.23 THB");
    expect(bonusAmount(3.509, "USD")).toBe("3.50 USD");
    expect(bonusAmount(1.239, null)).toBe("1.23, currency unknown");
  });
});

describe("money: cut to 2 decimals, never rounded (#3106)", () => {
  it("cuts, as the server's Paid total does", () => {
    expect(money(1.239, "THB")).toBe("1.23 THB");
    expect(money(1234.005, "THB")).toBe("1,234.00 THB");
    expect(money(0.999, "USD")).toBe("0.99 USD");
  });

  it("keeps an amount that is already cut, through float noise", () => {
    expect(money(6.37, "THB")).toBe("6.37 THB");
    expect(money(0.1 + 0.2, "THB")).toBe("0.30 THB");
  });

  it("cuts a negative amount toward zero", () => {
    expect(money(-1.239, "THB")).toBe("-1.23 THB");
  });

  it("prints the amount alone with no code, and a dash for no number", () => {
    expect(money(3.509, "")).toBe("3.50");
    expect(money(null, "THB")).toBe("—");
    expect(money(Number.NaN, "THB")).toBe("—");
  });
});

describe("panelMoney: the side panel never puts THB on another currency (R102)", () => {
  it("a THB row prints THB and adds up, as the classic receipt does", () => {
    expect(panelMoney("THB")).toEqual({ code: "THB", note: null });
  });

  it("any other currency prints no code and adds nothing up, and says why", () => {
    expect(panelMoney("USD")).toEqual({
      code: "",
      note: "This bonus was paid in USD. The receipt does not say each purchase's currency yet, so its amounts carry no code and are not added up.",
    });
  });

  it("a currency that cannot be read is never THB", () => {
    const { code, note } = panelMoney(null);
    expect(code).toBe("");
    expect(note).toMatch(/^This bonus's currency cannot be read\. /);
  });
});

describe("bonusWords: where a bonus stands", () => {
  it("says paid, waiting and voided in words", () => {
    expect(bonusWords("paid")).toBe("Paid");
    expect(bonusWords("pending")).toBe("Waiting for partner");
    expect(bonusWords("voided")).toBe("Voided");
  });

  it("says when a paid bonus was taken back (R119)", () => {
    expect(bonusWords("paid", "open")).toBe("Paid, taken back");
    expect(bonusWords("paid", "final")).toBe("Paid, taken back (final)");
  });

  it("never reads a waiting or voided bonus as paid", () => {
    expect(bonusWords("pending", "open")).toBe("Waiting for partner");
    expect(bonusWords("voided", "final")).toBe("Voided");
  });
});

describe("reasonWords: why a bonus was not paid", () => {
  it("puts each reason in words support can read out", () => {
    expect(reasonWords("rounded_away").label).toBe(
      "Under 1.00 THB, so nothing was sent",
    );
    expect(reasonWords("gave_up").label).toBe(
      "Tried for 8 nights, then stopped",
    );
    expect(reasonWords("stuck").label).toBe("A retry is overdue");
  });

  it("D7: an old remainder is not paid back", () => {
    expect(reasonWords("rounded_away").detail).toContain("Not paid back");
  });

  it("an unknown reason asks for a person", () => {
    expect(reasonWords("something_new")).toEqual({
      label: "No reason was recorded",
      detail: "A person has to look at this one.",
    });
  });
});

describe("emptyState", () => {
  it("1E: nothing paid ever", () => {
    expect(
      emptyState("paid", { range: "All", search: "", reason: "" }),
    ).toEqual({
      title: "No referral bonus has been paid yet",
      text: "A bonus shows here the night after an invited friend's purchase is approved.",
      clear: null,
      openProgram: true,
    });
  });

  it("a period with nothing paid says so, not 'ever'", () => {
    const empty = emptyState("paid", { range: "30D", search: "", reason: "" });
    expect(empty.title).toBe("No referral bonus was paid in the last 30 days");
    expect(empty.clear).toBeNull();
  });

  it("a search with no match offers to clear it", () => {
    const empty = emptyState("not_paid", {
      range: "All",
      search: "4419023",
      reason: "",
    });
    expect(empty.title).toBe("Nothing matches that search");
    expect(empty.clear).toBe("search");
  });

  it("the owed list ignores the period and the search", () => {
    const empty = emptyState("owed", {
      range: "7D",
      search: "4419023",
      reason: "",
    });
    expect(empty.title).toBe("Nothing is owed");
    expect(empty.clear).toBeNull();
  });

  it("a reason with nothing owed offers to clear the reason", () => {
    const empty = emptyState("owed", {
      range: "All",
      search: "",
      reason: "stuck",
    });
    expect(empty.title).toBe("Nothing is owed for this reason");
    expect(empty.clear).toBe("reason");
  });
});

describe("export", () => {
  it("keeps the classic columns, in the classic order", () => {
    expect(PAYOUT_CSV_COLUMNS.map((column) => column.header)).toEqual([
      "paid_at",
      "inviter",
      "inviter_id",
      "friend",
      "friend_id",
      "conversion_id",
      "bonus",
      "status",
      "currency",
      "taken_back",
    ]);
  });

  it("writes unknown, never THB, for an unreadable currency", () => {
    const [out] = payoutCsvRows([
      row({ bonusCurrency: null, takenBack: "open" }),
    ]);
    expect(out.currency).toBe("unknown");
    expect(out.takenBack).toBe("open");
    expect(out.state).toBe("paid");
  });

  it("owed rows keep their reason code and a blank for a bonus that cannot be valued", () => {
    expect(OWED_CSV_COLUMNS.map((column) => column.header)).toEqual([
      "inviter",
      "inviter_id",
      "friend",
      "friend_id",
      "conversion_id",
      "owed",
      "currency",
      "reason",
    ]);
    const [out] = owedCsvRows([
      {
        _id: "b1",
        inviter: { _id: "i1", username: "arun.w" },
        friend: { _id: "f1", username: "nok.p" },
        friend_cashback: null,
        owed: null,
        reason: "gave_up",
      },
    ]);
    expect(out).toEqual({
      inviter: "arun.w",
      inviter_id: "i1",
      friend: "nok.p",
      friend_id: "f1",
      conversion_id: "",
      owed: "",
      currency: "THB",
      reason: "gave_up",
    });
  });

  it("stops at 1,000 rows and says so, naming the frame and the period", () => {
    expect(EXPORT_LIMIT).toBe(1000);
    expect(
      exportedWords(1000, 1032, { view: "paid", range: "30D", reason: "" }),
    ).toBe(
      "Exported the first 1,000 of 1,032 rows of paid bonuses, last 30 days. Pick a shorter period for the rest.",
    );
    expect(
      exportedWords(1000, 1200, { view: "owed", range: "30D", reason: "" }),
    ).toBe(
      "Exported the first 1,000 of 1,200 rows of bonuses not paid, any reason. Pick one reason at a time for the rest.",
    );
    expect(
      exportedWords(25, 25, { view: "not_paid", range: "All", reason: "" }),
    ).toBe("Exported 25 rows of bonuses waiting or voided, all time.");
    expect(
      exportedWords(1, 1, { view: "owed", range: "7D", reason: "stuck" }),
    ).toBe("Exported 1 row of bonuses not paid, Retry overdue.");
  });

  it("names each file for its frame and period, so two exports never share a name", () => {
    const window = { from: "2026-10-04", to: "2026-11-02" };
    expect(exportFileName({ view: "paid", period: window, reason: "" })).toBe(
      "referral-payouts-paid-2026-10-04-to-2026-11-02.csv",
    );
    expect(
      exportFileName({ view: "not_paid", period: window, reason: "" }),
    ).toBe("referral-payouts-waiting-or-voided-2026-10-04-to-2026-11-02.csv");
    expect(exportFileName({ view: "paid", period: {}, reason: "" })).toBe(
      "referral-payouts-paid-all-time.csv",
    );
    // The owed list has no period: it is every bonus owed today.
    expect(exportFileName({ view: "owed", period: window, reason: "" })).toBe(
      "referral-unpaid.csv",
    );
    expect(
      exportFileName({ view: "owed", period: window, reason: "gave_up" }),
    ).toBe("referral-unpaid-gave_up.csv");
    expect(
      exportFileName({ view: "owed", period: window, reason: "toString" }),
    ).toBe("referral-unpaid.csv");
  });
});

describe("reasonParam: the Why not paid filter sends a known reason only", () => {
  it("sends the three reasons and nothing else", () => {
    expect(reasonParam("gave_up")).toBe("gave_up");
    expect(reasonParam("rounded_away")).toBe("rounded_away");
    expect(reasonParam("stuck")).toBe("stuck");
    expect(reasonParam("")).toBeUndefined();
    expect(reasonParam("toString")).toBeUndefined();
  });
});

describe("owedLine: the owed list's own total", () => {
  it("counts the bonuses and their THB", () => {
    expect(owedLine(41, 486)).toBe("41 bonuses · 486.00 THB owed");
    expect(owedLine(1, 0.66)).toBe("1 bonus · 0.66 THB owed");
    expect(owedLine(2, 1.239)).toBe("2 bonuses · 1.23 THB owed");
  });
});

describe("the side panel's words (1C)", () => {
  it("rateWords: the rate each bonus was paid at", () => {
    expect(rateWords([10, 10, 10], 15)).toBe("10% of the friend's cashback");
    expect(rateWords([15, 10, 10], 10)).toBe(
      "10%, 15% of the friend's cashback, the rate when each was paid",
    );
  });

  it("rateWords: the live rate when no bonus was paid yet, else a dash", () => {
    expect(rateWords([], 10)).toBe("10% of the friend's cashback");
    expect(rateWords([], null)).toBe("—");
  });

  it("slotsWords: how many of the limit are used", () => {
    expect(slotsWords(3, 10)).toBe("3 of 10 used");
    expect(slotsWords(3, 0)).toBe("3 used, no limit");
  });

  it("lineNote: where one purchase's bonus stands, with its paid time", () => {
    expect(
      lineNote({ state: "paid", paid_at: "2026-10-24T19:00:00.000Z" }),
    ).toMatch(/^Paid · \d{2}\/\d{2}\/2026 · \d{2}:\d{2}$/);
    expect(
      lineNote({
        state: "paid",
        takenBack: "final",
        paid_at: "2026-10-24T19:00:00.000Z",
      }),
    ).toMatch(/^Paid, taken back \(final\) · /);
    expect(lineNote({ state: "pending", paid_at: null })).toBe(
      "Waiting for partner",
    );
    expect(lineNote({ state: "voided", paid_at: null })).toBe("Voided");
  });
});

describe("isRefusal: a 403, which trying again cannot change", () => {
  it("reads the status from an axios error or a plain one", () => {
    expect(isRefusal({ response: { status: 403 } })).toBe(true);
    expect(isRefusal({ status: 403 })).toBe(true);
  });

  it("anything else is not a refusal", () => {
    expect(isRefusal({ response: { status: 500 } })).toBe(false);
    expect(isRefusal({ status: 401 })).toBe(false);
    expect(isRefusal(new Error("Network Error"))).toBe(false);
    expect(isRefusal(null)).toBe(false);
    expect(isRefusal("403")).toBe(false);
  });
});
