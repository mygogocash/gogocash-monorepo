import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type {
  CreditTier,
  MembershipTier,
  Subscription,
  SubscriptionPlan,
  UserMembership,
} from "@/types/adminModules";

import { EMPTY_VALUE } from "../format";
import {
  auditLines,
  billingHistoryLines,
  billingLines,
  factorBars,
  filterBillingLines,
  formatBillingAmount,
  membershipCard,
  scoreChart,
  scoreHistoryQuery,
  historyFromScorePoints,
  subscriptionCard,
  tierStat,
  type BillingLine,
} from "./memberBenefits";

const membership: UserMembership = {
  userId: "u1",
  userName: "Somchai",
  email: "somchai@example.com",
  tierId: "t-plus",
  tierName: "GoGoPass Plus",
  startDate: "2026-10-01",
  expiryDate: "2026-10-31",
  autoRenew: true,
  status: "active",
};

const tier = {
  id: "t-plus",
  name: "GoGoPass Plus",
  monthlyPrice: 49,
  cashbackRate: 2,
  maxCashbackPerMonth: 500,
  isActive: true,
} as MembershipTier;

const subscription: Subscription = {
  id: "s1",
  userId: "u1",
  userName: "Somchai",
  planId: "p-monthly",
  planName: "Monthly plan",
  billingCycle: "monthly",
  amount: 49,
  currency: "THB",
  startDate: "2026-10-01",
  nextBillingDate: "2026-11-01",
  pausedAt: null,
  cancelledAt: null,
  status: "active",
};

const plan: SubscriptionPlan = {
  id: "p-monthly",
  name: "Monthly plan",
  description: "Billed every month",
  price: 49,
  currency: "THB",
  billingCycle: "monthly",
  features: [],
  trialDays: 30,
  status: "active",
  subscriberCount: 1,
};

describe("benefit cards (board 3A, owner, 25 Oct 2026)", () => {
  it("membership > the plan in plus, its period, renewal and the tier's cashback", () => {
    expect(membershipCard(membership, tier)).toEqual({
      title: "GoGoPass Plus",
      sub: "Membership",
      pill: { label: "Active", tone: "positive" },
      frame: "plus",
      rows: [
        { label: "Period", value: "01/10/2026 to 31/10/2026" },
        { label: "Next billing", value: "31/10/2026" },
        { label: "Auto-renew", value: "Yes", info: true },
      ],
      rows2: [
        { label: "Cashback", value: "2%" },
        { label: "Monthly cap", value: "500.00 THB" },
      ],
      admin: { href: "/membership", label: "Open membership admin →" },
      empty: null,
      nextBilling: "2026-10-31",
    });
  });

  it("membership > the monthly cap is money: two decimals, cut, never rounded (#5318 r2 L1)", () => {
    const capOf = (maxCashbackPerMonth: number) =>
      membershipCard(membership, { ...tier, maxCashbackPerMonth }).rows2.find(
        (row) => row.label === "Monthly cap",
      )?.value;
    expect(capOf(1500)).toBe("1,500.00 THB");
    expect(capOf(49.995)).toBe("49.99 THB");
    expect(capOf(1234.5)).toBe("1,234.50 THB");
  });

  it("subscription > the cycle as its title in info blue, the trial from the plan", () => {
    const card = subscriptionCard(subscription, plan);
    expect(card.title).toBe("Monthly");
    expect(card.sub).toBe("Subscription");
    expect(card.frame).toBe("info");
    expect(card.pill).toEqual({ label: "Active", tone: "positive" });
    // No auto-renew and no grace days: the API stores neither (#5286).
    expect(card.rows).toEqual([
      { label: "Period", value: "01/10/2026 to 01/11/2026" },
      { label: "Next billing", value: "01/11/2026" },
    ]);
    expect(card.rows2).toEqual([
      { label: "Trial", value: "30 days (unknown)" },
    ]);
    expect(card.admin.label).toBe("Open subscription admin →");
  });

  it("subscription > the cycle comes from the plan the read carries, not the plan's name (#5286)", () => {
    const card = subscriptionCard(
      { ...subscription, planName: "Cashback Pro", billingCycle: "annual" },
      plan,
    );
    expect(card.title).toBe("Annually");
    expect(card.frame).toBe("violet");
  });

  it("subscription > a status the admin does not know draws no pill (#5286)", () => {
    expect(
      subscriptionCard({ ...subscription, status: null }, plan).pill,
    ).toBeNull();
  });

  it("trial > used or unknown, and a stray status never reads not used (#4069)", () => {
    const trialOf = (status: string) =>
      subscriptionCard(subscription, plan, status).rows2.find(
        (row) => row.label === "Trial",
      )?.value;
    expect(trialOf("used")).toBe("30 days (used)");
    expect(trialOf("unknown")).toBe("30 days (unknown)");
    expect(trialOf("not used")).toBe("30 days (unknown)");
    expect(trialOf("not_used")).toBe("30 days (unknown)");
    expect(trialOf("NOT USED")).toBe("30 days (unknown)");
    for (const status of ["used", "unknown", "not used", "not_used", ""]) {
      expect(trialOf(status) ?? "").not.toMatch(/not used/i);
    }
  });

  it("none > the card's own title and a line saying so", () => {
    expect(membershipCard(null).empty).toBe("No membership.");
    expect(subscriptionCard(null).empty).toBe("No subscription.");
    expect(subscriptionCard(null).pill).toBeNull();
  });
});

