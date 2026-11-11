/**
 * Membership, redesign page 26 (#4212): the pure words and request shapes.
 * The tier read comes from the API (snake_case, `_id`) or the admin mock
 * (camelCase, `id`); a fact the read does not carry is null, never 0.
 */
import { describe, expect, it } from "vitest";

import type { UserMembership } from "@/types/adminModules";

import {
  MEMBER_STATUS_OPTIONS,
  autoRenewWords,
  checkTierDraft,
  emptyTierDraft,
  errorCode,
  errorStatus,
  managedByProvider,
  memberFrames,
  memberName,
  memberPeriodLine,
  memberStatusPill,
  membersQuery,
  monthFrames,
  monthStartLabel,
  parseMemberStatus,
  summaryQuery,
  tierCashbackWords,
  tierChanges,
  tierDraftFrom,
  tierPriceWords,
  tierRowsFromApi,
  tierUnchangedWords,
  type TierRow,
} from "./membershipModel";

const PLUS_ID = "64f2a1c9e3b07d5a1c2e9f99";

/** GET /admin/membership/tiers as the API answers: raw documents. */
const API_TIER = {
  _id: PLUS_ID,
  name: "GoGoPass Plus",
  price: 49,
  currency: "THB",
  benefits: ["More cashback on every order"],
  cashback_bonus_percent: 20,
  is_active: true,
  sort_order: 0,
  createdAt: "2026-10-01T00:00:00.000Z",
};

const PLUS_ROW: TierRow = {
  id: PLUS_ID,
  name: "GoGoPass Plus",
  isOn: true,
  gives: ["More cashback on every order"],
  monthlyPrice: 49,
  currency: "THB",
  cashbackPercent: 20,
  members: null,
};

function member(over: Partial<UserMembership> = {}): UserMembership {
  return {
    userId: "64a8d27f1b9c03e5d6a7f812",
    userName: "somchai.j",
    email: "somchai@example.com",
    tierId: PLUS_ID,
    tierName: "GoGoPass Plus",
    // 12:12 UTC is the same calendar day in Bangkok, UTC and Los Angeles; the
    // kit draws an instant in the viewer's own zone (`npm run test:redesign:tz`).
    startDate: "2026-10-14T12:12:00.000Z",
    expiryDate: "2026-11-14T12:12:00.000Z",
    autoRenew: true,
    status: "active",
    ...over,
  };
}

describe("tierRowsFromApi", () => {
  it("reads the API's raw documents, with no member count", () => {
    expect(tierRowsFromApi([API_TIER])).toEqual([PLUS_ROW]);
  });

  it("reads a `{ data }` wrapper and the mock's camelCase rows with their count", () => {
    const rows = tierRowsFromApi({
      data: [
        {
          id: "tier_basic",
          name: "Basic",
          monthlyPrice: 0,
          benefits: [{ icon: "percent", label: "Base cashback" }],
          cashbackRate: 5,
          isActive: false,
          memberCount: 420,
        },
      ],
    });
    expect(rows).toEqual([
      {
        id: "tier_basic",
        name: "Basic",
        isOn: false,
        gives: ["Base cashback"],
        monthlyPrice: 0,
        currency: "THB",
        cashbackPercent: 5,
        members: 420,
      },
    ]);
  });

  it("prefers the API's field over the mock's after a mock write merged both", () => {
    const [row] = tierRowsFromApi([
      { ...API_TIER, monthlyPrice: 149, cashbackRate: 8, isActive: false },
    ]);
    expect(row.monthlyPrice).toBe(49);
    expect(row.cashbackPercent).toBe(20);
    expect(row.isOn).toBe(true);
  });

  it("drops a row with no id, and keeps an unreadable number as null, not 0", () => {
    const rows = tierRowsFromApi([
      { name: "No id" },
      { _id: "t2", name: "Odd", price: "49", cashback_bonus_percent: null },
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0].monthlyPrice).toBeNull();
    expect(rows[0].cashbackPercent).toBeNull();
    expect(rows[0].members).toBeNull();
  });

  it("answers no rows for a body that is not a list", () => {
    expect(tierRowsFromApi(null)).toEqual([]);
    expect(tierRowsFromApi({ message: "x" })).toEqual([]);
  });
});

