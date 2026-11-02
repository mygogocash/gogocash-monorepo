import { describe, expect, it } from "vitest";

import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

import {
  API_PLAN_PRO,
  API_ROW_ACTIVE,
  API_ROW_PAUSED,
  DETAIL_FAILED,
  FIXTURE_PLANS,
  FIXTURE_STATS,
  PLAN_DRAFT,
  PLAN_MONTHLY,
  PLAN_YEARLY,
  SUB_ACTIVE,
  SUB_CANCELLED,
  SUB_FAILED,
  SUB_PAUSED,
  SUB_TRIAL,
} from "./subscriptionFixtures";
import {
  BILLING_OPTIONS,
  FAILED_NOTICE_WAITING,
  FREE_TRIAL_NOT_AVAILABLE,
  PLAN_FILTER_ALL,
  PLAN_STATUS_OPTIONS,
  STATUS_FILTER_OPTIONS,
  addDays,
  billingOptionsFor,
  canCancelSubscription,
  cycleWords,
  daysWords,
  failedNotice,
  failedPayment,
  memberWords,
  nextPaymentItem,
  panelRowOf,
  panelSubLine,
  paymentHistory,
  planCurrency,
  planLine,
  subscribersLine,
  parseStatusFilter,
  newPlanBody,
  paymentLine,
  planChanges,
  planDraftChanged,
  planDraftFrom,
  planDraftProblems,
  planFilterOptions,
  planStatusPill,
  priceWords,
  renewalWords,
  startedSubLine,
  subscriptionFrames,
  subscriptionStatusPill,
  subscriptionStatusWords,
  subscriptionsQuery,
} from "./subscriptionModel";

describe("status words (decision 2, 27 Oct)", () => {
  it("names Trialing Free trial and Past due Payment failed", () => {
    expect(subscriptionStatusWords("trialing")).toBe("Free trial");
    expect(subscriptionStatusWords("past_due")).toBe("Payment failed");
    expect(subscriptionStatusWords("active")).toBe("Active");
    expect(subscriptionStatusWords("paused")).toBe("Paused");
    expect(subscriptionStatusWords("cancelled")).toBe("Cancelled");
  });

  it("never prints the raw API word for the five known statuses", () => {
    for (const option of STATUS_FILTER_OPTIONS.slice(1)) {
      expect(subscriptionStatusWords(option.value)).toBe(option.label);
      expect(subscriptionStatusWords(option.value)).not.toMatch(
        /_|Trialing|Past due/,
      );
    }
  });

  it("draws the kit pill for each status", () => {
    expect(subscriptionStatusPill("trialing")).toEqual({
      status: "Free trial",
    });
    expect(subscriptionStatusPill("past_due")).toEqual({
      status: "Payment failed",
    });
    expect(subscriptionStatusPill("active")).toEqual({ status: "Active" });
    expect(subscriptionStatusPill("paused")).toEqual({ status: "Paused" });
    expect(subscriptionStatusPill("cancelled")).toEqual({
      label: "Cancelled",
      tone: "danger",
    });
  });

  it("says an unknown status in sentence case, neutral", () => {
    expect(subscriptionStatusPill("expired")).toEqual({
      label: "Expired",
      tone: "neutral",
    });
    expect(subscriptionStatusWords("on_hold")).toBe("On hold");
    expect(subscriptionStatusWords("")).toBe("—");
  });

  it("offers Any status first, then the five words in board order", () => {
    expect(STATUS_FILTER_OPTIONS.map((option) => option.label)).toEqual([
      "Any status",
      "Active",
      "Free trial",
      "Payment failed",
      "Paused",
      "Cancelled",
    ]);
    expect(parseStatusFilter("past_due")).toBe("past_due");
    expect(parseStatusFilter("expired")).toBe("");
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
    expect(priceWords(PLAN_DRAFT)).toBe("199.50 THB every 3 months");
  });

  it("names the cycle in running text", () => {
    expect(cycleWords("monthly")).toBe("every month");
    expect(cycleWords("quarterly")).toBe("every 3 months");
    expect(cycleWords("annual")).toBe("every year");
  });

  it("counts days in words", () => {
    expect(daysWords(7)).toBe("7 days");
    expect(daysWords(1)).toBe("1 day");
    expect(daysWords(0)).toBe("None");
  });

  it("pills a plan On, Draft or Archived", () => {
    expect(planStatusPill("active")).toEqual({ label: "On", tone: "positive" });
    expect(planStatusPill("draft")).toEqual({ status: "Draft" });
    expect(planStatusPill("archived")).toEqual({ status: "Archived" });
  });

  it("filters by the billing cycles the plans use, in plan order", () => {
    expect(planFilterOptions(FIXTURE_PLANS)).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
      { value: "monthly", label: "Every month" },
      { value: "annual", label: "Every year" },
    ]);
    expect(planFilterOptions([PLAN_MONTHLY, PLAN_MONTHLY])).toHaveLength(2);
    expect(planFilterOptions([])).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
    ]);
  });
});