describe("billing history", () => {
  it("no billing record > no invented rows, even with a membership and a subscription", () => {
    expect(billingLines(membership, tier, subscription)).toEqual([]);
    expect(billingLines(membership, tier, null)).toEqual([]);
    expect(billingLines(null, undefined, subscription)).toEqual([]);
  });

  it("minor units > 4900 is 49.00 THB, and a half-baht is not rounded away (#4069)", () => {
    expect(formatBillingAmount(4900, "THB")).toBe("49.00 THB");
    expect(formatBillingAmount(4950, "thb")).toBe("49.50 THB");
    expect(formatBillingAmount(1, "THB")).toBe("0.01 THB");
    expect(formatBillingAmount(-4900, "THB")).toBe("-49.00 THB");
    expect(formatBillingAmount(123_456_789, "THB")).toBe("1,234,567.89 THB");
    expect(formatBillingAmount(0, "THB")).toBe("0.00 THB");
    expect(formatBillingAmount(null, "THB")).toBe(EMPTY_VALUE);
    expect(formatBillingAmount(49.5, "THB")).toBe(EMPTY_VALUE);
    expect(formatBillingAmount(4900, null)).toBe(EMPTY_VALUE);
    expect(formatBillingAmount(4900, "TH")).toBe(EMPTY_VALUE);
    expect(formatBillingAmount(1200, "JPY")).toBe("1,200.00 JPY");
    expect(formatBillingAmount(25000, "VND")).toBe("25,000.00 VND");
    expect(formatBillingAmount(1234, "KWD")).toBe(EMPTY_VALUE);
    expect(formatBillingAmount(-1200, "JPY")).toBe("-1,200.00 JPY");
  });

  it("currency scale matches the ledger, including a currency added later (#4069)", () => {
    const source = readFileSync(
      resolve(
        dirname(fileURLToPath(import.meta.url)),
        "../../../../../apps/api/src/customer-billing/gogopass-billing-ledger.money.ts",
      ),
      "utf8",
    );
    const codes = (name: string) => {
      const block = source.match(
        new RegExp(`const ${name} = new Set\\(\\[([\\s\\S]*?)\\]\\);`),
      );
      expect(
        block,
        `${name} not found in the ledger money module`,
      ).toBeTruthy();
      return [...block![1].matchAll(/'([A-Z]{3})'/g)].map((match) => match[1]);
    };
    for (const code of codes("ZERO_DECIMAL_CURRENCIES")) {
      expect(formatBillingAmount(1200, code)).toBe(`1,200.00 ${code}`);
      expect(formatBillingAmount(1200, code)).not.toBe(`12.00 ${code}`);
    }
    for (const code of codes("THREE_DECIMAL_CURRENCIES")) {
      expect(formatBillingAmount(1234, code)).toBe(EMPTY_VALUE);
      expect(formatBillingAmount(1234, code)).not.toContain("12.34");
      expect(formatBillingAmount(1234, code)).not.toContain("1.23");
    }
  });

  it("anonymized member and another member's row show nothing (#4069)", () => {
    const row = {
      id: "row-1",
      event_type: "renewal",
      occurred_at: "2026-10-15T12:00:00.000Z",
      product_id: "gogopass_plus_monthly",
      store: "play_store",
      environment: "production",
      price_minor: 4900,
      currency: "THB",
    };
    expect(
      billingHistoryLines([row], { userId: "u1", anonymized: true }),
    ).toEqual([]);
    expect(
      billingHistoryLines(
        [{ ...row, user_id: "someone-else", price_minor: 8800 }],
        {
          userId: "u1",
          anonymized: false,
        },
      ),
    ).toEqual([]);
    expect(
      billingHistoryLines(
        [
          {
            ...row,
            id: "camel",
            userId: "someone-else",
            price_minor: 8800,
            product_id: "other_member_plan",
          },
        ],
        { userId: "u1", anonymized: false },
      ),
    ).toEqual([]);
    const kept = billingHistoryLines(
      [row, { ...row, id: "row-2", user_id: "u1", price_minor: 100 }],
      { userId: "u1", anonymized: false },
    );
    expect(kept.map((line) => line.amount)).toEqual(["49.00 THB", "1.00 THB"]);
    expect(kept.every((line) => !("user_id" in line))).toBe(true);
  });

  it("filters > benefit, status, method and a search on benefit or amount", () => {
    // billingLines never builds rows from membership dates (#4069), so the
    // filter is tested on its own fixture rows.
    const lines: BillingLine[] = [
      {
        id: "0",
        date: "01/11/2026",
        benefit: "Monthly Sub",
        benefitTone: "info",
        amount: "49.00 THB",
        method: "Card",
        status: "Scheduled",
        statusTone: "info",
      },
      {
        id: "1",
        date: "31/10/2026",
        benefit: "GoGoPass Plus",
        benefitTone: "plus",
        amount: "49.00 THB",
        method: "PromptPay",
        status: "Scheduled",
        statusTone: "info",
      },
      {
        id: "2",
        date: "01/10/2026",
        benefit: "GoGoPass Plus",
        benefitTone: "plus",
        amount: "49.00 THB",
        method: "Wallet",
        status: "Paid",
        statusTone: "positive",
      },
      {
        id: "3",
        date: "01/10/2026",
        benefit: "Monthly Sub",
        benefitTone: "info",
        amount: "49.00 THB",
        method: "Card",
        status: "Paid",
        statusTone: "positive",
      },
    ];
    const all = { benefit: "", status: "", method: "", search: "" };
    expect(
      filterBillingLines(lines, { ...all, benefit: "GoGoPass Plus" }),
    ).toHaveLength(2);
    expect(filterBillingLines(lines, { ...all, status: "Paid" })).toHaveLength(
      2,
    );
    expect(filterBillingLines(lines, { ...all, method: "Card" })).toHaveLength(
      2,
    );
    expect(
      filterBillingLines(lines, { ...all, search: "monthly" }),
    ).toHaveLength(2);
    expect(filterBillingLines(lines, { ...all, search: "49.00" })).toHaveLength(
      4,
    );
  });
});

