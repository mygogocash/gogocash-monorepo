/**
 * Fixtures for the Subscription redesign tests (#4213), in the shapes the
 * typed client in `@/lib/api/adminModulesApi` returns.
 */
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

const MEMBER_ID_NATTAYA = "64f2a1c9e3b07d5a1c2e9f40";
const MEMBER_ID_PIMCHANOK = "6512be03a9d4c71e8f0b2a63";
export const MEMBER_ID_SOMCHAI = "64a8d27f1b9c03e5d6a7f812";
const MEMBER_ID_PLOY = "6498f03c2d7e5a1b9c40e6d3";
const MEMBER_ID_ANAN = "64b13e7a9f2c05d8e1b6a4c9";

export const PLAN_MONTHLY: SubscriptionPlan = {
  id: "plan_monthly",
  name: "Monthly plan",
  billingCycle: "monthly",
  price: 79,
  trialDays: 7,
  gracePeriodDays: 3,
  features: { cashback: true },
  status: "active",
  subscriberCount: 612,
};

export const PLAN_YEARLY: SubscriptionPlan = {
  id: "plan_annual",
  name: "Yearly plan",
  billingCycle: "annual",
  price: 790,
  trialDays: 7,
  gracePeriodDays: 7,
  features: { cashback: true },
  status: "active",
  subscriberCount: 230,
};

export const PLAN_DRAFT: SubscriptionPlan = {
  id: "plan_quarter",
  name: "Quarter plan",
  billingCycle: "quarterly",
  price: 199.5,
  trialDays: 0,
  gracePeriodDays: 1,
  features: {},
  status: "draft",
  subscriberCount: 0,
};

export const FIXTURE_PLANS: SubscriptionPlan[] = [PLAN_MONTHLY, PLAN_YEARLY];

export const FIXTURE_STATS = {
  totalSubscriptions: 1052,
  activeSubscriptions: 842,
  cancelledSubscriptions: 210,
  activePlanValue: 66518,
};

export const FIXTURE_STATS_EMPTY = {
  totalSubscriptions: 0,
  activeSubscriptions: 0,
  cancelledSubscriptions: 0,
  activePlanValue: 0,
};

function row(over: Partial<Subscription> & Pick<Subscription, "id">) {
  return {
    userId: MEMBER_ID_NATTAYA,
    userName: "nattaya.s",
    email: "nattaya@example.com",
    planId: PLAN_MONTHLY.id,
    planName: PLAN_MONTHLY.name,
    startDate: "2026-09-02T13:11:00.000Z",
    nextBillingDate: "2026-11-02",
    amount: 79,
    paymentMethod: "card",
    status: "active",
    autoRenew: true,
    ...over,
  } satisfies Subscription;
}

export const SUB_ACTIVE = row({
  id: "sub_nattaya",
  planId: PLAN_YEARLY.id,
  planName: PLAN_YEARLY.name,
  startDate: "2026-03-02",
  nextBillingDate: "2027-03-02",
  amount: 790,
});

export const SUB_TRIAL = row({
  id: "sub_pimchanok",
  userId: MEMBER_ID_PIMCHANOK,
  userName: "pimchanok.l",
  email: "pim@example.com",
  startDate: "2026-10-20",
  nextBillingDate: "2026-10-27",
  status: "trialing",
});

export const SUB_FAILED = row({
  id: "sub_somchai",
  userId: MEMBER_ID_SOMCHAI,
  userName: "somchai.j",
  email: "somchai@example.com",
  startDate: "2026-09-14",
  // The next cycle's payment, as on board 1C; the one that failed (24/10)
  // is in the history (review r4 M1).
  nextBillingDate: "2026-11-24",
  status: "past_due",
});

export const SUB_CANCELLED = row({
  id: "sub_ploy",
  userId: MEMBER_ID_PLOY,
  userName: "ploy.k",
  email: "ploy@example.com",
  startDate: "2026-08-01",
  nextBillingDate: "2026-11-01",
  status: "cancelled",
  autoRenew: false,
});

export const SUB_PAUSED = row({
  id: "sub_anan",
  userId: MEMBER_ID_ANAN,
  userName: "",
  email: "anan@example.com",
  startDate: "2026-07-20",
  nextBillingDate: "2026-09-20",
  status: "paused",
  autoRenew: false,
});

export const FIXTURE_SUBSCRIPTIONS: Subscription[] = [
  SUB_ACTIVE,
  SUB_TRIAL,
  SUB_FAILED,
  SUB_CANCELLED,
  SUB_PAUSED,
];

/** One page as `getSubscriptions` returns it. */
export function subscriptionsPage(
  rows: Subscription[],
  total = rows.length,
  page = 1,
) {
  return {
    data: rows,
    page,
    limit: 10,
    total,
    totalPages: Math.max(0, Math.ceil(total / 10)),
  };
}

/** `getSubscriptionDetail` for the failed payment row. */
export const DETAIL_FAILED = {
  ...SUB_FAILED,
  billingHistory: [
    { date: "2026-10-24", amount: 79, status: "failed" },
    { date: "2026-09-24", amount: 79, status: "paid" },
    { date: "2026-09-14", amount: 0, status: "trial" },
  ],
};

export const DETAIL_ACTIVE = {
  ...SUB_ACTIVE,
  billingHistory: [{ date: "2026-03-02", amount: 790, status: "paid" }],
};

/**
 * A plan and list rows exactly as the Nest API serves them today
 * (`apps/api/src/admin/subscriptions`): snake_case, `_id` and no `id`, no
 * status on a plan, and populated `user_id` / `plan_id` on a row. The typed
 * client does not describe these shapes yet; the page must still draw them.
 */
export const API_PLAN_PRO = {
  _id: "6720f0c2a1b2c3d4e5f60718",
  name: "Pro",
  description: "",
  price: 79,
  currency: "THB",
  billing_cycle: "monthly",
  features: [],
  trial_days: 7,
  is_active: true,
} as unknown as SubscriptionPlan;

export const API_PLAN_PLUS = {
  ...(API_PLAN_PRO as unknown as Record<string, unknown>),
  _id: "6720f0c2a1b2c3d4e5f60719",
  name: "Plus",
  price: 790,
  billing_cycle: "yearly",
} as unknown as SubscriptionPlan;

function apiRow(id: string, status: string, username: string) {
  return {
    _id: id,
    user_id: { _id: `${id}u`, email: `${username}@example.com`, username },
    plan_id: {
      _id: "6720f0c2a1b2c3d4e5f60718",
      name: "Pro",
      price: 79,
      currency: "THB",
      billing_cycle: "monthly",
    },
    status,
    current_period_start: "2026-10-01T00:00:00.000Z",
    current_period_end: "2026-11-01T00:00:00.000Z",
    paused_at: null,
    cancelled_at: null,
  } as unknown as Subscription;
}

export const API_ROW_ACTIVE = apiRow("6720f0c2a1b2c3d4e5f60799", "active", "a");
export const API_ROW_PAUSED = apiRow("6720f0c2a1b2c3d4e5f6079a", "paused", "b");

export const SERVER_FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** What the axios interceptor rejects with: the response, `status` on top. */
export function apiFailure(status: number, message: string | string[]) {
  return { status, data: { statusCode: status, message } };
}
