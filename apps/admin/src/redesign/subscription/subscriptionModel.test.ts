import { describe, expect, it } from "vitest";

import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import {
  DETAIL_PAID,
  FIXTURE_PLANS,
  FIXTURE_STATS,
  PLAN_INACTIVE,
  PLAN_MONTHLY,
  PLAN_YEARLY,
  SUB_ACTIVE,
  SUB_CANCELLED,
  SUB_EXPIRED,
  SUB_PAUSED,
} from "./subscriptionFixtures";
import {
  BILLING_OPTIONS,
  FREE_TRIAL_NOT_AVAILABLE,
  PLAN_FILTER_ALL,
  PLAN_STATUS_OPTIONS,
  STATUS_FILTER_OPTIONS,
  billingOptionsFor,
  canCancelSubscription,
  cycleWords,
  daysWords,
  memberWords,
  nextPaymentItem,
  panelRowOf,
  panelSubLine,
  paymentHistory,
  planCurrency,
  planLine,
  rowCurrency,
  subscribersLine,
  parseStatusFilter,
  newPlanBody,
  paymentLine,
  planChanges,
  planDraftChanged,
  planDraftFrom,
  planDraftProblems,
  planFilterOptions,
  planNameWords,
  planStatusPill,
  priceWords,
  startedSubLine,
  subscriptionFrames,
  subscriptionStatusPill,
  subscriptionStatusWords,
  subscriptionsQuery,
} from "./subscriptionModel";

/** A row as the typed client maps it when the read carries next to nothing. */
const BARE_ROW: Subscription = {
  id: "",
  userId: "",
  userName: "",
  planId: "",
  planName: "",
  billingCycle: null,
  amount: null,
  currency: "THB",
  startDate: "",
  nextBillingDate: "",
  pausedAt: null,
  cancelledAt: null,
  status: null,
};

describe("status words (decision 2, 27 Oct; #5286)", () => {
  it("names the four statuses the API stores", () => {
    expect(subscriptionStatusWords("active")).toBe("Active");
    expect(subscriptionStatusWords("paused")).toBe("Paused");
    expect(subscriptionStatusWords("cancelled")).toBe("Cancelled");
    expect(subscriptionStatusWords("expired")).toBe("Expired");
  });

  it("draws the kit pill for each status", () => {
    expect(subscriptionStatusPill("active")).toEqual({ status: "Active" });
    expect(subscriptionStatusPill("paused")).toEqual({ status: "Paused" });
    expect(subscriptionStatusPill("cancelled")).toEqual({
      label: "Cancelled",
      tone: "danger",
    });
    expect(subscriptionStatusPill("expired")).toEqual({ status: "Expired" });
  });

  it("draws a status it does not know as the empty value, neutral", () => {
    expect(subscriptionStatusPill(null)).toEqual({
      label: "—",
      tone: "neutral",
    });
    expect(subscriptionStatusWords("on_hold")).toBe("On hold");
    expect(subscriptionStatusWords("")).toBe("—");
  });

  it("offers Any status, then only active, paused, cancelled and expired (#5286)", () => {
    expect(STATUS_FILTER_OPTIONS).toEqual([
      { value: "", label: "Any status" },
      { value: "active", label: "Active" },
      { value: "paused", label: "Paused" },
      { value: "cancelled", label: "Cancelled" },
      { value: "expired", label: "Expired" },
    ]);
    expect(
      STATUS_FILTER_OPTIONS.map((option) => option.label).join(" "),
    ).not.toMatch(/trial|payment failed|past due/i);
    expect(parseStatusFilter("expired")).toBe("expired");
    expect(parseStatusFilter("past_due")).toBe("");
    expect(parseStatusFilter("trialing")).toBe("");
  });
});

describe("frames", () => {
  it("draws the three frames with the free-trial line Not available (R116)", () => {
    const frames = subscriptionFrames(FIXTURE_STATS);
    expect(frames.map((frame) => frame.label)).toEqual([
      "Active subscriptions",
      "Cancelled",
      "Value of active plans",
    ]);
    expect(frames[0]).toMatchObject({
      value: "842",
      unit: "members",
      foot: FREE_TRIAL_NOT_AVAILABLE,
    });
    expect(FREE_TRIAL_NOT_AVAILABLE).toBe("On a free trial: Not available");
    expect(frames[1]).toMatchObject({
      value: "210",
      unit: "members",
      foot: "Since the plans started",
    });
    expect(frames[2]).toMatchObject({
      value: "66,518.00",
      unit: "THB",
      foot: "Each active plan at its price",
    });
  });

  it("says member for one, and never guesses a free-trial count", () => {
    const frames = subscriptionFrames({
      totalSubscriptions: 1,
      activeSubscriptions: 1,
      cancelledSubscriptions: 1,
      activePlanValue: 0,
    });
    expect(frames[0].unit).toBe("member");
    expect(frames[1].unit).toBe("member");
    expect(frames[2].value).toBe("0.00");
    expect(String(frames[0].foot)).not.toMatch(/\d/);
  });
});

