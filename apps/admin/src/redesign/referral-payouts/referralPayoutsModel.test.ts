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
  refusalWords,
  ruleLine,
  slotsNote,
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
      "An inviter earns the Referral program rate (10% today) of a friend's cashback, on the friend's first 10 approved conversions, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.",
    );
  });

  it("never presents the everyday limit as the only one: a bonus period and the per-bonus cap are named", () => {
    // The engine pays a running bonus period on its own limit and cap, and
    // caps every bonus (referral-bonus-writer.ts); the read sends neither.
    for (const line of [ruleLine(10, 10), ruleLine(null, null)]) {
      expect(line).toContain("A bonus period runs on its own limit and cap.");
      expect(line).toContain("with any per-bonus cap the program sets");
    }
  });

  it("follows a changed rate and limit", () => {
    expect(ruleLine(12.5, 5)).toContain("(12.5% today)");
    expect(ruleLine(12.5, 5)).toContain("first 5 approved conversions");
  });

  it("names no number it does not have", () => {
    const line = ruleLine(null, null);
    expect(line).toBe(
      "An inviter earns the Referral program rate of a friend's cashback, on the friend's first approved conversions, up to the program's limit, with any per-bonus cap the program sets. A bonus period runs on its own limit and cap. Paid from GoGoCash's fee. Thailand only.",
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

  it("Not paid never says 'Nothing owed' while a bonus is owed, even one that could not be valued", () => {
    const owed = payoutFrames({
      summary: summary(),
      owed: { total: 2, owedTotal: 0 },
      range: "30D",
    })[2];
    expect(owed.value).toBe("2");
    expect(owed.sub).toBe("0.00 THB the system could not pay");
  });

  it("under a search, says which frames follow it and that Not paid is every member", () => {
    const searched = payoutFrames({
      summary: summary(),
      owed: { total: 41, owedTotal: 486 },
      range: "30D",
      search: "64f2a1c9e3b07d5a1c2e9f40",
    });
    expect(searched[0].sub).toBe(
      "6,420.50 THB · 3.50 USD · 1 in an unknown currency · last 30 days · matching the search",
    );
    expect(searched[1].sub).toBe("last 30 days · matching the search");
    // GET /admin/referral-unpaid takes no search: its count is everyone's.
    expect(searched[2].sub).toBe(
      "486.00 THB the system could not pay · every member",
    );
    expect(
      payoutFrames({
        summary: summary(),
        owed: { total: 0, owedTotal: 0 },
        range: "All",
        search: "4419023",
      })[2].sub,
    ).toBe("Nothing owed · every member");
  });

  it("with no search, no frame mentions one", () => {
    for (const frame of frames) {
      expect(String(frame.sub)).not.toMatch(/search|every member/);
    }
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

describe("panelMoney: each purchase in its own currency, and sums only in one (R102)", () => {
  const FRIEND = "6512be03a9d4c71e8f0b2a63";
  const line = (conversion_id: string, state: "paid" | "pending" = "paid") => ({
    conversion_id,
    state,
  });
  const ledger = (conversionId: string, bonusCurrency: string | null) =>
    row({ id: `pay_${conversionId}`, conversionId, bonusCurrency });

  it("a friend paid only in THB prints THB on every purchase and on the sums", () => {
    expect(
      panelMoney(
        [line("4419023"), line("4419001")],
        [ledger("4419023", "THB"), ledger("4419001", "THB")],
        FRIEND,
      ),
    ).toEqual({ codes: ["THB", "THB"], sumsCode: "THB", note: null });
  });

  it("one friend's THB and USD bonuses each keep their own code, and the sums are not shown", () => {
    const shown = panelMoney(
      [line("4419023"), line("4419001")],
      [ledger("4419023", "THB"), ledger("4419001", "USD")],
      FRIEND,
    );
    expect(shown.codes).toEqual(["THB", "USD"]);
    expect(shown.sumsCode).toBeNull();
    expect(shown.note).toBe(
      "This friend's paid bonuses are in THB and USD, so the sums are not added up.",
    );
  });

  it("a friend paid only in USD adds up in USD, never THB", () => {
    expect(
      panelMoney([line("4419001")], [ledger("4419001", "USD")], FRIEND),
    ).toEqual({ codes: ["USD"], sumsCode: "USD", note: null });
  });

  it("names every currency once, A to Z, whatever order the purchases come in", () => {
    const shown = panelMoney(
      [line("1"), line("2"), line("3"), line("4")],
      [
        ledger("1", "VND"),
        ledger("2", "USD"),
        ledger("3", "THB"),
        ledger("4", "USD"),
      ],
      FRIEND,
    );
    expect(shown.codes).toEqual(["VND", "USD", "THB", "USD"]);
    expect(shown.note).toBe(
      "This friend's paid bonuses are in THB, USD and VND, so the sums are not added up.",
    );
  });

  it("a purchase with no ledger row, or one whose currency cannot be read, carries no code", () => {
    const shown = panelMoney(
      [line("4419023"), line("4419001"), line("4418990")],
      [ledger("4419023", "THB"), ledger("4419001", null)],
      FRIEND,
    );
    expect(shown.codes).toEqual(["THB", "", ""]);
    expect(shown.sumsCode).toBeNull();
    expect(shown.note).toBe(
      "The currency of 2 paid purchases cannot be read, so the sums are not added up.",
    );
    expect(
      panelMoney(
        [line("4419023"), line("4419001")],
        [ledger("4419023", "THB")],
        FRIEND,
      ).note,
    ).toBe(
      "The currency of 1 paid purchase cannot be read, so the sums are not added up.",
    );
  });

  it("a purchase not paid yet with no code does not stop the sums, which add paid bonuses only", () => {
    expect(
      panelMoney(
        [line("4419023"), line("4419050", "pending")],
        [ledger("4419023", "THB")],
        FRIEND,
      ),
    ).toEqual({ codes: ["THB", ""], sumsCode: "THB", note: null });
  });

  it("with no paid purchase yet, the zero sums take the purchases' one code", () => {
    expect(
      panelMoney(
        [line("4419050", "pending")],
        [ledger("4419050", "USD")],
        FRIEND,
      ),
    ).toEqual({ codes: ["USD"], sumsCode: "USD", note: null });
  });

  it("reads only rows where this member is the friend, never the ones they invited", () => {
    // The ledger's search matches either side of a payout.
    const shown = panelMoney(
      [line("4419023")],
      [
        ledger("4419023", "THB"),
        row({
          id: "pay_other",
          conversionId: "4419023",
          friendId: "6520c4e1f7a39b02d58e6c17",
          bonusCurrency: "USD",
        }),
      ],
      FRIEND,
    );
    expect(shown.codes).toEqual(["THB"]);
    expect(shown.sumsCode).toBe("THB");
  });

  it("two rows for one purchase that disagree read as unknown, never one of them", () => {
    for (const second of ["USD", null]) {
      const shown = panelMoney(
        [line("4419023")],
        [ledger("4419023", "THB"), ledger("4419023", second)],
        FRIEND,
      );
      expect(shown.codes).toEqual([""]);
      expect(shown.sumsCode).toBeNull();
    }
  });

  it("when the friend's ledger could not be read, nothing carries a code and nothing adds up", () => {
    expect(panelMoney([line("4419023")], null, FRIEND)).toEqual({
      codes: [""],
      sumsCode: null,
      note: "The currency of each purchase could not be read, so the amounts carry no code and are not added up.",
    });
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

  it("Waiting or voided with nothing in it says so, never 'nothing paid', and offers no way to the program", () => {
    expect(
      emptyState("not_paid", { range: "30D", search: "", reason: "" }),
    ).toEqual({
      title: "No bonus is waiting or voided in the last 30 days",
      clear: null,
      openProgram: false,
    });
    expect(
      emptyState("not_paid", { range: "All", search: "", reason: "" }),
    ).toEqual({
      title: "No bonus is waiting or voided",
      clear: null,
      openProgram: false,
    });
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
      exportedWords(1000, 1032, {
        view: "paid",
        range: "30D",
        reason: "",
        search: "",
      }),
    ).toBe(
      "Exported the first 1,000 of 1,032 rows of paid bonuses, last 30 days. Pick a shorter period for the rest.",
    );
    expect(
      exportedWords(1000, 1200, {
        view: "owed",
        range: "30D",
        reason: "",
        search: "",
      }),
    ).toBe(
      "Exported the first 1,000 of 1,200 rows of bonuses not paid, any reason. Pick one reason at a time for the rest.",
    );
    expect(
      exportedWords(25, 25, {
        view: "not_paid",
        range: "All",
        reason: "",
        search: "",
      }),
    ).toBe("Exported 25 rows of bonuses waiting or voided, all time.");
    expect(
      exportedWords(1, 1, {
        view: "owed",
        range: "7D",
        reason: "stuck",
        search: "",
      }),
    ).toBe("Exported 1 row of bonuses not paid, Retry overdue.");
  });

  it("an export under a search names the search, so it never reads as the whole period", () => {
    const window = { from: "2026-10-04", to: "2026-11-02" };
    expect(
      exportFileName({
        view: "paid",
        period: window,
        reason: "",
        search: "64f2a1c9e3b07d5a1c2e9f40",
      }),
    ).toBe(
      "referral-payouts-paid-2026-10-04-to-2026-11-02-search-64f2a1c9e3b07d5a1c2e9f40.csv",
    );
    expect(
      exportFileName({
        view: "not_paid",
        period: {},
        reason: "",
        search: "4419023",
      }),
    ).toBe("referral-payouts-waiting-or-voided-all-time-search-4419023.csv");
    // A typed term never puts a path or a stray character in the file name.
    expect(
      exportFileName({
        view: "paid",
        period: {},
        reason: "",
        search: "../a b/c",
      }),
    ).toBe("referral-payouts-paid-all-time-search-a-b-c.csv");
    // The owed list takes no search.
    expect(
      exportFileName({
        view: "owed",
        period: window,
        reason: "",
        search: "4419023",
      }),
    ).toBe("referral-unpaid.csv");
    expect(
      exportedWords(2, 2, {
        view: "paid",
        range: "30D",
        reason: "",
        search: "64f2a1c9e3b07d5a1c2e9f40",
      }),
    ).toBe(
      "Exported 2 rows of paid bonuses, last 30 days, matching 64f2a1c9e3b07d5a1c2e9f40.",
    );
    expect(
      exportedWords(1000, 1032, {
        view: "not_paid",
        range: "All",
        reason: "",
        search: "4419023",
      }),
    ).toBe(
      "Exported the first 1,000 of 1,032 rows of bonuses waiting or voided, all time, matching 4419023. Pick a shorter period for the rest.",
    );
    expect(
      exportedWords(1, 1, {
        view: "owed",
        range: "30D",
        reason: "",
        search: "4419023",
      }),
    ).toBe("Exported 1 row of bonuses not paid, any reason.");
  });

  it("names each file for its frame and period, so two exports never share a name", () => {
    const window = { from: "2026-10-04", to: "2026-11-02" };
    expect(
      exportFileName({ view: "paid", period: window, reason: "", search: "" }),
    ).toBe("referral-payouts-paid-2026-10-04-to-2026-11-02.csv");
    expect(
      exportFileName({
        view: "not_paid",
        period: window,
        reason: "",
        search: "",
      }),
    ).toBe("referral-payouts-waiting-or-voided-2026-10-04-to-2026-11-02.csv");
    expect(
      exportFileName({ view: "paid", period: {}, reason: "", search: "" }),
    ).toBe("referral-payouts-paid-all-time.csv");
    // The owed list has no period: it is every bonus owed today.
    expect(
      exportFileName({ view: "owed", period: window, reason: "", search: "" }),
    ).toBe("referral-unpaid.csv");
    expect(
      exportFileName({
        view: "owed",
        period: window,
        reason: "gave_up",
        search: "",
      }),
    ).toBe("referral-unpaid-gave_up.csv");
    expect(
      exportFileName({
        view: "owed",
        period: window,
        reason: "toString",
        search: "",
      }),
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

  it("slotsNote: the receipt's limit is the everyday one, so a bonus period is named", () => {
    expect(slotsNote(10)).toBe(
      "The everyday limit. A bonus period runs on its own.",
    );
    expect(slotsNote(0)).toBeNull();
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

  // #5363: only a 403 loses Try again. A bad request, a missing route and a
  // rate limit can read differently next time (the app keeps its retries for
  // 429), so they are not refusals in either shape.
  it.each([400, 404, 429])(
    "a %i is not a refusal, as an axios error or as the admin client's answer (#5363)",
    (status) => {
      expect(isRefusal({ response: { status } })).toBe(false);
      expect(isRefusal({ status })).toBe(false);
    },
  );
});

describe("refusalWords: what a 403 says (#5363)", () => {
  it("the server's own words, from the admin client's answer or an axios error", () => {
    const body = {
      statusCode: 403,
      message: "This record is outside your assigned markets.",
    };
    expect(refusalWords({ status: 403, data: body })).toBe(
      "This record is outside your assigned markets.",
    );
    expect(refusalWords({ response: { status: 403, data: body } })).toBe(
      "This record is outside your assigned markets.",
    );
  });

  it("a 403 with no words of its own reads the plain no-permission line, never that the server did not answer", () => {
    for (const error of [
      { status: 403, data: "" },
      { status: 403, data: { statusCode: 403, message: "" } },
      { response: { status: 403, data: {} } },
    ]) {
      expect(refusalWords(error)).toBe(
        "You don't have permission to do that. Ask an administrator if you need access.",
      );
    }
  });
});
