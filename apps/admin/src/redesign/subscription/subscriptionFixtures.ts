/**
 * Fixtures for the Subscription redesign tests (#4213), in the shapes the
 * typed client in `@/lib/api/adminModulesApi` returns (#5286), plus the raw
 * shapes the Nest API serves, for the tests that run the real client.
 *
 * Every date is a full instant at 12:00 UTC, the shape the API serves (its
 * dates are Mongo `Date`s). The kit draws an instant in the viewer's own zone,
 * and 12:00 UTC is the same calendar day in Bangkok, UTC and Los Angeles. A
 * date-only string or midnight UTC reads as the day before in Los Angeles
 * (`npm run test:redesign:tz`, #5307 C4).
 */
import type { Subscription, SubscriptionPlan } from "@/types/adminModules";

const MEMBER_ID_NATTAYA = "64f2a1c9e3b07d5a1c2e9f40";
const MEMBER_ID_SOMCHAI = "64a8d27f1b9c03e5d6a7f812";
const MEMBER_ID_PLOY = "6498f03c2d7e5a1b9c40e6d3";
const MEMBER_ID_ANAN = "64b13e7a9f2c05d8e1b6a4c9";

export const PLAN_MONTHLY: SubscriptionPlan = {
  id: "6720f0c2a1b2c3d4e5f60718",
  name: "Monthly plan",
  description: "Cashback on every order, billed each month.",
  price: 79,
  currency: "THB",
  billingCycle: "monthly",
  features: ["cashback"],
  trialDays: 7,
  status: "active",
  subscriberCount: 612,
};

export const PLAN_YEARLY: SubscriptionPlan = {
  id: "6720f0c2a1b2c3d4e5f60719",
  name: "Yearly plan",
  description: "Cashback on every order, billed once a year.",
  price: 790,
  currency: "THB",
  billingCycle: "annual",
  features: ["cashback"],
  trialDays: 7,
  status: "active",
  subscriberCount: 230,
};

export const PLAN_INACTIVE: SubscriptionPlan = {
  id: "6720f0c2a1b2c3d4e5f6071a",
  name: "Quarter plan",
  description: "Billed every three months.",
  price: 199.5,
  currency: "THB",
  billingCycle: "quarterly",
  features: [],
  trialDays: 0,
  status: "inactive",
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
    planId: PLAN_MONTHLY.id,
    planName: PLAN_MONTHLY.name,
    billingCycle: "monthly",
    amount: 79,
    currency: "THB",
    startDate: "2026-09-02T13:11:00.000Z",
    nextBillingDate: "2026-11-02T12:00:00.000Z",
    pausedAt: null,
    cancelledAt: null,
    status: "active",
    ...over,
  } satisfies Subscription;
}

export const SUB_ACTIVE = row({
  id: "sub_nattaya",
  planId: PLAN_YEARLY.id,
  planName: PLAN_YEARLY.name,
  billingCycle: "annual",
  amount: 790,
  startDate: "2026-03-02T12:00:00.000Z",
  nextBillingDate: "2027-03-02T12:00:00.000Z",
});

export const SUB_EXPIRED = row({
  id: "sub_somchai",
  userId: MEMBER_ID_SOMCHAI,
  userName: "somchai.j",
  startDate: "2026-09-14T12:00:00.000Z",
  nextBillingDate: "2026-10-14T12:00:00.000Z",
  status: "expired",
});

export const SUB_CANCELLED = row({
  id: "sub_ploy",
  userId: MEMBER_ID_PLOY,
  userName: "ploy.k",
  startDate: "2026-08-01T12:00:00.000Z",
  nextBillingDate: "2026-11-01T12:00:00.000Z",
  cancelledAt: "2026-10-20T12:00:00.000Z",
  status: "cancelled",
});

export const SUB_PAUSED = row({
  id: "sub_anan",
  userId: MEMBER_ID_ANAN,
  userName: "",
  startDate: "2026-07-20T12:00:00.000Z",
  nextBillingDate: "2026-09-20T12:00:00.000Z",
  pausedAt: "2026-08-15T12:00:00.000Z",
  status: "paused",
});

export const FIXTURE_SUBSCRIPTIONS: Subscription[] = [
  SUB_ACTIVE,
  SUB_EXPIRED,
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

/**
 * Plans, list rows and one subscription exactly as the Nest API serves them
 * (`apps/api/src/admin/subscriptions`): snake_case lean documents with `_id`,
 * the market-scoped `subscriber_count` on a plan, and `user_id` / `plan_id`
 * populated on a row. The real-shape tests run these through the real typed
 * client.
 */
export const API_PLAN_PRO = {
  _id: "6720f0c2a1b2c3d4e5f60720",
  name: "Pro",
  description: "Every month",
  price: 79,
  currency: "THB",
  billing_cycle: "monthly",
  features: [],
  trial_days: 7,
  is_active: true,
  subscriber_count: 2,
  createdAt: "2026-10-01T00:00:00.000Z",
  updatedAt: "2026-10-01T00:00:00.000Z",
  __v: 0,
};

export const API_PLAN_PLUS = {
  ...API_PLAN_PRO,
  _id: "6720f0c2a1b2c3d4e5f60721",
  name: "Plus",
  description: "Every year",
  price: 790,
  billing_cycle: "yearly",
  is_active: false,
  subscriber_count: 0,
};

function apiRow(
  id: string,
  status: string,
  username: string | undefined,
  dates: { paused_at?: string; cancelled_at?: string } = {},
) {
  return {
    _id: id,
    user_id: {
      _id: `e${id.slice(1)}`,
      email: `${username ?? "member"}@example.com`,
      ...(username === undefined ? {} : { username }),
    },
    plan_id: {
      _id: API_PLAN_PRO._id,
      name: "Pro",
      price: 79,
      currency: "THB",
      billing_cycle: "monthly",
    },
    status,
    current_period_start: "2026-10-01T12:00:00.000Z",
    current_period_end: "2026-11-01T12:00:00.000Z",
    paused_at: dates.paused_at ?? null,
    cancelled_at: dates.cancelled_at ?? null,
    createdAt: "2026-10-01T00:00:00.000Z",
    updatedAt: "2026-10-01T00:00:00.000Z",
    __v: 0,
  };
}

export const API_ROW_ACTIVE = apiRow(
  "6720f0c2a1b2c3d4e5f60799",
  "active",
  "mali.t",
);
export const API_ROW_PAUSED = apiRow(
  "6720f0c2a1b2c3d4e5f6079a",
  "paused",
  undefined,
  { paused_at: "2026-10-15T12:00:00.000Z" },
);

export const SERVER_FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** What the axios interceptor rejects with: the response, `status` on top. */
export function apiFailure(status: number, message: string | string[]) {
  return { status, data: { statusCode: status, message } };
}