describe("plans", () => {
  it("prints the price with its cycle", () => {
    expect(priceWords(PLAN_MONTHLY)).toBe("79.00 THB a month");
    expect(priceWords(PLAN_YEARLY)).toBe("790.00 THB a year");
    expect(priceWords(PLAN_INACTIVE)).toBe("199.50 THB every 3 months");
  });

  it("names the cycle in running text", () => {
    expect(cycleWords("monthly")).toBe("every month");
    expect(cycleWords("quarterly")).toBe("every 3 months");
    expect(cycleWords("annual")).toBe("every year");
    expect(cycleWords(null)).toBe("—");
  });

  it("counts days in words", () => {
    expect(daysWords(7)).toBe("7 days");
    expect(daysWords(1)).toBe("1 day");
    expect(daysWords(0)).toBe("None");
  });

  it("pills a plan Active or Inactive, from is_active (#5286)", () => {
    expect(planStatusPill("active")).toEqual({ status: "Active" });
    expect(planStatusPill("inactive")).toEqual({ status: "Inactive" });
  });

  it("lists the plans by name for the Plan filter, valued by ID (#5286)", () => {
    expect(planFilterOptions(FIXTURE_PLANS)).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
      { value: PLAN_MONTHLY.id, label: "Monthly plan" },
      { value: PLAN_YEARLY.id, label: "Yearly plan" },
    ]);
    // Two plans on one cycle are still two plans.
    expect(
      planFilterOptions([
        PLAN_MONTHLY,
        { ...PLAN_MONTHLY, id: "p2", name: "Pro" },
      ]),
    ).toHaveLength(3);
    // A plan with no ID has nothing to filter by.
    expect(planFilterOptions([{ ...PLAN_MONTHLY, id: "" }])).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
    ]);
    expect(planFilterOptions([])).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
    ]);
  });
});

describe("the subscriptions list", () => {
  it("sends only the filters that are set, the plan as planId (#5286)", () => {
    expect(
      subscriptionsQuery({ page: 1, search: "", status: "", planId: "" }),
    ).toEqual({ page: 1, limit: 10 });
    expect(
      subscriptionsQuery({
        page: 3,
        search: "pim",
        status: "paused",
        planId: PLAN_YEARLY.id,
      }),
    ).toEqual({
      page: 3,
      limit: 10,
      search: "pim",
      status: "paused",
      planId: PLAN_YEARLY.id,
    });
  });

  it("writes the second line of Started for each status (#5286)", () => {
    // No auto-renew is stored: an active row claims neither Renews nor Ends.
    expect(startedSubLine(SUB_ACTIVE)).toBeNull();
    expect(startedSubLine(SUB_PAUSED)).toBe("Paused 15/08/2026");
    expect(startedSubLine(SUB_CANCELLED)).toBe("Ends 01/11/2026");
    expect(startedSubLine(SUB_EXPIRED)).toBe("Ended 14/10/2026");
    // A paused row with no paused date, or a row with no readable end.
    expect(startedSubLine({ ...SUB_PAUSED, pausedAt: null })).toBeNull();
    expect(
      startedSubLine({ ...SUB_CANCELLED, nextBillingDate: "" }),
    ).toBeNull();
    expect(startedSubLine(BARE_ROW)).toBeNull();
  });

  it("names a member by username, else the user ID (D3)", () => {
    expect(memberWords(SUB_ACTIVE)).toBe("nattaya.s");
    expect(memberWords(SUB_PAUSED)).toBe(SUB_PAUSED.userId);
    expect(memberWords({ ...SUB_ACTIVE, userName: "  " })).toBe(
      SUB_ACTIVE.userId,
    );
    expect(memberWords(BARE_ROW)).toBe("Unknown member");
  });

  it("names a plan it cannot read in words, never undefined", () => {
    expect(planNameWords(SUB_ACTIVE)).toBe("Yearly plan");
    expect(planNameWords(BARE_ROW)).toBe("Unknown plan");
  });
});