describe("the subscriptions list", () => {
  it("sends only the filters that are set", () => {
    expect(
      subscriptionsQuery({ page: 1, search: "", status: "", plan: "" }),
    ).toEqual({ page: 1, limit: 10 });
    expect(
      subscriptionsQuery({
        page: 3,
        search: "pim",
        status: "trialing",
        plan: "annual",
      }),
    ).toEqual({
      page: 3,
      limit: 10,
      search: "pim",
      status: "trialing",
      plan: "annual",
    });
  });

  it("writes the second line of Started for each status", () => {
    expect(startedSubLine(SUB_ACTIVE)).toBe("Renews 02/03/2027");
    expect(startedSubLine(SUB_TRIAL)).toBe("Trial ends 27/10/2026");
    // No failure date in the list read: no Retry until (review r4 M1).
    expect(startedSubLine(SUB_FAILED)).toBeNull();
    expect(startedSubLine(SUB_CANCELLED)).toBe("Ends 01/11/2026");
    expect(startedSubLine(SUB_PAUSED)).toBeNull();
    expect(startedSubLine({ ...SUB_ACTIVE, autoRenew: false })).toBe(
      "Ends 02/03/2027",
    );
  });

  it("never dates a failed payment from the next billing date (r4 M1)", () => {
    // 24/11/2026 is the next cycle's payment, not the failed one.
    expect(startedSubLine(SUB_FAILED)).toBeNull();
    expect(
      startedSubLine({ ...SUB_FAILED, nextBillingDate: "2026-10-01" }),
    ).toBeNull();
  });

  it("says auto-renew on or off", () => {
    expect(renewalWords(true)).toBe("Auto-renew on");
    expect(renewalWords(false)).toBe("Auto-renew off");
  });

  it("names a member by username, else the user ID (D3)", () => {
    expect(memberWords(SUB_ACTIVE)).toBe("nattaya.s");
    expect(memberWords(SUB_PAUSED)).toBe(SUB_PAUSED.userId);
    expect(memberWords({ ...SUB_ACTIVE, userName: "  " })).toBe(
      SUB_ACTIVE.userId,
    );
  });
});

describe("one subscriber", () => {
  it("adds days to a date-only string on its calendar day", () => {
    expect(addDays("2026-10-30", 3)).toBe("2026-11-02");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDays("not a date", 3)).toBeNull();
  });

  it("adds days to a full timestamp", () => {
    expect(addDays("2026-10-01T05:00:00.000Z", 2)).toEqual(
      new Date("2026-10-03T05:00:00.000Z"),
    );
  });

  it("finds the first failed payment since the last paid one", () => {
    expect(failedPayment(DETAIL_FAILED.billingHistory)).toEqual({
      date: "2026-10-24",
      amount: 79,
      status: "failed",
    });
    expect(
      failedPayment([{ date: "2026-10-01", amount: 79, status: "paid" }]),
    ).toBeNull();
    // Nothing paid yet: the run of failures starts with the first one.
    expect(
      failedPayment([
        { date: "2026-08-01", amount: 79, status: "declined" },
        { date: "2026-10-01", amount: 79, status: "failed" },
        { date: "2026-09-01", amount: 79, status: "failed" },
      ])?.date,
    ).toBe("2026-08-01");
  });

  it("prints a payment as amount and what happened", () => {
    expect(
      paymentLine({ date: "2026-10-02", amount: 79, status: "failed" }),
    ).toBe("79.00 THB · declined");
    expect(
      paymentLine({ date: "2026-09-02", amount: 0, status: "trial" }),
    ).toBe("0.00 THB · free trial");
    expect(
      paymentLine({ date: "2026-09-02", amount: 79, status: "paid" }),
    ).toBe("79.00 THB · paid");
    expect(
      paymentLine({ date: "2026-09-02", amount: 79, status: "scheduled" }),
    ).toBe("79.00 THB · scheduled");
    expect(
      paymentLine({ date: "2026-09-02", amount: 79, status: "refund_pending" }),
    ).toBe("79.00 THB · refund pending");
  });
});