describe("score history chart", () => {
  const history = [
    { date: "2026-05-01", score: 652 },
    { date: "2026-06-01", score: 665 },
    { date: "2026-07-01", score: 671 },
    { date: "2026-08-01", score: 700 },
    { date: "2026-09-01", score: 704 },
    { date: "2026-10-01", score: 712 },
  ];

  it("6M > the board's 600 by 180 drawing: 50-point lines, month names under it", () => {
    const chart = scoreChart(history, "6M");
    expect(chart?.yLabels).toEqual(["750", "700", "650", "600"]);
    expect(chart?.xLabels).toEqual(["May", "Jun", "Jul", "Aug", "Sep", "Oct"]);
    expect(chart?.note).toBe("Last 6 months");
    expect(chart?.label).toBe("Credit score, last 6 months: from 652 to 712");
    expect(chart?.linePath.startsWith("M8.0 ")).toBe(true);
    expect(chart?.gridPath).toBe(
      "M0 10.0H600M0 63.3H600M0 116.7H600M0 170.0H600",
    );
  });

  it("3M > only the newest three months", () => {
    expect(scoreChart(history, "3M")?.xLabels).toEqual(["Aug", "Sep", "Oct"]);
  });

  it("fewer than two points > no chart", () => {
    expect(scoreChart(history.slice(0, 1), "6M")).toBeNull();
    expect(scoreChart([], "All")).toBeNull();
  });

  it("alreadyRanged > draws every point the history API returned", () => {
    const chart = scoreChart(history.slice(0, 3), "6M", {
      alreadyRanged: true,
    });
    expect(chart?.xLabels).toEqual(["May", "Jun", "Jul"]);
    expect(chart?.note).toBe("Last 6 months");
  });
});

