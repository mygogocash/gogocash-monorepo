import { describe, expect, it } from "vitest";

import type {
  ReferralInsights,
  ReferralReceipt,
  ReferralReceiptLine,
} from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import { FILED_RANGES } from "../ui/RangeToggle";
import { isRefusal } from "../ui/refusal";
import {
  CLEAR_PERIOD_PAYLOAD,
  PERIOD_HELP,
  REFERRAL_CSV_COLUMNS,
  RULE_HELP,
  SAVE_TIMEOUT_MS,
  SaveNotConfirmedError,
  bonusFacts,
  bonusPaidNotes,
  dismissLabel,
  draftFrom,
  frameTotals,
  hasStoredPeriod,
  lateWords,
  periodBoundaryLine,
  periodChanged,
  periodDraftFrom,
  periodEndsHelp,
  periodErrors,
  periodLines,
  periodPayload,
  periodStartsHelp,
  periodStatus,
  rangeParam,
  referralFacts,
  ruleLines,
  rulesErrors,
  rulesPayload,
  saveRefused,
  toProgramme,
  unconfirmedWords,
  type BonusPeriod,
  type PeriodDraft,
} from "./referralProgramModel";

/** The live admin on 27 Oct 2026 (#4233), as GET /point/admin-referral-programme sends it. */
const LIVE = toProgramme({
  reward: {
    inviter_reward_percent: 10,
    inviter_max_cap: 0,
    inviter_max_conversions: 10,
    friend_purchase_window_days: 90,
    referral_bonus_enabled: false,
    referral_bonus_paused: false,
    // Local time, so the line reads 22/09/2026 · 21:27 on any machine.
    inviter_bonus_started_at: new Date(2026, 8, 22, 21, 27).toISOString(),
    bonus_period_starts_at: null,
    bonus_period_ends_at: null,
    bonus_period_max_conversions: null,
    bonus_period_max_cap: null,
  },
});

function liveDraft() {
  const draft = draftFrom(LIVE);
  if (!draft) throw new Error("the live rules make a draft");
  return draft;
}