describe("payments", () => {
  it("prints a payment as amount and what happened", () => {
    expect(
      paymentLine({ date: "2026-10-02", amount: 79, status: "failed" }),
    ).toBe("79.00 THB · declined");
    expect(
      paymentLine({ date: "2026-09-02", amount: 0, status: "trial" }),
    ).toBe("0.00 THB · free trial");
    expect(
      paymentLine({ date: "2026-09-02", amount: 0, status: "trialing" }),
    ).toBe("0.00 THB · free trial");
    expect(
      paymentLine({ date: "2026-09-02", amount: 79, status: "paid" }),
    ).toBe("79.00 THB · paid");
    expect(
      paymentLine({ date: "2026-09-02", amount: 79, status: "refund_pending" }),
    ).toBe("79.00 THB · refund pending");
  });

  it("reads the payments only when the read carries them (review r2 M2)", () => {
    expect(paymentHistory(DETAIL_PAID)).toBe(DETAIL_PAID.billingHistory);
    expect(paymentHistory({ ...SUB_ACTIVE, billingHistory: [] })).toEqual([]);
    // The Nest API serves no payment history (#5286): no history, never "none".
    expect(paymentHistory(SUB_ACTIVE)).toBeNull();
    expect(paymentHistory({ billingHistory: "none" })).toBeNull();
    expect(paymentHistory(undefined)).toBeNull();
    expect(paymentHistory(null)).toBeNull();
  });
});

describe("the subscriber panel (board 1C)", () => {
  it("writes the line under the name as plan and status, in words", () => {
    expect(panelSubLine(SUB_PAUSED)).toBe("Monthly plan · paused");
    expect(panelSubLine(SUB_EXPIRED)).toBe("Monthly plan · expired");
    expect(panelSubLine(BARE_ROW)).toBe("Unknown plan · —");
  });

  it("names the plan with the cycle the row carries, else the plan list's", () => {
    expect(planLine(SUB_ACTIVE, [])).toBe("Yearly plan · every year");
    expect(
      planLine({ ...SUB_EXPIRED, billingCycle: null }, FIXTURE_PLANS),
    ).toBe("Monthly plan · every month");
    expect(planLine({ ...SUB_EXPIRED, billingCycle: null }, [])).toBe(
      "Monthly plan",
    );
    // A row with no plan ID never matches a plan with no ID.
    expect(planLine(BARE_ROW, [{ ...PLAN_MONTHLY, id: "" }])).toBe(
      "Unknown plan",
    );
  });

  it("claims no next payment the server cannot vouch for (#5286)", () => {
    // No auto-renew is stored: neither a payment nor an end.
    expect(nextPaymentItem(SUB_ACTIVE)).toEqual({
      label: "Next payment",
      value: null,
    });
    expect(nextPaymentItem(SUB_PAUSED)).toEqual({
      label: "Next payment",
      value: "Not while paused",
    });
    expect(nextPaymentItem(SUB_CANCELLED)).toEqual({
      label: "Ends",
      value: "01/11/2026",
    });
    expect(nextPaymentItem(SUB_EXPIRED)).toEqual({
      label: "Ends",
      value: "14/10/2026",
    });
    expect(nextPaymentItem(BARE_ROW)).toEqual({ label: "Ends", value: "—" });
  });

  it("offers Cancel only for an active or paused subscription with an ID", () => {
    expect(canCancelSubscription(SUB_ACTIVE)).toBe(true);
    expect(canCancelSubscription(SUB_PAUSED)).toBe(true);
    expect(canCancelSubscription(SUB_CANCELLED)).toBe(false);
    expect(canCancelSubscription(SUB_EXPIRED)).toBe(false);
    expect(canCancelSubscription({ ...SUB_ACTIVE, status: null })).toBe(false);
    // No ID: the action would go to /subscriptions/undefined.
    expect(canCancelSubscription({ ...SUB_ACTIVE, id: "" })).toBe(false);
  });

  it("keeps a cancel the server confirmed over a list read from before it (review r2 M1)", () => {
    const cancelledNow: Subscription = { ...SUB_PAUSED, status: "cancelled" };
    // The list read again still holds the row as it was: the cancel wins.
    expect(panelRowOf(cancelledNow, [SUB_ACTIVE, SUB_PAUSED])).toBe(
      cancelledNow,
    );
    // A filter hides the row now: the panel keeps it, cancelled.
    expect(panelRowOf(cancelledNow, [SUB_ACTIVE])).toBe(cancelledNow);
    // The list read after the cancel: the panel follows it.
    const listed = { ...cancelledNow, cancelledAt: "2026-11-04T01:00:00.000Z" };
    expect(panelRowOf(cancelledNow, [listed])).toBe(listed);
    // Otherwise the panel follows the list.
    const renamed = { ...SUB_PAUSED, userName: "anan.k" };
    expect(panelRowOf(SUB_PAUSED, [renamed])).toBe(renamed);
    expect(panelRowOf(null, [SUB_PAUSED])).toBeNull();
  });

  it("keeps a row with no ID itself, never another row with no ID", () => {
    const other = { ...BARE_ROW, userName: "someone" };
    expect(panelRowOf(BARE_ROW, [other, BARE_ROW])).toBe(BARE_ROW);
  });

  it("counts a plan's subscribers in the pop-up's line", () => {
    expect(subscribersLine(842)).toBe("842 active subscribers.");
    expect(subscribersLine(1)).toBe("1 active subscriber.");
    expect(subscribersLine(0)).toBe("No active subscribers.");
    // No count in the read: no line, never "NaN".
    expect(subscribersLine(null)).toBeNull();
  });
});