describe("the subscriber panel (board 1C)", () => {
  it("writes the line under the name as plan and status, in words", () => {
    expect(panelSubLine(SUB_FAILED)).toBe("Monthly plan · payment failed");
    expect(panelSubLine(SUB_TRIAL)).toBe("Monthly plan · free trial");
  });

  it("names the plan with its cycle when the plan is known", () => {
    expect(planLine(SUB_FAILED, FIXTURE_PLANS)).toBe(
      "Monthly plan · every month",
    );
    expect(planLine(SUB_FAILED, [])).toBe("Monthly plan");
  });

  it("says the next payment, or when it ends", () => {
    expect(nextPaymentItem(SUB_ACTIVE)).toEqual({
      label: "Next payment",
      value: "02/03/2027 · 790.00 THB",
    });
    expect(nextPaymentItem(SUB_FAILED)).toEqual({
      label: "Next payment",
      value: "24/11/2026 · 79.00 THB",
    });
    expect(nextPaymentItem(SUB_CANCELLED)).toEqual({
      label: "Ends",
      value: "01/11/2026",
    });
    expect(nextPaymentItem({ ...SUB_ACTIVE, autoRenew: false })).toEqual({
      label: "Ends",
      value: "02/03/2027",
    });
    expect(nextPaymentItem(SUB_PAUSED)).toEqual({
      label: "Next payment",
      value: "Not while paused",
    });
  });

  it("explains a failed payment from the history and the plan's grace", () => {
    expect(
      failedNotice(SUB_FAILED, DETAIL_FAILED.billingHistory, FIXTURE_PLANS),
    ).toBe(
      "The payment on 24/10/2026 failed. Grace ends 27/10/2026; then the plan pauses.",
    );
  });

  it("names no failure without one in the payments, and drops the grace with no plan", () => {
    // Never the next billing date (24/11/2026) as the failure (r4 M1).
    expect(failedNotice(SUB_FAILED, null, FIXTURE_PLANS)).toBeNull();
    expect(failedNotice(SUB_FAILED, [], FIXTURE_PLANS)).toBeNull();
    expect(failedNotice(SUB_FAILED, DETAIL_FAILED.billingHistory, [])).toBe(
      "The payment on 24/10/2026 failed.",
    );
  });

  it("counts a plan's subscribers in the pop-up's line", () => {
    expect(subscribersLine(842)).toBe("842 active subscribers.");
    expect(subscribersLine(1)).toBe("1 active subscriber.");
    expect(subscribersLine(0)).toBe("No active subscribers.");
  });
});