describe("referralProgramModel (#4233)", () => {
  it("reads the reward as the server sent it and fills nothing in", () => {
    expect(LIVE).toMatchObject({
      percent: 10,
      maxCap: 0,
      maxConversions: 10,
      windowDays: 90,
      bonusEnabled: false,
      paused: false,
      period: {
        startsAt: null,
        endsAt: null,
        maxConversions: null,
        maxCap: null,
      },
    });
    expect(toProgramme({})).toEqual({
      percent: null,
      maxCap: null,
      maxConversions: null,
      windowDays: null,
      bonusEnabled: null,
      paused: null,
      startedAt: undefined,
      period: {
        startsAt: null,
        endsAt: null,
        maxConversions: null,
        maxCap: null,
      },
      wordingRefused: false,
      updatedAt: null,
    });
    expect(
      toProgramme({ reward: { inviter_bonus_started_at: null } }).startedAt,
    ).toBeNull();
    expect(
      toProgramme({
        reward: {
          inviter_reward_percent: "10",
          referral_bonus_paused: "true",
          bonus_period_starts_at: "not a date",
        },
      }),
    ).toMatchObject({
      percent: null,
      paused: null,
      period: { startsAt: null },
    });
  });

  it("updatedAt > the server's version as sent, and null for anything that is not a date (#5263)", () => {
    expect(
      toProgramme({ updated_at: "2026-11-10T12:00:00.000Z" }).updatedAt,
    ).toBe("2026-11-10T12:00:00.000Z");
    expect(toProgramme({ updated_at: null }).updatedAt).toBeNull();
    expect(toProgramme({ updated_at: "not a date" }).updatedAt).toBeNull();
    expect(toProgramme({ updated_at: 1_794_000_000_000 }).updatedAt).toBeNull();
    expect(toProgramme({}).updatedAt).toBeNull();
  });

  it("wordingRefused > only when the server reports stored card wording that fails today's rules (#5241 review M1)", () => {
    const refused = { field: "cash_lead_en", reason: "Do not quote spend." };
    expect(toProgramme({ errors: [refused] }).wordingRefused).toBe(true);
    expect(toProgramme({ errors: [] }).wordingRefused).toBe(false);
    expect(toProgramme({}).wordingRefused).toBe(false);
    expect(toProgramme({ errors: "not a list" }).wordingRefused).toBe(false);
    expect(LIVE.wordingRefused).toBe(false);
  });

  it("writes board 1A's lines in order: no cap for 0, the start date set by the system", () => {
    expect(ruleLines(LIVE)).toEqual([
      { label: "Share of the friend's cashback", value: "10%" },
      { label: "Conversions that earn", value: "First 10 approved per friend" },
      { label: "Bought within", value: "90 days of signing up" },
      { label: "Most per friend", value: "No cap" },
      { label: "Bonus for new sign-ups", value: "Off" },
      { label: "Friends per inviter", value: "Unlimited" },
      { label: "Start date", value: "22/09/2026 · 21:27, set by the system" },
    ]);
    const other = toProgramme({
      reward: {
        inviter_reward_percent: 12.5,
        inviter_max_cap: 500,
        friend_purchase_window_days: 1,
        referral_bonus_enabled: true,
        inviter_bonus_started_at: null,
      },
    });
    expect(ruleLines(other).map((line) => line.value)).toEqual([
      "12.5%",
      EMPTY_VALUE,
      "1 day of signing up",
      "500.00 THB on each bonus",
      "On",
      "Unlimited",
      "Not started yet, set by the system the first time the bonus is switched on",
    ]);
  });

  it("judges each changed box by the server's own rule, and leaves an untouched box alone", () => {
    const draft = liveDraft();
    expect(draft).toEqual({
      percent: "10",
      maxConversions: "10",
      windowDays: "90",
      maxCap: "0",
      bonus: "off",
    });
    expect(rulesErrors(draft, LIVE)).toEqual({});
    expect(
      rulesErrors(
        {
          ...draft,
          percent: "0",
          maxConversions: "0",
          windowDays: "1.5",
          maxCap: "12.345",
        },
        LIVE,
      ),
    ).toEqual({
      percent: RULE_HELP.percent,
      maxConversions: RULE_HELP.maxConversions,
      windowDays: RULE_HELP.windowDays,
      maxCap: RULE_HELP.maxCap,
    });
    for (const percent of ["100.01", "abc", "-5", "1.234", ""]) {
      expect(rulesErrors({ ...draft, percent }, LIVE).percent).toBe(
        RULE_HELP.percent,
      );
    }
    for (const percent of ["0.5", "15", "100", "12.25"]) {
      expect(rulesErrors({ ...draft, percent }, LIVE).percent).toBeUndefined();
    }
    for (const maxCap of ["-1", "1e3", "12.5.0"]) {
      expect(rulesErrors({ ...draft, maxCap }, LIVE).maxCap).toBe(
        RULE_HELP.maxCap,
      );
    }
    for (const maxCap of ["12.5", "1290.00"]) {
      expect(rulesErrors({ ...draft, maxCap }, LIVE).maxCap).toBeUndefined();
    }
    const zeroRate = toProgramme({
      reward: {
        inviter_reward_percent: 0,
        inviter_max_cap: 0,
        inviter_max_conversions: 10,
        friend_purchase_window_days: 90,
        referral_bonus_enabled: false,
      },
    });
    const zeroDraft = draftFrom(zeroRate);
    if (!zeroDraft) throw new Error("a zero rate still makes a draft");
    expect(rulesErrors(zeroDraft, zeroRate)).toEqual({});
  });

  it("sends only what changed, as numbers and a switch, and the rules save never carries the pause", () => {
    const draft = liveDraft();
    expect(rulesPayload(draft, LIVE)).toBeNull();
    expect(rulesPayload({ ...draft, percent: "15" }, LIVE)).toEqual({
      inviter_reward_percent: 15,
    });
    expect(
      rulesPayload({ ...draft, maxCap: "12.5", bonus: "on" }, LIVE),
    ).toEqual({
      inviter_max_cap: 12.5,
      referral_bonus_enabled: true,
    });
    expect(
      rulesPayload({ ...draft, maxConversions: "5", windowDays: "60" }, LIVE),
    ).toEqual({ inviter_max_conversions: 5, friend_purchase_window_days: 60 });
    expect(rulesPayload({ ...draft, percent: "0" }, LIVE)).toBeNull();
    const everything = rulesPayload(
      {
        percent: "15",
        maxConversions: "5",
        windowDays: "60",
        maxCap: "100",
        bonus: "on",
      },
      LIVE,
    );
    expect(everything).not.toHaveProperty("referral_bonus_paused");
    expect(Object.keys(everything ?? {}).sort()).toEqual([
      "friend_purchase_window_days",
      "inviter_max_cap",
      "inviter_max_conversions",
      "inviter_reward_percent",
      "referral_bonus_enabled",
    ]);
  });

  it("keeps Bonus paid gross and lists what it leaves out, adding nothing to it", () => {
    const insights: ReferralInsights = {
      range: "30d",
      currency: "THB",
      inviters: 1,
      friendsJoined: 1,
      friendsShopped: 0,
      joinToShopPercent: null,
      bonusPaid: 1290,
      bonusPaidOtherCurrencies: [
        { currency: "USD", count: 2, amount: 3.5, takenBackCount: 1 },
        { currency: "VND", count: 1, amount: 25000 },
      ],
      bonusPaidCurrencyUnknown: 1,
      bonusPaidTakenBack: 2,
    };
    const totals = frameTotals(insights);
    expect(
      totals.map((total) => [total.label, total.value, total.unit]),
    ).toEqual([
      ["Inviters", "1", "member"],
      ["Friends joined", "1", "friend"],
      ["Friends who shopped", "0", "friends"],
      ["Bonus paid", "1,290.00", "THB"],
    ]);
    expect(totals[2].sub).toBeUndefined();
    expect(frameTotals({ ...insights, joinToShopPercent: 26.5 })[2].sub).toBe(
      "26.5% of those who joined",
    );
    expect(bonusPaidNotes(insights)).toEqual([
      "2 taken back",
      "Also 3.50 USD · 1 taken back",
      "Also 25,000.00 VND",
      "1 bonus in an unknown currency",
    ]);
    expect(
      bonusPaidNotes({
        ...insights,
        bonusPaidOtherCurrencies: [],
        bonusPaidCurrencyUnknown: 0,
        bonusPaidTakenBack: undefined,
      }),
    ).toEqual([]);
  });

  it("prints one referral's figures as the server sent them, and each bonus's state in words", () => {
    const receipt: ReferralReceipt = {
      inviter: { id: "i1", name: "somchai.j" },
      friend: {
        id: "f1",
        name: "",
        createdAt: new Date(2026, 9, 14, 20, 41).toISOString(),
      },
      maxConversions: 10,
      lines: [],
      totals: { slots: 3, conversions: 4, friendReceived: 428, earned: 1290 },
    };
    // D3 (#3667): the friend has no username, so the user ID line stands alone.
    expect(referralFacts(receipt)).toEqual([
      {
        label: "Friend user ID",
        value: "f1",
        mono: true,
        copy: { text: "f1", label: "Copy friend user ID" },
      },
      { label: "Inviter", value: "somchai.j" },
      {
        label: "Inviter user ID",
        value: "i1",
        mono: true,
        copy: { text: "i1", label: "Copy inviter user ID" },
      },
      { label: "Friend joined", value: "14/10/2026 · 20:41" },
      { label: "Conversions", value: "3 of 10" },
      { label: "Inviter earned", value: "1,290.00 THB" },
      { label: "Friend received", value: "428.00 THB" },
    ]);
    const line = (
      extra: Partial<ReferralReceiptLine>,
    ): ReferralReceiptLine => ({
      conversion_id: "4419023",
      state: "paid",
      paid_at: null,
      friend_received: null,
      percent: 15,
      bonus: 32,
      ...extra,
    });
    const state = (value: ReferralReceiptLine) =>
      bonusFacts(value).find((item) => item.label === "State")?.value;
    expect(state(line({}))).toBe("Paid");
    expect(state(line({ takenBack: "open" }))).toBe("Paid, taken back");
    expect(state(line({ takenBack: "final" }))).toBe(
      "Paid, taken back (final)",
    );
    expect(state(line({ state: "pending", takenBack: "open" }))).toBe(
      "Waiting for partner",
    );
    expect(state(line({ state: "voided" }))).toBe("Voided");
    expect(bonusFacts(line({}))).toEqual([
      {
        label: "Conversion ID",
        value: "4419023",
        mono: true,
        copy: { text: "4419023", label: "Copy conversion ID 4419023" },
      },
      { label: "Bonus", value: "32.00 THB" },
      { label: "State", value: "Paid" },
      { label: "Paid", value: "Not paid yet" },
      { label: "Friend received", value: EMPTY_VALUE },
      { label: "Share", value: "15%" },
    ]);
  });

  it("names each member by username, else lists the user ID line alone; never a placeholder (D3, #3667)", () => {
    const receipt = (inviter: string, friend: string): ReferralReceipt => ({
      inviter: { id: "66f1c2a9e4b07d3a1c5e8f40", name: inviter },
      friend: {
        id: "66f1c2a9e4b07d3a1c5e8f41",
        name: friend,
        createdAt: new Date(2026, 9, 14, 20, 41).toISOString(),
      },
      maxConversions: 10,
      lines: [],
      totals: { slots: 0, conversions: 0, friendReceived: 0, earned: 0 },
    });
    const members = (facts: ReturnType<typeof referralFacts>) =>
      facts.filter((item) => /^(Friend|Inviter)( user ID)?$/.test(item.label));

    expect(members(referralFacts(receipt(" somchai.j ", "mali.t")))).toEqual([
      { label: "Friend", value: "mali.t" },
      {
        label: "Friend user ID",
        value: "66f1c2a9e4b07d3a1c5e8f41",
        mono: true,
        copy: {
          text: "66f1c2a9e4b07d3a1c5e8f41",
          label: "Copy friend user ID",
        },
      },
      { label: "Inviter", value: "somchai.j" },
      {
        label: "Inviter user ID",
        value: "66f1c2a9e4b07d3a1c5e8f40",
        mono: true,
        copy: {
          text: "66f1c2a9e4b07d3a1c5e8f40",
          label: "Copy inviter user ID",
        },
      },
    ]);

    const nameless = referralFacts(receipt("   ", ""));
    expect(members(nameless).map((item) => item.label)).toEqual([
      "Friend user ID",
      "Inviter user ID",
    ]);
    // Each ID once: never also standing in for the name.
    for (const id of ["66f1c2a9e4b07d3a1c5e8f40", "66f1c2a9e4b07d3a1c5e8f41"]) {
      expect(nameless.filter((item) => item.value === id)).toHaveLength(1);
    }
    expect(JSON.stringify(nameless)).not.toMatch(/username|unknown member/i);
  });

  it("names a period's state and lines; half a period is none, and the rate is always the usual one", () => {
    const now = Date.parse("2026-11-02T03:00:00.000Z");
    const period = {
      startsAt: "2026-11-01T00:00:00.000Z",
      endsAt: "2026-11-10T00:00:00.000Z",
      maxConversions: null,
      maxCap: null,
    };
    expect(periodStatus(period, now)).toBe("Running");
    expect(
      periodStatus({ ...period, startsAt: "2026-11-05T00:00:00.000Z" }, now),
    ).toBe("Scheduled");
    expect(
      periodStatus({ ...period, endsAt: "2026-11-01T12:00:00.000Z" }, now),
    ).toBe("Ended");
    expect(periodStatus({ ...period, endsAt: null }, now)).toBeNull();
    expect(
      periodLines(period, 10)
        .map((line) => line.value)
        .slice(1),
    ).toEqual(["The usual limit", "The usual cap", "The usual rate, 10%"]);
    expect(
      periodLines({ ...period, maxConversions: 0, maxCap: 0 }, null)
        .map((line) => line.value)
        .slice(1),
    ).toEqual(["No limit", "No cap", "The usual rate"]);
    expect(
      periodLines({ ...period, maxConversions: 25, maxCap: 500 }, 10)[1].value,
    ).toBe("First 25 approved per friend");
  });

  it("knows a refusal, the API's range words and the classic export columns", () => {
    expect(isRefusal({ status: 403 })).toBe(true);
    expect(isRefusal(Object.assign(new Error("x"), { status: 500 }))).toBe(
      false,
    );
    expect(isRefusal(new Error("x"))).toBe(false);
    expect(isRefusal(null)).toBe(false);
    expect(FILED_RANGES.map(rangeParam)).toEqual(["7d", "30d", "90d", "all"]);
    expect(REFERRAL_CSV_COLUMNS.map((column) => column.header)).toEqual([
      "inviter",
      "inviterId",
      "friend",
      "friendId",
      "createdAt",
      "conversions",
      "earned_THB",
      "pending_THB",
    ]);
  });
});