describe("score history query (#3480)", () => {
  it("3M / 6M / 1Y send from and to; All leaves from out", () => {
    const now = new Date("2026-11-01T12:00:00.000Z");
    expect(scoreHistoryQuery("3M", now)).toEqual({
      from: "2026-09",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("6M", now)).toEqual({
      from: "2026-06",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("1Y", now)).toEqual({
      from: "2025-12",
      to: "2026-11",
    });
    expect(scoreHistoryQuery("All", now)).toEqual({});
  });

  it("maps API points to chart rows dated on the first of the month", () => {
    expect(
      historyFromScorePoints([
        { month: "2026-04", score: 310 },
        { month: "2026-05", score: 355 },
      ]),
    ).toEqual([
      { date: "2026-04-01", score: 310 },
      { date: "2026-05-01", score: 355 },
    ]);
  });
});

describe("factors, tier and audit", () => {
  it("factors > the weight, the points, and the bar against the biggest", () => {
    expect(
      factorBars([
        { name: "Transactions", weight: 0.5, contribution: 420 },
        { name: "Referrals", weight: 0.3, contribution: 172 },
      ]),
    ).toEqual([
      { name: "Transactions", meta: "weight 50% · +420 pts", pct: "100%" },
      { name: "Referrals", meta: "weight 30% · +172 pts", pct: "41%" },
    ]);
  });

  it("tier > its name and the band it covers", () => {
    expect(
      tierStat("gold", {
        transactionWeight: 0.5,
        referralWeight: 0.3,
        membershipWeight: 0.2,
        tiers: [{ name: "gold", min: 501, max: 800 }],
      }),
    ).toEqual({ value: "Gold", sub: "Gold is 501 to 800" });
    expect(tierStat("silver", undefined)).toEqual({
      value: "Silver",
      sub: "Silver is 201 to 500",
    });
  });

  it("audit > the date over the time, the change, the reason in words", () => {
    expect(
      auditLines([
        {
          adminId: "nok.s",
          fromScore: 690,
          toScore: 700,
          reason: "goodwill",
          timestamp: new Date(2026, 7, 2, 14, 10).toISOString(),
        },
      ]),
    ).toEqual([
      {
        id: "0",
        date: "02/08/2026",
        time: "14:10",
        change: "690 → 700",
        reason: "Goodwill",
        by: "nok.s",
      },
    ]);
  });

  it("audit > who made the change and their role, as the board draws it (#4070)", () => {
    const entry = {
      adminId: "admin-7",
      adminLabel: "nok.s",
      adminRole: "approver",
      fromScore: 690,
      toScore: 700,
      reason: "goodwill",
      timestamp: new Date(2026, 7, 2, 14, 10).toISOString(),
    };
    expect(auditLines([entry])[0]?.by).toBe("nok.s · Approver");
    expect(auditLines([{ ...entry, adminRole: "super_admin" }])[0]?.by).toBe(
      "nok.s · Super admin",
    );
  });

  it("audit > an older row keeps its stored admin id; a row no admin made shows the empty value (#4070)", () => {
    const entry = {
      adminId: "admin-7",
      fromScore: 690,
      toScore: 700,
      reason: "goodwill",
      timestamp: new Date(2026, 7, 2, 14, 10).toISOString(),
    };
    expect(auditLines([entry])[0]?.by).toBe("admin-7");
    expect(
      auditLines([
        {
          ...entry,
          adminId: "",
          adminLabel: "",
          adminRole: "",
          reason: "auto_recompute_on_read",
        },
      ])[0]?.by,
    ).toBe(EMPTY_VALUE);
  });

  it("audit > the stored admin id goes under the name, because an admin can rename (#4070)", () => {
    const entry = {
      adminId: "admin-7",
      adminLabel: "nok.s",
      adminRole: "approver",
      fromScore: 690,
      toScore: 700,
      reason: "goodwill",
      timestamp: new Date(2026, 7, 2, 14, 10).toISOString(),
    };
    expect(auditLines([entry])[0]).toMatchObject({
      by: "nok.s · Approver",
      byId: "admin-7",
    });
    // An older row already shows its id as the name, so no second copy.
    expect(
      auditLines([{ ...entry, adminLabel: "", adminRole: "" }])[0]?.byId,
    ).toBeUndefined();
  });

  it("tier > a stored tier outside the four bands shows its name with no band (#4070)", () => {
    expect(tierStat("none" as CreditTier, undefined)).toEqual({
      value: "None",
      sub: "",
    });
  });
});