describe("tier words", () => {
  it("prints the monthly price as money a month", () => {
    expect(tierPriceWords(PLUS_ROW)).toBe("49.00 THB a month");
    expect(tierPriceWords({ ...PLUS_ROW, monthlyPrice: 1290.5 })).toBe(
      "1,290.50 THB a month",
    );
    expect(tierPriceWords({ ...PLUS_ROW, monthlyPrice: null })).toBe("—");
  });

  it("cuts the monthly price to 2 decimals, never rounds it (#3106)", () => {
    // The API's DTO has no decimal limit, so a 3-decimal price can be stored.
    expect(tierPriceWords({ ...PLUS_ROW, monthlyPrice: 49.995 })).toBe(
      "49.99 THB a month",
    );
    expect(tierPriceWords({ ...PLUS_ROW, monthlyPrice: 9.999 })).toBe(
      "9.99 THB a month",
    );
  });

  it("prints the extra cashback with a plus sign", () => {
    expect(tierCashbackWords(20)).toBe("+20%");
    expect(tierCashbackWords(12.5)).toBe("+12.5%");
    expect(tierCashbackWords(null)).toBe("—");
  });
});

describe("checkTierDraft", () => {
  it("starts empty and On for Add a tier", () => {
    expect(emptyTierDraft()).toEqual({
      name: "",
      isOn: true,
      gives: "",
      monthlyPrice: "",
      cashbackPercent: "",
    });
  });

  it("fills the draft from a tier, one benefit a line", () => {
    expect(
      tierDraftFrom({
        ...PLUS_ROW,
        gives: ["More cashback", "Free withdrawals"],
      }),
    ).toEqual({
      name: "GoGoPass Plus",
      isOn: true,
      gives: "More cashback\nFree withdrawals",
      monthlyPrice: "49",
      cashbackPercent: "20",
    });
  });

  it("sends the API's own fields only, trimmed, with THB on a new tier", () => {
    const draft = {
      name: "  GoGoPass Max ",
      isOn: false,
      gives: " More cashback \n\n Free withdrawals ",
      monthlyPrice: "99.50",
      cashbackPercent: "25",
    };
    expect(checkTierDraft(draft, { create: true })).toEqual({
      ok: true,
      body: {
        name: "GoGoPass Max",
        price: 99.5,
        currency: "THB",
        benefits: ["More cashback", "Free withdrawals"],
        cashback_bonus_percent: 25,
        is_active: false,
      },
    });
    const edit = checkTierDraft(draft, { create: false });
    expect(edit.ok && "currency" in edit.body).toBe(false);
  });

  it("refuses a blank name, a price that is not money and a negative cashback", () => {
    expect(
      checkTierDraft(
        {
          name: "  ",
          isOn: true,
          gives: "",
          monthlyPrice: "49.999",
          cashbackPercent: "-1",
        },
        { create: true },
      ),
    ).toEqual({
      ok: false,
      errors: {
        name: "Enter the tier name.",
        monthlyPrice: "Enter a price like 49 or 49.50, or 0 for free.",
        cashbackPercent: "Enter a percent like 20 or 12.5, or 0 for none.",
      },
    });
    const empty = checkTierDraft(
      { ...emptyTierDraft(), name: "Plus" },
      { create: true },
    );
    expect(empty.ok).toBe(false);
    expect(
      checkTierDraft(
        {
          ...emptyTierDraft(),
          name: "Plus",
          monthlyPrice: "abc",
          cashbackPercent: "1e3",
        },
        { create: true },
      ).ok,
    ).toBe(false);
  });

  it("refuses a price or a percent too long to be a number (#5547)", () => {
    const long = "9".repeat(309);
    expect(Number(long)).toBe(Infinity);
    expect(
      checkTierDraft(
        {
          ...emptyTierDraft(),
          name: "Plus",
          monthlyPrice: long,
          cashbackPercent: long,
        },
        { create: true },
      ),
    ).toEqual({
      ok: false,
      errors: {
        monthlyPrice: "Enter a price like 49 or 49.50, or 0 for free.",
        cashbackPercent: "Enter a percent like 20 or 12.5, or 0 for none.",
      },
    });
  });

  it("takes 0 as a price and as a cashback", () => {
    const check = checkTierDraft(
      {
        ...emptyTierDraft(),
        name: "Free",
        monthlyPrice: "0",
        cashbackPercent: "0",
      },
      { create: false },
    );
    expect(check).toEqual({
      ok: true,
      body: {
        name: "Free",
        price: 0,
        benefits: [],
        cashback_bonus_percent: 0,
        is_active: true,
      },
    });
  });
});