describe("periodBoundaryLine", () => {
  it("writes a period boundary in Bangkok time on every machine (#5239)", () => {
    expect(periodBoundaryLine("2026-10-31T17:00:00.000Z")).toBe(
      "01/11/2026 · 00:00",
    );
    expect(periodBoundaryLine("2026-11-30T23:59:59.999+07:00")).toBe(
      "30/11/2026 · 23:59",
    );
    expect(periodBoundaryLine(null)).toBe(EMPTY_VALUE);
    expect(periodBoundaryLine("not a date")).toBe(EMPTY_VALUE);
    expect(
      periodLines(
        {
          startsAt: "2026-10-31T17:00:00.000Z",
          endsAt: "2026-11-30T16:59:59.999Z",
          maxConversions: null,
          maxCap: null,
        },
        10,
      )[0],
    ).toEqual({
      label: "When",
      value: "01/11/2026 · 00:00 to 30/11/2026 · 23:59",
    });
  });
});

describe("board 1C, the bonus period form (#5244)", () => {
  /** 1 to 30 Nov: the start in the UTC form, the end as the API answers it since #5239. */
  const STORED: BonusPeriod = {
    startsAt: "2026-10-31T17:00:00.000Z",
    endsAt: "2026-11-30T23:59:59.999+07:00",
    maxConversions: 0,
    maxCap: 500,
  };
  const BLANK: PeriodDraft = {
    starts: "",
    ends: "",
    limit: "usual",
    count: "",
    cap: "",
  };
  const FILLED: PeriodDraft = {
    starts: "2026-11-01",
    ends: "2026-11-30",
    limit: "number",
    count: "25",
    cap: "200.50",
  };

  it("reads a stored period back as the Bangkok days that were typed, on any machine", () => {
    expect(periodDraftFrom(STORED)).toEqual({
      starts: "2026-11-01",
      ends: "2026-11-30",
      limit: "none",
      count: "",
      cap: "500",
    });
    expect(
      periodDraftFrom({ ...STORED, maxConversions: 25, maxCap: null }),
    ).toEqual({
      starts: "2026-11-01",
      ends: "2026-11-30",
      limit: "number",
      count: "25",
      cap: "",
    });
    expect(periodDraftFrom(null)).toEqual(BLANK);
    expect(
      periodDraftFrom({
        startsAt: null,
        endsAt: null,
        maxConversions: null,
        maxCap: null,
      }),
    ).toEqual(BLANK);
  });

  it("refuses, before anything is sent, what the API would refuse", () => {
    expect(periodErrors(FILLED)).toEqual({});
    expect(periodErrors({ ...FILLED, ends: "2026-11-01" })).toEqual({});
    expect(
      periodErrors({ ...FILLED, starts: "2026-11-30", ends: "2026-11-01" }),
    ).toEqual({ ends: PERIOD_HELP.endBeforeStart });
    expect(periodErrors({ ...FILLED, ends: "" })).toEqual({
      ends: PERIOD_HELP.bothDates,
    });
    expect(periodErrors({ ...FILLED, starts: "", ends: "" })).toEqual({
      starts: PERIOD_HELP.bothDates,
      ends: PERIOD_HELP.bothDates,
    });
    expect(periodErrors({ ...FILLED, starts: "2026-02-30" })).toEqual({
      starts: PERIOD_HELP.realDate,
    });
    for (const count of ["", " ", "0", "2.5", "1001", "-1", "1e3"]) {
      expect(periodErrors({ ...FILLED, count })).toEqual({
        count: PERIOD_HELP.count,
      });
    }
    for (const count of ["1", "1000", " 25 "]) {
      expect(periodErrors({ ...FILLED, count })).toEqual({});
    }
    expect(periodErrors({ ...FILLED, limit: "none", count: "" })).toEqual({});
    for (const cap of [
      "12.345",
      "0.001",
      "100000000.01",
      "100000001",
      "-1",
      "1e5",
      "12,5",
      "abc",
    ]) {
      expect(periodErrors({ ...FILLED, cap })).toEqual({
        cap: PERIOD_HELP.cap,
      });
    }
    for (const cap of [
      "",
      "0",
      "0.29",
      "1.13",
      "99999999.99",
      "100000000",
      "100000000.00",
      "0012.50",
    ]) {
      expect(periodErrors({ ...FILLED, cap })).toEqual({});
    }
  });

  it("sends only what changed, both days together as date-only strings, the cap as the number of its checked text, and never the pause", () => {
    const base = periodDraftFrom(STORED);
    expect(periodChanged(base, base)).toBe(false);
    expect(periodPayload(base, base)).toBeNull();
    expect(periodPayload({ ...base, cap: "300" }, base)).toEqual({
      bonus_period_max_cap: 300,
    });
    expect(periodPayload({ ...base, cap: "0.29" }, base)).toEqual({
      bonus_period_max_cap: 0.29,
    });
    expect(periodPayload({ ...base, cap: "" }, base)).toEqual({
      bonus_period_max_cap: null,
    });
    expect(periodPayload({ ...base, ends: "2026-12-15" }, base)).toEqual({
      bonus_period_starts_at: "2026-11-01",
      bonus_period_ends_at: "2026-12-15",
    });
    expect(
      periodPayload({ ...base, limit: "number", count: "25" }, base),
    ).toEqual({ bonus_period_max_conversions: 25 });
    expect(periodPayload({ ...base, limit: "usual" }, base)).toEqual({
      bonus_period_max_conversions: null,
    });
    // Refused before sending: an empty count is never sent as 0, and an end before the start never leaves.
    expect(
      periodPayload({ ...base, limit: "number", count: "" }, base),
    ).toBeNull();
    expect(periodPayload({ ...base, starts: "2026-12-01" }, base)).toBeNull();
    const fresh = periodPayload(FILLED, BLANK);
    expect(fresh).toEqual({
      bonus_period_starts_at: "2026-11-01",
      bonus_period_ends_at: "2026-11-30",
      bonus_period_max_conversions: 25,
      bonus_period_max_cap: 200.5,
    });
    expect(Object.keys(fresh ?? {})).not.toContain("referral_bonus_paused");
    expect(CLEAR_PERIOD_PAYLOAD).toEqual({
      bonus_period_starts_at: null,
      bonus_period_ends_at: null,
      bonus_period_max_conversions: null,
      bonus_period_max_cap: null,
    });
  });

  it("previews each boundary with the page's Bangkok formatter, and knows when the server holds a period", () => {
    expect(periodStartsHelp("2026-11-01")).toBe(
      "From 01/11/2026 · 00:00, Bangkok time.",
    );
    expect(periodEndsHelp("2026-11-30")).toBe(
      "Until 30/11/2026 · 23:59, Bangkok time. The last day counts.",
    );
    expect(periodStartsHelp("")).toBe(PERIOD_HELP.starts);
    expect(periodEndsHelp("")).toBe(PERIOD_HELP.ends);
    expect(hasStoredPeriod(STORED)).toBe(true);
    expect(
      hasStoredPeriod({
        startsAt: null,
        endsAt: null,
        maxConversions: null,
        maxCap: 0,
      }),
    ).toBe(true);
    expect(
      hasStoredPeriod({
        startsAt: null,
        endsAt: null,
        maxConversions: null,
        maxCap: null,
      }),
    ).toBe(false);
  });
});