describe("the plan pop-up", () => {
  it("offers Active or Inactive only: no Draft or Archived (#5286)", () => {
    expect(PLAN_STATUS_OPTIONS).toEqual([
      { value: "active", label: "Active" },
      { value: "inactive", label: "Inactive" },
    ]);
  });

  it("offers the three billing cycles", () => {
    expect(BILLING_OPTIONS.map((option) => option.label)).toEqual([
      "Every month",
      "Every 3 months",
      "Every year",
    ]);
  });

  it("opens Billing on Pick a cycle for a cycle it does not know (review r2 L3)", () => {
    expect(billingOptionsFor("")).toEqual([
      { value: "", label: "Pick a cycle", disabled: true },
      ...BILLING_OPTIONS,
    ]);
    expect(billingOptionsFor("monthly")).toBe(BILLING_OPTIONS);
    expect(
      planDraftFrom({ ...PLAN_MONTHLY, billingCycle: null }).billingCycle,
    ).toBe("");
  });

  it("opens empty and Inactive for Add a plan", () => {
    expect(planDraftFrom(null)).toEqual({
      name: "",
      description: "",
      status: "inactive",
      billingCycle: "monthly",
      price: "",
      trialDays: "0",
    });
  });

  it("opens a plan's own values for Edit, with no grace days", () => {
    expect(planDraftFrom(PLAN_INACTIVE)).toEqual({
      name: "Quarter plan",
      description: "Billed every three months.",
      status: "inactive",
      billingCycle: "quarterly",
      price: "199.50",
      trialDays: "0",
    });
    expect(planDraftFrom({ ...PLAN_MONTHLY, price: null }).price).toBe("");
  });

  it("sees a change, and no change after typing the same value", () => {
    const original = planDraftFrom(PLAN_MONTHLY);
    expect(planDraftChanged(original, original)).toBe(false);
    expect(
      planDraftChanged({ ...original, name: "Monthly plan 2" }, original),
    ).toBe(true);
    expect(planDraftChanged({ ...original, price: "79" }, original)).toBe(
      false,
    );
    expect(planDraftChanged({ ...original, price: "79.5" }, original)).toBe(
      true,
    );
    expect(
      planDraftChanged({ ...original, status: "inactive" }, original),
    ).toBe(true);
    expect(
      planDraftChanged({ ...original, description: "New words" }, original),
    ).toBe(true);
  });

  it("asks for a name, a description and numbers it can save", () => {
    expect(planDraftProblems(planDraftFrom(PLAN_MONTHLY))).toEqual({});
    expect(
      planDraftProblems({
        name: "  ",
        description: " ",
        status: "inactive",
        billingCycle: "monthly",
        price: "",
        trialDays: "-1",
      }),
    ).toEqual({
      name: "Give the plan a name.",
      description: "Say in a few words what the plan gives.",
      price: "A price in THB, 0 or more, up to 2 decimals, no commas.",
      trialDays: "Whole days, 0 or more.",
    });
    expect(
      planDraftProblems({ ...planDraftFrom(PLAN_MONTHLY), price: "1,290" }),
    ).toHaveProperty("price");
    expect(
      planDraftProblems({ ...planDraftFrom(PLAN_MONTHLY), price: "79.999" }),
    ).toHaveProperty("price");
    expect(
      planDraftProblems({ ...planDraftFrom(PLAN_MONTHLY), price: "0" }),
    ).toEqual({});
  });

  it("builds a new plan's body from the create DTO's fields alone (#5286)", () => {
    expect(
      newPlanBody({
        name: " Weekly ",
        description: " Every week ",
        status: "active",
        billingCycle: "quarterly",
        price: "49.50",
        trialDays: "3",
      }),
    ).toEqual({
      name: "Weekly",
      description: "Every week",
      billingCycle: "quarterly",
      price: 49.5,
      trialDays: 3,
      status: "active",
    });
  });

  it("sends only what changed on an edit (review M2)", () => {
    const original = planDraftFrom(PLAN_MONTHLY);
    expect(
      planChanges({ ...original, price: "89", status: "inactive" }, original),
    ).toEqual({ price: 89, status: "inactive" });
    expect(
      planChanges(
        {
          ...original,
          name: " Monthly plus ",
          description: " Cashback, plus quests ",
          billingCycle: "quarterly",
          trialDays: "14",
        },
        original,
      ),
    ).toEqual({
      name: "Monthly plus",
      description: "Cashback, plus quests",
      billingCycle: "quarterly",
      trialDays: 14,
    });
    // "79" is the same number as "79.00": no change, nothing sent.
    expect(planChanges({ ...original, price: "79" }, original)).toEqual({});
  });

  it("never rewrites a stored price the admin did not touch (review M2)", () => {
    const stored = { ...PLAN_MONTHLY, price: 79.995 };
    const original = planDraftFrom(stored);
    // The form opens the price cut to 2 decimals, never rounded up.
    expect(original.price).toBe("79.99");
    // A name-only edit sends the name alone; the stored 79.995 stays.
    expect(
      planChanges({ ...original, name: "Monthly plan Plus" }, original),
    ).toEqual({ name: "Monthly plan Plus" });
  });

  it("sees no change in spaces around the name or description (review r3 L3)", () => {
    const original = planDraftFrom(PLAN_MONTHLY);
    expect(
      planDraftChanged({ ...original, name: "Monthly plan " }, original),
    ).toBe(false);
    expect(
      planChanges(
        {
          ...original,
          name: "  Monthly plan",
          description: ` ${original.description} `,
        },
        original,
      ),
    ).toEqual({});
    expect(
      planChanges({ ...original, name: "Monthly plan 2 " }, original),
    ).toEqual({ name: "Monthly plan 2" });
  });
});