describe("tierChanges (#5547)", () => {
  const opened = tierDraftFrom({
    ...PLUS_ROW,
    gives: ["More cashback", "Free withdrawals"],
  });
  function body(over: Partial<Parameters<typeof tierChanges>[1]> = {}) {
    const check = checkTierDraft(opened, { create: false });
    if (!check.ok) throw new Error("the opened draft is valid");
    return { ...check.body, ...over };
  }

  it("is empty when nothing changed, however the values are written", () => {
    expect(tierChanges(opened, body())).toEqual({});
    const rewritten = checkTierDraft(
      {
        ...opened,
        name: "  GoGoPass Plus ",
        monthlyPrice: "49.00",
        cashbackPercent: "20.0",
        gives: " More cashback \n\n Free withdrawals ",
      },
      { create: false },
    );
    if (!rewritten.ok) throw new Error("the rewritten draft is valid");
    expect(tierChanges(opened, rewritten.body)).toEqual({});
  });

  it("names only the fields that changed", () => {
    expect(tierChanges(opened, body({ price: 59 }))).toEqual({ price: 59 });
    expect(tierChanges(opened, body({ name: "Plus 2" }))).toEqual({
      name: "Plus 2",
    });
    expect(tierChanges(opened, body({ cashback_bonus_percent: 12.5 }))).toEqual(
      { cashback_bonus_percent: 12.5 },
    );
    expect(tierChanges(opened, body({ is_active: false }))).toEqual({
      is_active: false,
    });
    expect(
      tierChanges(
        opened,
        body({ benefits: ["Free withdrawals", "More cashback"] }),
      ),
    ).toEqual({ benefits: ["Free withdrawals", "More cashback"] });
  });

  it("sends an amount the pop-up opened without, 0 included", () => {
    const empty = { ...opened, monthlyPrice: "", cashbackPercent: "" };
    expect(tierChanges(empty, body())).toEqual({
      price: 49,
      cashback_bonus_percent: 20,
    });
    expect(
      tierChanges(empty, body({ price: 0, cashback_bonus_percent: 0 })),
    ).toEqual({ price: 0, cashback_bonus_percent: 0 });
  });

  it("says a Save with nothing changed saved nothing", () => {
    expect(tierUnchangedWords("GoGoPass Plus")).toBe(
      "You changed nothing on GoGoPass Plus, so nothing was saved.",
    );
  });

  it("names the tier trimmed, as an Edit compares the name (#5547)", () => {
    expect(tierUnchangedWords(" Basic ")).toBe(
      "You changed nothing on Basic, so nothing was saved.",
    );
  });
});

describe("members", () => {
  it("offers Any status, then the three statuses the API filters by", () => {
    expect(MEMBER_STATUS_OPTIONS).toEqual([
      { value: "", label: "Any status" },
      { value: "active", label: "Active" },
      { value: "cancelled", label: "Cancelled" },
      { value: "expired", label: "Expired" },
    ]);
    expect(parseMemberStatus("expired")).toBe("expired");
    expect(parseMemberStatus("paused")).toBe("");
  });

  it("asks for one page of 25, leaving out an empty search and Any status", () => {
    expect(membersQuery({ search: "  ", status: "", page: 2 })).toEqual({
      page: 2,
      limit: 25,
    });
    expect(
      membersQuery({ search: " somchai ", status: "active", page: 1 }),
    ).toEqual({ page: 1, limit: 25, search: "somchai", status: "active" });
    expect(summaryQuery({ search: " somchai ", status: "active" })).toEqual({
      search: "somchai",
      status: "active",
    });
    expect(summaryQuery({ search: "", status: "" })).toEqual({});
  });

  it("says the status in words", () => {
    expect(memberStatusPill("active")).toEqual({ status: "Active" });
    expect(memberStatusPill("expired")).toEqual({ status: "Expired" });
    expect(memberStatusPill("cancelled")).toEqual({
      label: "Cancelled",
      tone: "neutral",
    });
    expect(memberStatusPill("pending")).toEqual({ status: "Pending" });
    expect(memberStatusPill("mystery")).toEqual({
      label: "Unknown",
      tone: "neutral",
    });
  });

  it("says when the period renews, ends or ended", () => {
    const now = Date.parse("2026-11-02T05:00:00.000Z");
    expect(memberPeriodLine(member(), now)).toBe("Renews 14/11/2026");
    expect(memberPeriodLine(member({ autoRenew: false }), now)).toBe(
      "Ends 14/11/2026",
    );
    expect(
      memberPeriodLine(member({ status: "cancelled", autoRenew: true }), now),
    ).toBe("Ends 14/11/2026");
    expect(
      memberPeriodLine(
        member({ status: "expired", expiryDate: "2026-09-20T12:00:00.000Z" }),
        now,
      ),
    ).toBe("Ended 20/09/2026");
    expect(memberPeriodLine(member({ expiryDate: "" }), now)).toBe("");
    // Active and auto-renewing, but the date has passed (a late sync): never
    // "Renews" a past date.
    expect(
      memberPeriodLine(member({ expiryDate: "2026-10-01T12:00:00.000Z" }), now),
    ).toBe("Ended 01/10/2026");
    expect(autoRenewWords(true)).toBe("Auto-renew on");
    expect(autoRenewWords(false)).toBe("Auto-renew off");
  });

  it("names a member by username (D3), or nothing when there is none", () => {
    expect(memberName(member())).toBe("somchai.j");
    expect(memberName(member({ userName: "  " }))).toBeNull();
  });

  it("knows a membership the billing provider manages, as the API's writes match it", () => {
    // The API changes or cancels only a `source: admin` row or one with none.
    expect(managedByProvider(member())).toBe(false);
    expect(managedByProvider(member({ source: "admin" }))).toBe(false);
    expect(managedByProvider(member({ source: "revenuecat" }))).toBe(true);
  });
});