describe("save outcomes (#5244)", () => {
  it("only a 4xx is a refusal; no answer, a 5xx or the 30 second deadline is not confirmed, in words that never say not saved", () => {
    expect(saveRefused(Object.assign(new Error("x"), { status: 400 }))).toBe(
      true,
    );
    expect(saveRefused({ status: 403 })).toBe(true);
    expect(saveRefused({ status: 499 })).toBe(true);
    expect(saveRefused(Object.assign(new Error("x"), { status: 500 }))).toBe(
      false,
    );
    expect(saveRefused(Object.assign(new Error("x"), { status: 0 }))).toBe(
      false,
    );
    expect(saveRefused(new SaveNotConfirmedError())).toBe(false);
    expect(saveRefused(null)).toBe(false);
    expect(SAVE_TIMEOUT_MS).toBe(30_000);
    expect(new SaveNotConfirmedError().message).toBe(
      "The server did not answer within 30 seconds.",
    );
    const words = unconfirmedWords(
      "Pausing payouts",
      new SaveNotConfirmedError(),
    );
    expect(words).toBe(
      "Pausing payouts is not confirmed. The server did not answer within 30 seconds. It may still have been saved. The cards below show the server's latest answer.",
    );
    expect(words).not.toMatch(/not saved|were not/);
    expect(
      unconfirmedWords(
        "Saving the rules",
        Object.assign(new Error("Internal server error"), { status: 500 }),
      ),
    ).toBe(
      "Saving the rules is not confirmed. Internal server error. It may still have been saved. The cards below show the server's latest answer.",
    );
  });
});

describe("lines that stay (#5244 review R1, R3)", () => {
  it("names a late answer and each line's Dismiss button", () => {
    expect(lateWords("Pausing payouts")).toBe(
      "Pausing payouts was not confirmed, and has now answered. The cards show the server's latest answer.",
    );
    expect(lateWords("Clearing the bonus period")).toBe(
      "Clearing the bonus period was not confirmed, and has now answered. The cards show the server's latest answer.",
    );
    expect(dismissLabel("Saving the rules")).toBe(
      "Dismiss the note on saving the rules",
    );
    expect(dismissLabel("Resuming payouts")).toBe(
      "Dismiss the note on resuming payouts",
    );
  });
});