describe("money is cut to 2 decimals, never rounded (review M1)", () => {
  it("cuts a plan price, a payment and the frame", () => {
    expect(priceWords({ ...PLAN_MONTHLY, price: 79.999 })).toBe(
      "79.99 THB a month",
    );
    expect(
      paymentLine({ date: "2026-10-24", amount: 79.996, status: "paid" }),
    ).toBe("79.99 THB · paid");
    expect(
      subscriptionFrames({ ...FIXTURE_STATS, activePlanValue: 199.999 })[2]
        .value,
    ).toBe("199.99");
  });

  it("prints money it cannot read as the empty value, never 0.00", () => {
    expect(priceWords({ ...PLAN_MONTHLY, price: null })).toBe("—");
    const unreadable = undefined as unknown as number;
    expect(
      paymentLine({ date: "2026-10-24", amount: unreadable, status: "paid" }),
    ).toBe("— · paid");
  });
});

describe("currency (review r2 L5)", () => {
  it("prints each amount in the plan's own currency", () => {
    const vnd: SubscriptionPlan = {
      ...PLAN_MONTHLY,
      price: 99000,
      currency: "VND",
    };
    expect(planCurrency(vnd)).toBe("VND");
    expect(planCurrency(PLAN_MONTHLY)).toBe("THB");
    expect(planCurrency(undefined)).toBe("THB");
    expect(planCurrency({ ...PLAN_MONTHLY, currency: "vnd!" })).toBe("THB");
    expect(priceWords(vnd)).toBe("99,000.00 VND a month");
    expect(rowCurrency(SUB_EXPIRED, [vnd])).toBe("VND");
    // No plan in the list: the row's own currency.
    expect(rowCurrency({ ...SUB_EXPIRED, currency: "USD" }, [])).toBe("USD");
    expect(
      paymentLine({ date: "2026-10-24", amount: 99000, status: "paid" }, "VND"),
    ).toBe("99,000.00 VND · paid");
    expect(
      planDraftProblems({ ...planDraftFrom(vnd), price: "1,290" }, "VND").price,
    ).toBe("A price in VND, 0 or more, up to 2 decimals, no commas.");
  });
});