describe("frames", () => {
  it("starts the month on the first, Bangkok time", () => {
    // 31 Oct 2026 20:00 UTC is 1 Nov 03:00 in Bangkok.
    expect(monthStartLabel("2026-10-31T20:00:00.000Z")).toBe("01/11/2026");
    expect(monthStartLabel("2026-10-31T16:59:00.000Z")).toBe("01/10/2026");
  });

  it("draws Active members and New this month from the stats", () => {
    const frames = memberFrames({ totalActiveMembers: 1284, newThisMonth: 1 });
    expect(frames).toEqual([
      {
        label: "Active members",
        value: "1,284",
        unit: "members",
        sub: "On a paid tier today",
      },
      {
        label: "New this month",
        value: "1",
        unit: "member",
        // The stats count from the server's month start (UTC), not the
        // Bangkok 1st, so the line names no date.
        sub: "Joined this month, still active",
      },
    ]);
  });

  it("draws both stats frames with a dash when the page does not show them", () => {
    expect(memberFrames(null).map((frame) => frame.value)).toEqual(["—", "—"]);
  });

  it("draws Left and Paid this month from the summary, Paid null as Not recorded yet", () => {
    const summary = {
      counts: { left_this_month: 31, paid_this_month: 41 },
      totals: {},
      items: {},
      asOf: "2026-11-02T05:00:00.000Z",
    };
    expect(monthFrames(summary)).toEqual([
      {
        label: "Left this month",
        value: "31",
        unit: "members",
        sub: "Cancelled or expired",
      },
      {
        label: "Paid this month",
        value: "41",
        unit: "members",
        sub: "Charged since 01/11/2026",
      },
    ]);
    const unrecorded = monthFrames({
      ...summary,
      counts: { left_this_month: 0, paid_this_month: null },
    });
    expect(unrecorded[1]).toEqual({
      label: "Paid this month",
      value: "—",
      unit: "",
      sub: "Not recorded yet",
    });
    expect(unrecorded[0].value).toBe("0");
  });

  it("draws both month frames with a dash while the summary has no server", () => {
    expect(monthFrames(null).map((frame) => frame.value)).toEqual(["—", "—"]);
  });
});

describe("errorStatus", () => {
  it("reads the status the admin client rejects with", () => {
    expect(errorStatus({ status: 409, data: { message: "x" } })).toBe(409);
    expect(errorStatus(new Error("network"))).toBeUndefined();
    expect(errorStatus(null)).toBeUndefined();
  });
});

describe("errorCode (#4367 OD1)", () => {
  it("reads the allowlisted code from the body the admin client rejects with", () => {
    expect(
      errorCode({
        status: 409,
        data: { message: "x", code: "MEMBERSHIP_TIER_REVENUECAT_MAPPED" },
      }),
    ).toBe("MEMBERSHIP_TIER_REVENUECAT_MAPPED");
  });

  it("is undefined for a body with no code, a code that is not a string, or no body", () => {
    expect(errorCode({ status: 409, data: { message: "x" } })).toBeUndefined();
    expect(errorCode({ status: 409, data: { code: 409 } })).toBeUndefined();
    expect(errorCode({ status: 409, data: "text" })).toBeUndefined();
    expect(errorCode(new Error("network"))).toBeUndefined();
    expect(errorCode(null)).toBeUndefined();
  });
});