describe("the plan pop-up", () => {
  it("offers Draft, On and Archived, in board order", () => {
    expect(PLAN_STATUS_OPTIONS).toEqual([
      { value: "draft", label: "Draft" },
      { value: "active", label: "On" },
      { value: "archived", label: "Archived" },
    ]);
  });

  it("offers the three billing cycles", () => {
    expect(BILLING_OPTIONS.map((option) => option.label)).toEqual([
      "Every month",
      "Every 3 months",
      "Every year",
    ]);
  });

  it("opens empty for Add a plan, as a draft", () => {
    expect(planDraftFrom(null)).toEqual({
      name: "",
      status: "draft",
      billingCycle: "monthly",
      price: "",
      trialDays: "0",
      graceDays: "0",
    });
  });

  it("opens a plan's own values for Edit", () => {
    expect(planDraftFrom(PLAN_DRAFT)).toEqual({
      name: "Quarter plan",
      status: "draft",
      billingCycle: "quarterly",
      price: "199.50",
      trialDays: "0",
      graceDays: "1",
    });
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
      planDraftChanged({ ...original, status: "archived" }, original),
    ).toBe(true);
  });

  it("asks for a name and numbers it can save", () => {
    expect(planDraftProblems(planDraftFrom(PLAN_MONTHLY))).toEqual({});
    expect(
      planDraftProblems({
        name: "  ",
        status: "draft",
        billingCycle: "monthly",
        price: "",
        trialDays: "-1",
        graceDays: "2.5",
      }),
    ).toEqual({
      name: "Give the plan a name.",
      price: "A price in THB, 0 or more, up to 2 decimals, no commas.",
      trialDays: "Whole days, 0 or more.",
      graceDays: "Whole days, 0 or more.",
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

  it("builds the body for a new plan with no made-up id", () => {
    const body = newPlanBody({
      name: " Weekly ",
      status: "active",
      billingCycle: "quarterly",
      price: "49.50",
      trialDays: "3",
      graceDays: "2",
    });
    expect(body).toEqual({
      id: "",
      name: "Weekly",
      billingCycle: "quarterly",
      price: 49.5,
      trialDays: 3,
      gracePeriodDays: 2,
      features: {},
      status: "active",
      subscriberCount: 0,
    });
  });

  it("sends only what changed on an edit (review M2)", () => {
    const original = planDraftFrom(PLAN_MONTHLY);
    expect(
      planChanges({ ...original, price: "89", status: "archived" }, original),
    ).toEqual({ price: 89, status: "archived" });
    expect(
      planChanges(
        {
          ...original,
          name: " Monthly plus ",
          billingCycle: "quarterly",
          trialDays: "14",
          graceDays: "5",
        },
        original,
      ),
    ).toEqual({
      name: "Monthly plus",
      billingCycle: "quarterly",
      trialDays: 14,
      gracePeriodDays: 5,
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
});

describe("money is cut to 2 decimals, never rounded (review M1)", () => {
  it("cuts a plan price, a payment, the next payment and the frame", () => {
    expect(priceWords({ ...PLAN_MONTHLY, price: 79.999 })).toBe(
      "79.99 THB a month",
    );
    expect(
      paymentLine({ date: "2026-10-24", amount: 79.996, status: "paid" }),
    ).toBe("79.99 THB · paid");
    expect(nextPaymentItem({ ...SUB_TRIAL, amount: 0.995 })).toEqual({
      label: "Next payment",
      value: "27/10/2026 · 0.99 THB",
    });
    expect(
      subscriptionFrames({ ...FIXTURE_STATS, activePlanValue: 199.999 })[2]
        .value,
    ).toBe("199.99");
  });

  it("prints money it cannot read as the empty value, never 0.00", () => {
    const unreadable = undefined as unknown as number;
    expect(priceWords({ ...PLAN_MONTHLY, price: unreadable })).toBe("—");
    expect(
      paymentLine({ date: "2026-10-24", amount: unreadable, status: "paid" }),
    ).toBe("— · paid");
    expect(nextPaymentItem({ ...SUB_TRIAL, amount: unreadable }).value).toBe(
      "27/10/2026 · —",
    );
  });
});

describe("the shapes the Nest API serves (review H1)", () => {
  const missing = undefined as unknown as string;

  it("draws a status or cycle that is missing as the empty value", () => {
    expect(planStatusPill(missing)).toEqual({ label: "—", tone: "neutral" });
    expect(subscriptionStatusPill(missing)).toEqual({
      label: "—",
      tone: "neutral",
    });
    expect(subscriptionStatusWords(missing)).toBe("—");
    expect(cycleWords(missing)).toBe("—");
    expect(priceWords(API_PLAN_PRO)).toBe("79.00 THB");
    expect(planFilterOptions([API_PLAN_PRO])).toEqual([
      { value: PLAN_FILTER_ALL, label: "All plans" },
    ]);
  });

  it("never matches a row with no plan ID to a plan with no ID", () => {
    expect(planLine(API_ROW_ACTIVE, [API_PLAN_PRO])).toBe("Unknown plan");
    expect(
      startedSubLine({ ...API_ROW_ACTIVE, status: "past_due" }),
    ).toBeNull();
  });

  it("names a member and plan it cannot read in words, never undefined", () => {
    expect(memberWords(API_ROW_ACTIVE)).toBe("Unknown member");
    expect(panelSubLine(API_ROW_PAUSED)).toBe("Unknown plan · paused");
    expect(startedSubLine(API_ROW_ACTIVE)).toBeNull();
  });

  it("opens such a plan in the pop-up without the word undefined", () => {
    const draft = planDraftFrom(API_PLAN_PRO);
    expect(draft).toEqual({
      name: "Pro",
      status: "",
      billingCycle: "",
      price: "79.00",
      trialDays: "",
      graceDays: "",
    });
    expect(planDraftChanged(draft, draft)).toBe(false);
    expect(planChanges(draft, draft)).toEqual({});
    // No subscriber count in the read: no line, never "NaN".
    expect(subscribersLine(undefined as unknown as number)).toBeNull();
  });
});

describe("review round 2", () => {
  const cancelledNow: Subscription = {
    ...SUB_FAILED,
    status: "cancelled",
    autoRenew: false,
  };

  it("keeps a cancel the server confirmed over a list read from before it (M1)", () => {
    // The list read again still holds the row as it was: the cancel wins.
    expect(panelRowOf(cancelledNow, [SUB_ACTIVE, SUB_FAILED])).toBe(
      cancelledNow,
    );
    // A filter hides the row now: the panel keeps it, cancelled.
    expect(panelRowOf(cancelledNow, [SUB_ACTIVE])).toBe(cancelledNow);
    // The list read after the cancel: the panel follows it.
    const listed = { ...cancelledNow, nextBillingDate: "2026-11-24" };
    expect(panelRowOf(cancelledNow, [listed])).toBe(listed);
    // Otherwise the panel follows the list.
    const renamed = { ...SUB_FAILED, userName: "somchai.k" };
    expect(panelRowOf(SUB_FAILED, [renamed])).toBe(renamed);
    expect(panelRowOf(null, [SUB_FAILED])).toBeNull();
  });

  it("keeps a row with no ID itself, never another row with no ID", () => {
    expect(panelRowOf(API_ROW_PAUSED, [API_ROW_ACTIVE, API_ROW_PAUSED])).toBe(
      API_ROW_PAUSED,
    );
  });

  it("reads the payments only when the read carries them (M2)", () => {
    expect(paymentHistory(DETAIL_FAILED)).toBe(DETAIL_FAILED.billingHistory);
    expect(paymentHistory({ ...SUB_FAILED, billingHistory: [] })).toEqual([]);
    // The Nest API serves no billingHistory: no history, never "none".
    expect(paymentHistory({ ...SUB_FAILED })).toBeNull();
    expect(paymentHistory({ billingHistory: "none" })).toBeNull();
    expect(paymentHistory(undefined)).toBeNull();
    expect(paymentHistory(null)).toBeNull();
  });

  it("offers Cancel only for a live subscription with an ID (L1, L2)", () => {
    expect(canCancelSubscription(SUB_ACTIVE)).toBe(true);
    expect(canCancelSubscription(SUB_TRIAL)).toBe(true);
    expect(canCancelSubscription(SUB_FAILED)).toBe(true);
    expect(canCancelSubscription(SUB_PAUSED)).toBe(true);
    expect(canCancelSubscription(SUB_CANCELLED)).toBe(false);
    // The API's expired status, and any status the page does not know.
    expect(
      canCancelSubscription({
        ...SUB_ACTIVE,
        status: "expired",
      } as unknown as Subscription),
    ).toBe(false);
    // No ID: the action would go to /subscriptions/undefined.
    expect(canCancelSubscription({ ...SUB_ACTIVE, id: "" })).toBe(false);
    expect(canCancelSubscription(API_ROW_ACTIVE)).toBe(false);
  });

  it("claims no next payment for a status it does not know (L2)", () => {
    expect(
      nextPaymentItem({
        ...SUB_ACTIVE,
        status: "expired",
      } as unknown as Subscription),
    ).toEqual({ label: "Ends", value: "02/03/2027" });
    expect(
      nextPaymentItem({
        ...SUB_ACTIVE,
        status: undefined,
      } as unknown as Subscription),
    ).toEqual({ label: "Ends", value: "02/03/2027" });
  });

  it("opens Billing on Pick a cycle for a cycle it does not know (L3)", () => {
    expect(billingOptionsFor("")).toEqual([
      { value: "", label: "Pick a cycle", disabled: true },
      ...BILLING_OPTIONS,
    ]);
    expect(billingOptionsFor("monthly")).toBe(BILLING_OPTIONS);
  });

  it("prints each amount in the plan's own currency (L5)", () => {
    const vnd = {
      ...PLAN_MONTHLY,
      price: 99000,
      currency: "VND",
    } as SubscriptionPlan;
    expect(planCurrency(vnd)).toBe("VND");
    expect(planCurrency(PLAN_MONTHLY)).toBe("THB");
    expect(planCurrency(undefined)).toBe("THB");
    expect(
      planCurrency({ ...PLAN_MONTHLY, currency: "vnd!" } as SubscriptionPlan),
    ).toBe("THB");
    expect(priceWords(vnd)).toBe("99,000.00 VND a month");
    expect(nextPaymentItem({ ...SUB_FAILED, amount: 99000 }, [vnd])).toEqual({
      label: "Next payment",
      value: "24/11/2026 · 99,000.00 VND",
    });
    expect(
      paymentLine({ date: "2026-10-24", amount: 99000, status: "paid" }, "VND"),
    ).toBe("99,000.00 VND · paid");
    expect(
      planDraftProblems({ ...planDraftFrom(vnd), price: "1,290" }, "VND").price,
    ).toBe("A price in VND, 0 or more, up to 2 decimals, no commas.");
  });

  it("drops the grace when the plan has no grace days, and never throws (L7 AP)", () => {
    const noGrace = {
      ...PLAN_MONTHLY,
      gracePeriodDays: undefined,
    } as unknown as SubscriptionPlan;
    // SUB_FAILED's payment failed on the date-only 2026-10-24.
    expect(startedSubLine(SUB_FAILED)).toBeNull();
    expect(
      failedNotice(SUB_FAILED, DETAIL_FAILED.billingHistory, [noGrace]),
    ).toBe("The payment on 24/10/2026 failed.");
    expect(failedNotice(SUB_FAILED, null, [noGrace])).toBeNull();
  });
});

describe("review round 3", () => {
  const unsent = {
    ...SUB_ACTIVE,
    autoRenew: undefined,
  } as unknown as Subscription;
  const failedOn20th = [
    { date: "2026-10-20", amount: 79, status: "failed" },
    { date: "2026-09-24", amount: 79, status: "paid" },
  ];

  it("claims no auto-renew the server did not send (M1)", () => {
    expect(renewalWords(true)).toBe("Auto-renew on");
    expect(renewalWords(false)).toBe("Auto-renew off");
    expect(renewalWords(undefined)).toBeNull();
    expect(renewalWords("false")).toBeNull();
    // The rows the Nest API serves carry no auto-renew at all.
    expect(renewalWords(API_ROW_ACTIVE.autoRenew)).toBeNull();
  });

  it("an active row with no auto-renew says neither Renews nor Ends (M1)", () => {
    expect(startedSubLine(unsent)).toBeNull();
    expect(nextPaymentItem(unsent)).toEqual({
      label: "Next payment",
      value: null,
    });
    expect(nextPaymentItem(API_ROW_ACTIVE)).toEqual({
      label: "Next payment",
      value: null,
    });
    // A status whose end does not hang on auto-renew keeps its words.
    const cancelled = {
      ...SUB_CANCELLED,
      autoRenew: undefined,
    } as unknown as Subscription;
    expect(startedSubLine(cancelled)).toBe("Ends 01/11/2026");
    expect(nextPaymentItem(cancelled)).toEqual({
      label: "Ends",
      value: "01/11/2026",
    });
    const trial = {
      ...SUB_TRIAL,
      autoRenew: undefined,
    } as unknown as Subscription;
    expect(startedSubLine(trial)).toBe("Trial ends 27/10/2026");
    expect(nextPaymentItem(trial).value).toBe("27/10/2026 · 79.00 THB");
  });

  it("counts the grace from the failed payment, so one subscriber has one grace end (L1, r4 M1)", () => {
    // The list names no grace end; the panel counts it from the failure.
    expect(startedSubLine(SUB_FAILED)).toBeNull();
    expect(failedNotice(SUB_FAILED, failedOn20th, FIXTURE_PLANS)).toBe(
      "The payment on 20/10/2026 failed. Grace ends 23/10/2026; then the plan pauses.",
    );
    // A retry that failed again moves neither date.
    expect(
      failedNotice(
        SUB_FAILED,
        [
          { date: "2026-10-22", amount: 79, status: "declined" },
          ...failedOn20th,
        ],
        FIXTURE_PLANS,
      ),
    ).toBe(
      "The payment on 20/10/2026 failed. Grace ends 23/10/2026; then the plan pauses.",
    );
  });

  it("a failure a later payment settled never dates today's (L1)", () => {
    const settled = [
      { date: "2026-09-20", amount: 79, status: "failed" },
      { date: "2026-09-21", amount: 79, status: "paid" },
    ];
    expect(failedPayment(settled)).toBeNull();
    expect(failedNotice(SUB_FAILED, settled, FIXTURE_PLANS)).toBeNull();
    // A date nobody can read is no failure and no payment.
    expect(
      failedPayment([{ date: "soon", amount: 79, status: "failed" }]),
    ).toBeNull();
  });

  it("sees no change in spaces around the plan name (L3)", () => {
    const original = planDraftFrom(PLAN_MONTHLY);
    expect(
      planDraftChanged({ ...original, name: "Monthly plan " }, original),
    ).toBe(false);
    expect(
      planChanges({ ...original, name: "  Monthly plan" }, original),
    ).toEqual({});
    expect(
      planChanges({ ...original, name: "Monthly plan 2 " }, original),
    ).toEqual({ name: "Monthly plan 2" });
  });
});

describe("review round 4", () => {
  // Board 1C: declined 02/10/2026, Next payment 02/11/2026, 3 grace days.
  const board1C = {
    ...SUB_FAILED,
    startDate: "2026-09-02T13:11:00.000Z",
    nextBillingDate: "2026-11-02",
  } satisfies Subscription;
  const board1CPayments = [
    { date: "2026-10-02", amount: 79, status: "declined" },
    { date: "2026-09-02", amount: 0, status: "trial" },
  ];

  it("gives board 1C's grace end: the failure plus the plan's grace days (M1)", () => {
    expect(nextPaymentItem(board1C, FIXTURE_PLANS)).toEqual({
      label: "Next payment",
      value: "02/11/2026 · 79.00 THB",
    });
    expect(failedNotice(board1C, board1CPayments, FIXTURE_PLANS)).toBe(
      "The payment on 02/10/2026 failed. Grace ends 05/10/2026; then the plan pauses.",
    );
    expect(startedSubLine(board1C)).toBeNull();
  });

  it("names no failure the payments do not hold, never a future one (M1, sample mode)", () => {
    const sample = { ...SUB_FAILED, nextBillingDate: "2026-11-20" };
    const paidAndScheduled = [
      { date: "2026-11-20", amount: 79, status: "scheduled" },
      { date: "2026-10-20", amount: 79, status: "paid" },
    ];
    expect(failedNotice(sample, paidAndScheduled, FIXTURE_PLANS)).toBeNull();
    expect(failedNotice(sample, null, FIXTURE_PLANS)).toBeNull();
    expect(FAILED_NOTICE_WAITING).toBe(
      "The payment on — failed. Grace ends —; then the plan pauses.",
    );
  });

  it("a failure a later payment settled never dates today's, newest first (L1)", () => {
    const newestFirst = [
      { date: "2026-10-24", amount: 79, status: "failed" },
      { date: "2026-09-24", amount: 79, status: "paid" },
      { date: "2026-09-01", amount: 79, status: "failed" },
      { date: "2026-08-24", amount: 79, status: "paid" },
    ];
    expect(failedPayment(newestFirst)?.date).toBe("2026-10-24");
  });

  it("calls the API's trialing payment a free trial (L1)", () => {
    expect(
      paymentLine({ date: "2026-09-02", amount: 0, status: "trialing" }),
    ).toBe("0.00 THB · free trial");
  });
});
