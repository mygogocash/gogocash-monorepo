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
  billingLines,
  factorBars,
  filterBillingLines,
  membershipCard,
  scoreChart,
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
  email: "somchai@example.com",
  planId: "p-monthly",
  planName: "Monthly plan",
  startDate: "2026-10-01",
  nextBillingDate: "2026-11-01",
  amount: 49,
  paymentMethod: "card",
  status: "active",
  autoRenew: true,
};

const plan = {
  id: "p-monthly",
  name: "Monthly plan",
  billingCycle: "monthly",
  trialDays: 30,
  gracePeriodDays: 3,
  status: "active",
} as SubscriptionPlan;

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
        { label: "Monthly cap", value: "500 THB" },
      ],
      admin: { href: "/membership", label: "Open membership admin →" },
      empty: null,
      nextBilling: "2026-10-31",
    });
  });

  it("subscription > the cycle as its title in info blue, trial and grace from the plan", () => {
    const card = subscriptionCard(subscription, plan);
    expect(card.title).toBe("Monthly");
    expect(card.sub).toBe("Subscription");
    expect(card.frame).toBe("info");
    expect(card.rows[0]).toEqual({
      label: "Period",
      value: "01/10/2026 to 01/11/2026",
    });
    expect(card.rows2).toEqual([
      { label: "Trial", value: "30 days" },
      { label: "Grace period", value: "3 days" },
    ]);
    expect(card.admin.label).toBe("Open subscription admin →");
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

  it("filters > benefit, status, method and a search on benefit or amount", () => {
    // billingLines builds no rows until the billing ledger (#4069) exists, so
    // the filter is tested on its own fixture rows.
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
