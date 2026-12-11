/**
 * Mock REST handlers for new admin feature modules (credit score, membership, etc.).
 * Routed from `handleMockApiRequest` when path starts with `admin/<feature>/...`.
 */
import {
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
  ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
  ADMIN_V2_REFERRAL_PAYOUT_STATES,
} from "@gogocash/contracts";
import { mockUsers, setManualCashbackStatus } from "@/app/api/mock/data";
import { MOCK_TRACKING_LINKS } from "@/data/mockDeeplinks";
import { tierFromScore } from "@/lib/creditTier";
import { sortMembers, type MemberSortKey } from "@/lib/memberSort";
import type { MissingOrderStatus } from "@/types/adminModules";
import type {
  MemberActivityEvent,
  MemberActivityPage,
} from "@/types/memberActivity";

/** Same shape as `MockApiInput` in mockApiCore (avoid circular import). */
export type AdminFeatureMockInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
};

type MockApiResult = { status: number; body: unknown };

const ok = (body: unknown): MockApiResult => ({ status: 200, body });
const jsonErr = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

/**
 * The tier RevenueCat maps (the API's `REVENUECAT_GOGOPASS_TIER_ID`): here the
 * classic fixture's GoGoPass Plus. Its delete is refused (#4367 OD1, in the
 * v2 mock), and so is a save that turns it Off (#5535, below).
 */
export const MOCK_REVENUECAT_TIER_ID = "tier_plus";

/**
 * #5547: the fields the API's tier DTOs declare (`CreateMembershipTierDto`,
 * `UpdateMembershipTierDto`). The API's pipe (`forbidNonWhitelisted`) refuses
 * any other body key with 400 before anything else runs, naming each in the
 * body's order, and so does this mock. It does not check the fields' types;
 * the API adds those words after these (a negative price, a benefit that is
 * not a string, an add with no name).
 */
const MEMBERSHIP_TIER_FIELDS = new Set([
  "name",
  "price",
  "currency",
  "benefits",
  "cashback_bonus_percent",
  "is_active",
  "sort_order",
]);

function unknownTierFieldsRefusal(
  body: unknown,
  path: string[],
): MockApiResult | null {
  if (typeof body !== "object" || body === null) return null;
  const unknownFields = Object.keys(body).filter(
    (key) => !MEMBERSHIP_TIER_FIELDS.has(key),
  );
  if (unknownFields.length === 0) return null;
  return jsonErr(400, {
    statusCode: 400,
    message: unknownFields
      .map((key) => `property ${key} should not exist`)
      .join(", "),
    timestamp: new Date().toISOString(),
    path: `/${path.join("/")}`,
  });
}

/**
 * #5535: the API refuses a save that turns Off the tier RevenueCat maps, with
 * OD1's code and its own words, before any write. The API turns any present
 * `is_active` but true into false. A camelCase `isActive` never gets here: the
 * pipe refuses it first, as above (#5547). Any other save goes on as before.
 */
function mappedTierOffRefusal(
  id: string,
  body: unknown,
  path: string[],
): MockApiResult | null {
  if (id !== MOCK_REVENUECAT_TIER_ID) return null;
  if (typeof body !== "object" || body === null) return null;
  const fields = body as Record<string, unknown>;
  const off =
    "is_active" in fields &&
    fields.is_active !== true &&
    fields.is_active !== "true";
  if (!off) return null;
  return jsonErr(409, {
    statusCode: 409,
    message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE,
    code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
    timestamp: new Date().toISOString(),
    path: `/${path.join("/")}`,
  });
}

function paginate<T>(items: T[], page = 1, limit = 10) {
  const p = Math.max(1, page);
  const l = Math.min(100, Math.max(1, limit));
  const start = (p - 1) * l;
  return {
    data: items.slice(start, start + l),
    page: p,
    limit: l,
    total: items.length,
    totalPages: Math.ceil(items.length / l),
  };
}

export type CreditTier = "bronze" | "silver" | "gold" | "platinum";

export type CreditScoreRow = {
  userId: string;
  userName: string;
  email: string;
  currentScore: number;
  tier: CreditTier;
  lastUpdated: string;
  history: { date: string; score: number }[];
  factors: { name: string; weight: number; contribution: number }[];
};

function buildCreditRows(): CreditScoreRow[] {
  return mockUsers.slice(0, 80).map((u, i) => {
    const base = u.creditScore ?? 200 + ((i * 13) % 650);
    const history = Array.from({ length: 12 }, (_, m) => {
      const d = new Date();
      d.setMonth(d.getMonth() - (11 - m));
      return {
        date: d.toISOString().slice(0, 10),
        score: Math.max(0, base - 20 + ((m * 3) % 40)),
      };
    });
    return {
      userId: u._id,
      userName: u.username,
      email: u.email,
      currentScore: base,
      tier: tierFromScore(base),
      lastUpdated: new Date().toISOString(),
      history,
      factors: [
        { name: "Transactions", weight: 0.4, contribution: base * 0.4 },
        { name: "Referrals", weight: 0.35, contribution: base * 0.25 },
        { name: "Membership tenure", weight: 0.25, contribution: base * 0.2 },
      ],
    };
  });
}

let creditScoreRows = buildCreditRows();
let scoringConfig = {
  transactionWeight: 40,
  referralWeight: 35,
  membershipWeight: 25,
  tiers: [
    { name: "bronze", min: 0, max: 299 },
    { name: "silver", min: 300, max: 599 },
    { name: "gold", min: 600, max: 799 },
    { name: "platinum", min: 800, max: 1000 },
  ],
};
/**
 * #4070: a stored `creditscoreaudits` row, as
 * `GET /admin/credit-scores/:userId/audit` answers it (snake_case, newest
 * first), so mock mode exercises the admin's translation instead of hiding a
 * mismatch. Pinned to the API schema by creditScoreReads.contract-parity.test.ts.
 */
type MockCreditAuditRow = {
  _id: string;
  user_id: string;
  previous_score: number;
  new_score: number;
  previous_tier: string;
  new_tier: string;
  change_type: "manual_override" | "calculated";
  reason: string;
  admin_id: string | null;
  admin_label: string | null;
  admin_role: string | null;
  score_breakdown: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
};
const creditAuditByUser: Record<string, MockCreditAuditRow[]> = {};

/** The mock's signed-in admin, as the API reads it from the session. */
const MOCK_CREDIT_ADMIN = {
  id: "66f0c0ffee0000000000a001",
  label: "verified-admin",
  role: "superadmin",
} as const;

/** The API stores tier names capitalised ("Gold"). */
function apiTierName(tier: string): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

/**
 * #4070: the API's own answer for `GET /admin/credit-scores/:userId`
 * (credit-scores.service.ts `getUserDetail`). `history` and `factors` are
 * mock-only, declared in creditScoreReads.contract-parity.test.ts.
 */
function creditDetailAsApi(row: CreditScoreRow) {
  return {
    user: {
      _id: row.userId,
      email: row.email,
      username: row.userName,
      credit_score: row.currentScore,
      credit_tier: apiTierName(row.tier),
      createdAt: mockUsers.find((u) => u._id === row.userId)?.createdAt ?? "",
    },
    breakdown: {
      conversion_count: 0,
      total_spend: 0,
      referral_count: 0,
      account_age_days: 0,
      weighted_conversion: 0,
      weighted_spend: 0,
      weighted_referral: 0,
      weighted_age: 0,
      raw_total: row.currentScore / 1000,
      final_score: row.currentScore,
    },
    history: row.history,
    factors: row.factors,
  };
}

type MembershipTier = {
  id: string;
  name: string;
  description: string;
  monthlyPrice: number;
  annualPrice: number;
  color: string;
  icon: string;
  benefits: { icon: string; label: string }[];
  cashbackRate: number;
  maxCashbackPerMonth: number;
  isActive: boolean;
  memberCount: number;
};

let membershipTiers: MembershipTier[] = [
  {
    id: "tier_basic",
    name: "Basic",
    description: "Starter cashback",
    monthlyPrice: 0,
    annualPrice: 0,
    color: "#64748b",
    icon: "star",
    benefits: [{ icon: "percent", label: "Base cashback" }],
    cashbackRate: 5,
    maxCashbackPerMonth: 5000,
    isActive: true,
    memberCount: 420,
  },
  {
    id: "tier_plus",
    name: "GoGoPass Plus",
    description: "Premium boost",
    monthlyPrice: 149,
    annualPrice: 1490,
    color: "#ec4899", // pink-500 — matches the GoGoPass Plus tag
    icon: "crown",
    benefits: [
      { icon: "bolt", label: "20% boost" },
      { icon: "wallet", label: "Higher monthly cap" },
    ],
    cashbackRate: 8,
    maxCashbackPerMonth: 200000,
    isActive: true,
    memberCount: 88,
  },
];

type UserMembership = {
  userId: string;
  userName: string;
  email: string;
  tierId: string;
  tierName: string;
  startDate: string;
  expiryDate: string;
  autoRenew: boolean;
  status: "active" | "expired" | "cancelled" | "pending" | "paused";
};

let userMemberships: UserMembership[] = mockUsers.slice(0, 35).map((u, i) => ({
  userId: u._id,
  userName: u.username,
  email: u.email,
  tierId: i % 3 === 0 ? "tier_plus" : "tier_basic",
  tierName: i % 3 === 0 ? "GoGoPass Plus" : "Basic",
  startDate: new Date(Date.now() - i * 86400000 * 4).toISOString().slice(0, 10),
  expiryDate: new Date(Date.now() + (90 - i) * 86400000)
    .toISOString()
    .slice(0, 10),
  autoRenew: i % 2 === 0,
  status: i % 11 === 0 ? "pending" : i % 13 === 0 ? "cancelled" : "active",
}));

/*
 * Members › Subscription (#5286), in the Nest API's shapes: snake_case lean
 * documents with `_id`, plans read with their `subscriber_count`, and rows
 * with `user_id` / `plan_id` populated as the service selects them. Pinned by
 * `app/api/mock/subscription.contract-parity.test.ts`.
 */
type MockBillingCycle = "monthly" | "quarterly" | "yearly";

type MockSubscriptionPlan = {
  _id: string;
  name: string;
  description: string;
  price: number;
  currency: string;
  billing_cycle: MockBillingCycle;
  features: string[];
  trial_days: number;
  is_active: boolean;
  createdAt: string;
  updatedAt: string;
};

type MockSubscriptionStatus = "active" | "paused" | "cancelled" | "expired";

type MockSubscription = {
  _id: string;
  user_id: string;
  plan_id: string;
  status: MockSubscriptionStatus;
  current_period_start: string;
  current_period_end: string;
  paused_at: string | null;
  cancelled_at: string | null;
  createdAt: string;
  updatedAt: string;
};

const MOCK_PLAN_MONTHLY_ID = "64f1a2b3c4d5e6f7a8b9c001";
const MOCK_PLAN_ANNUAL_ID = "64f1a2b3c4d5e6f7a8b9c002";
const MOCK_SUBSCRIPTIONS_STARTED = "2026-06-01T00:00:00.000Z";

let subscriptionPlans: MockSubscriptionPlan[] = [
  {
    _id: MOCK_PLAN_MONTHLY_ID,
    name: "Monthly Premium",
    description: "Premium cashback, billed every month.",
    price: 149,
    currency: "THB",
    billing_cycle: "monthly",
    features: ["cashback", "quests", "premium_offers"],
    trial_days: 7,
    is_active: true,
    createdAt: MOCK_SUBSCRIPTIONS_STARTED,
    updatedAt: MOCK_SUBSCRIPTIONS_STARTED,
  },
  {
    _id: MOCK_PLAN_ANNUAL_ID,
    name: "Annual Premium",
    description: "Premium cashback, billed once a year.",
    price: 1490,
    currency: "THB",
    billing_cycle: "yearly",
    features: ["cashback", "quests", "premium_offers"],
    trial_days: 14,
    is_active: true,
    createdAt: MOCK_SUBSCRIPTIONS_STARTED,
    updatedAt: MOCK_SUBSCRIPTIONS_STARTED,
  },
];

const mockIsoDay = (offsetDays: number) =>
  new Date(Date.now() + offsetDays * 86400000).toISOString();

// Derive subscription records from each user's `subscriptionPlan` (the single
// source the Users table and user-info page read), so the subscription module,
// the Users table, and the per-user Benefits section all agree on who is subscribed.
let subscriptions: MockSubscription[] = mockUsers
  .filter((u) => u.subscriptionPlan)
  .map((u, i) => {
    const status: MockSubscriptionStatus =
      i % 11 === 0
        ? "expired"
        : i % 9 === 0
          ? "cancelled"
          : i % 7 === 0
            ? "paused"
            : "active";
    const isMonthly = u.subscriptionPlan === "Monthly Premium";
    const start = mockIsoDay(-i * 6);
    return {
      _id: `sub_${u._id}`,
      user_id: u._id,
      plan_id: isMonthly ? MOCK_PLAN_MONTHLY_ID : MOCK_PLAN_ANNUAL_ID,
      status,
      current_period_start: start,
      current_period_end:
        status === "expired" ? mockIsoDay(-1 - i) : mockIsoDay(15 + i),
      paused_at: status === "paused" ? mockIsoDay(-2) : null,
      cancelled_at: status === "cancelled" ? mockIsoDay(-3) : null,
      createdAt: start,
      updatedAt: start,
    };
  });

/** `.populate('user_id', …)`: the fields the service selects, `_id` first. */
function mockSubscriber(userId: string, withMarket: boolean) {
  const user = mockUsers.find((u) => u._id === userId);
  if (!user) return null;
  return {
    _id: user._id,
    email: user.email,
    username: user.username,
    ...(withMarket ? { market: user.country } : {}),
  };
}

/** `.populate('plan_id', …)`: the list's fields, or the detail's wider set. */
function mockSubscribedPlan(planId: string, detail: boolean) {
  const plan = subscriptionPlans.find((p) => p._id === planId);
  if (!plan) return null;
  return {
    _id: plan._id,
    name: plan.name,
    ...(detail ? { description: plan.description } : {}),
    price: plan.price,
    currency: plan.currency,
    billing_cycle: plan.billing_cycle,
    ...(detail ? { features: plan.features } : {}),
  };
}

function mockSubscriptionRead(row: MockSubscription, detail: boolean) {
  return {
    ...row,
    user_id: mockSubscriber(row.user_id, detail),
    plan_id: mockSubscribedPlan(row.plan_id, detail),
  };
}

/** The create and update DTOs' fields: anything else is a 400, as on the API. */
const MOCK_PLAN_FIELDS = [
  "name",
  "description",
  "price",
  "currency",
  "billing_cycle",
  "features",
  "trial_days",
  "is_active",
] as const;

function mockPlanRefusal(body: Record<string, unknown>): string | null {
  const unknown = Object.keys(body).filter(
    (key) => !(MOCK_PLAN_FIELDS as readonly string[]).includes(key),
  );
  return unknown.length > 0 ? `property ${unknown[0]} should not exist` : null;
}

type ReferralRow = {
  id: string;
  _id: string;
  username: string;
  referred_by: string;
  referrer_username: string;
  createdAt: string;
  conversions: number;
  earned: number;
};

/*
 * Shaped exactly like `GET /admin/referrals`, snake_case and all. A mock that
 * spoke the UI's own vocabulary is how this table came to render blank columns
 * against the real API while looking perfect locally (#2604).
 *
 * One row is one invited FRIEND, so `_id` is the friend and `referred_by` the
 * inviter. Earnings track the conversions: roughly 32 a purchase, and a friend
 * who has bought nothing has earned nothing.
 */
/**
 * The paying limit the table prints under each count. Mirrors the shipped
 * default in the API's `referral-reward-settings.ts`; it is a fixed number here
 * because the reward record lives in the other mock module and importing it
 * back would close an import cycle.
 */
const MOCK_MAX_CONVERSIONS = 10;

let referrals: ReferralRow[] = mockUsers.slice(0, 25).map((u, i) => {
  const inviter = mockUsers[i + 1] ?? mockUsers[0];
  const conversions = i % 7 === 0 ? 0 : ((i * 3) % 11) + 1;
  return {
    id: `ref_${i + 1}`,
    _id: u._id,
    username: u.username,
    referred_by: inviter._id,
    referrer_username: inviter.username,
    createdAt: new Date(Date.now() - i * 86400000 * 2).toISOString(),
    conversions,
    earned: conversions * 32,
  };
});

/*
 * The sub-page's own friend list, deliberately SEPARATE from `referrals` above.
 *
 * The main table's fixture is a chain — every member invited exactly one person
 * — so a tab about "how many friends has this member invited" would be a
 * permanent one-row table and the layout could never be judged. The owner asked
 * for a populated tab without changing what the main table shows (2026-09-12),
 * so these friends carry ids of their own (`u2f1`) and appear on no other
 * screen. Nothing here reaches the main list.
 */
/*
 * How many friends each member has, by their position in the list. No zero:
 * the owner reviews this tab on the mock, and a member with none renders a
 * page with nothing on it to judge (2026-09-13). Two entries run past ten so
 * the pagination bar is part of what gets reviewed.
 */
const SUBPAGE_FRIEND_COUNTS = [5, 3, 8, 7, 2, 14, 4, 6, 11, 3];

/** A stable six-character invite code, the shape the API allocates. */
function mockReferralCode(userId: string): string {
  const raw = userId.replace(/[^a-z0-9]/gi, "").toUpperCase();
  return `GG${raw}000000`.slice(0, 6);
}

function subPageFriends(inviterId: string): ReferralRow[] {
  const index = mockUsers.findIndex((u) => u._id === inviterId);
  if (index < 0) return [];
  const count = SUBPAGE_FRIEND_COUNTS[index % SUBPAGE_FRIEND_COUNTS.length];
  return Array.from({ length: count }, (_, i) => {
    /*
     * Borrows another member's NAME for readability, but never their id: an
     * overlapping id would make this tab and the main table two answers about
     * one person, which is the drift both screens exist to avoid.
     *
     * Starts two along rather than one, because the main list's chain has each
     * member invited by their immediate neighbour — at +1 the same name showed
     * up as both "invited by" and a friend on the same screen.
     */
    const named = mockUsers[(index + i + 2) % mockUsers.length];
    const conversions = (index + i * 3) % 11;
    return {
      id: `subref_${inviterId}_${i + 1}`,
      _id: `${inviterId}f${i + 1}`,
      username: named.username,
      referred_by: inviterId,
      referrer_username: mockUsers[index].username,
      createdAt: new Date(Date.now() - (i + 1) * 86400000 * 5).toISOString(),
      conversions,
      earned: conversions * 32,
    };
  });
}

/**
 * The Referrals tab's search and filters on one mock friend (#4067), read the
 * way the API reads them: a name or a whole friend id, the paid conversions
 * against the paying limit, and the Bangkok day the friend joined on or after.
 * The tiles still describe every friend, as the API's own totals do.
 */
function mockFriendMatches(
  friend: ReferralRow,
  search: string,
  params: URLSearchParams,
): boolean {
  const needle = search.toLowerCase();
  if (
    needle &&
    !friend.username.toLowerCase().includes(needle) &&
    friend._id !== search
  ) {
    return false;
  }
  const band = params.get("conversions") ?? "";
  const friendBand =
    friend.conversions <= 0
      ? "none"
      : friend.conversions >= MOCK_MAX_CONVERSIONS
        ? "at_limit"
        : "under_limit";
  if (band && band !== friendBand) return false;
  const since = Date.parse(`${params.get("joined_from") ?? ""}T00:00:00+07:00`);
  return !Number.isFinite(since) || Date.parse(friend.createdAt) >= since;
}

/*
 * The payout ledger's rows (#2605). Built from the main table's referrals so a
 * payment always points at a pair that exists on screen elsewhere — a ledger
 * naming people the rest of admin has never heard of is not a rehearsal of
 * anything.
 *
 * In production this list is EMPTY: the payout engine is gated off and nothing
 * has been paid. The mock is populated so the screen can be reviewed at all;
 * the empty state is what production will actually show on day one.
 */
type PayoutRow = {
  _id: string;
  /** Where the bonus stands (#3484 S2b): the API's state word. */
  state: "paid" | "pending" | "voided";
  /** 18B (#4812, R119): set only on a paid bonus the clawback took back. */
  taken_back?: "open" | "final";
  /** When the bonus was paid, or null unless it is paid. */
  paid_at: string | null;
  /** When the bonus was minted: the day a waiting or voided one is filtered by. */
  created_at: string;
  conversion_id: number;
  inviter: { _id: string; username: string };
  friend: { _id: string; username: string };
  bonus: number;
  /** #4361: the currency its bonus row was credited in; null if unreadable. */
  bonus_currency: string | null;
};

/** The day a row is filtered and ordered by: its paid day when it is paid (M1). */
function payoutDay(row: PayoutRow): string {
  return row.state === "paid" && row.paid_at ? row.paid_at : row.created_at;
}

/*
 * 18B (#4812, R119): two paid bonuses the clawback took back, on the friend who
 * already carries the waiting and voided samples, so the ledger, that
 * friend's receipt and the insights all show both. The second paid bonus is
 * still open (it can be given back); the third is final (the friend's order
 * ended rejected, so its slot is freed). Both stay paid and in every total,
 * as the API keeps them (founder, R119).
 */
function mockTakenBack(
  friendId: string,
  index: number,
): { taken_back?: "open" | "final" } {
  const sample = referrals.find((friend) => friend.conversions > 0);
  if (!sample || sample._id !== friendId) return {};
  if (index === 1) return { taken_back: "open" };
  if (index === 2) return { taken_back: "final" };
  return {};
}

function payoutLedger(): PayoutRow[] {
  const out: PayoutRow[] = [];
  for (const friend of referrals) {
    for (let i = 0; i < friend.conversions; i += 1) {
      out.push({
        _id: `pay_${friend._id}_${i + 1}`,
        // Counting back from today, like the receipt: conversions dated in the
        // future made the newest-first ordering look broken when it was the
        // data that was wrong.
        state: "paid",
        ...mockTakenBack(friend._id, i),
        paid_at: new Date(
          Date.now() - (out.length + 1) * 86400000,
        ).toISOString(),
        created_at: new Date(
          Date.now() - (out.length + 3) * 86400000,
        ).toISOString(),
        conversion_id: 4419023 - out.length * 1731,
        inviter: {
          _id: friend.referred_by,
          username: friend.referrer_username,
        },
        friend: { _id: friend._id, username: friend.username },
        bonus: 32,
        // #4361: every mock bonus is THB, as production's would be.
        bonus_currency: "THB",
      });
    }
  }
  // A waiting bonus and a voided one, so the ledger shows every state (L6). Neither
  // is paid, so each carries no paid day and is filtered by when it was minted.
  const sample = referrals.find((friend) => friend.conversions > 0);
  if (sample) {
    const inviter = {
      _id: sample.referred_by,
      username: sample.referrer_username,
    };
    const friend = { _id: sample._id, username: sample.username };
    out.push(
      {
        _id: "pay_waiting_1",
        state: "pending",
        paid_at: null,
        created_at: new Date(Date.now() - 86400000).toISOString(),
        conversion_id: 4419023 - out.length * 1731,
        inviter,
        friend,
        bonus: 32,
        bonus_currency: "THB",
      },
      {
        _id: "pay_voided_1",
        state: "voided",
        paid_at: null,
        created_at: new Date(Date.now() - 5 * 86400000).toISOString(),
        conversion_id: 4419023 - (out.length + 1) * 1731,
        inviter,
        friend,
        bonus: 32,
        bonus_currency: "THB",
      },
    );
  }
  // Newest first, by the day each row is filtered by, as the API sorts it.
  return out.sort((a, b) => payoutDay(b).localeCompare(payoutDay(a)));
}

/**
 * The insights panel's window, in the API's own range vocabulary (#2609).
 *
 * ISO strings rather than Dates because every mock fixture above already stores
 * its timestamps that way, and string comparison orders ISO-8601 correctly.
 * Bangkok's offset is deliberately ignored here — the real parser cuts on
 * Bangkok days, and reproducing that in the mock would be a second
 * implementation to keep in step for no gain on a screen nobody reconciles.
 */
function mockInsightWindow(raw: string | null): {
  range: string;
  from: string;
  to: string;
} {
  const requested = raw?.trim() || "30d";
  const now = Date.now();
  const custom = /^custom:(\d{4}-\d{2}-\d{2}):(\d{4}-\d{2}-\d{2})$/.exec(
    requested,
  );
  if (custom) {
    return {
      range: requested,
      from: `${custom[1]}T00:00:00.000Z`,
      to: `${custom[2]}T23:59:59.999Z`,
    };
  }
  if (requested === "all") {
    return {
      range: "all",
      from: new Date(0).toISOString(),
      to: new Date(now).toISOString(),
    };
  }
  const days = requested === "7d" ? 7 : requested === "90d" ? 90 : 30;
  return {
    range: ["7d", "30d", "90d"].includes(requested) ? requested : "30d",
    from: new Date(now - days * 86400000).toISOString(),
    to: new Date(now).toISOString(),
  };
}

/** Either list — the receipt is opened from both screens by friend id. */
function findReferralRow(friendId: string): ReferralRow | undefined {
  const listed = referrals.find((r) => r._id === friendId);
  if (listed) return listed;
  const inviterId = friendId.split("f")[0];
  return subPageFriends(inviterId).find((r) => r._id === friendId);
}

type MissingClaim = {
  id: string;
  userId: string;
  userName: string;
  email: string;
  phone: string;
  merchantId: string;
  merchantName: string;
  orderId: string;
  orderAmount: number;
  purchaseDate: string;
  expectedCashback: number;
  overrideCashback: number | null;
  submittedDate: string;
  remarks: string;
  status: MissingOrderStatus;
  assignedTo: string | null;
  evidence: string[];
  notes: {
    adminId: string;
    adminName: string;
    note: string;
    timestamp: string;
  }[];
  rejectionReason: string | null;
  partnerSubmittedAt?: string | null;
  partnerSubmittedByName?: string | null;
  offerSource?: string;
};

let missingClaims: MissingClaim[] = Array.from({ length: 18 }, (_, i) => ({
  id: `moc_${100 + i}`,
  userId: mockUsers[i]._id,
  userName: mockUsers[i].username,
  email: mockUsers[i].email,
  phone: mockUsers[i].mobile,
  merchantId: `merch_${i}`,
  merchantName: ["GadgetHub", "StyleMart", "StayPlus"][i % 3],
  orderId: `ORD-${100000 + i * 37}`,
  orderAmount: 500 + i * 120,
  purchaseDate: new Date(Date.now() - (i + 3) * 86400000).toISOString(),
  expectedCashback: 25 + i * 5,
  overrideCashback: null,
  submittedDate: new Date(Date.now() - i * 86400000).toISOString(),
  remarks: [
    "Cashback didn't post after my purchase",
    "Order shows complete but no tracking",
    "",
  ][i % 3],
  status: ["pending", "approved", "rejected"][i % 3] as MissingClaim["status"],
  assignedTo: i % 2 === 0 ? "a1" : null,
  evidence: ["/images/merchant-logos/gadgethub-th.png"],
  notes: [],
  rejectionReason: i % 3 === 2 && i % 2 === 0 ? "Insufficient evidence" : null,
  offerSource: "involve",
}));

/**
 * #3115 (D27): Submitted and sent to the partner 30 or more days ago. The
 * mock has no partner-record sync, so no mock claim has a partner record.
 */
function isMockNoAnswer(claim: MissingClaim): boolean {
  if (claim.status !== "under_review" || !claim.partnerSubmittedAt) {
    return false;
  }
  const sent = Date.parse(claim.partnerSubmittedAt);
  return Number.isFinite(sent) && sent <= Date.now() - 30 * 86_400_000;
}

type WalletRow = {
  userId: string;
  userName: string;
  email: string;
  ggcBalance: number;
  cashbackBalance: number;
  pointsBalance: number;
  status: "active" | "frozen";
  lastActivity: string;
};

let wallets: WalletRow[] = mockUsers.slice(0, 40).map((u, i) => ({
  userId: u._id,
  userName: u.username,
  email: u.email,
  ggcBalance: 100 + i * 17,
  cashbackBalance: 50 + i * 23,
  pointsBalance: 200 + i * 5,
  status: i % 15 === 0 ? "frozen" : "active",
  lastActivity: new Date(Date.now() - i * 3600000).toISOString(),
}));

const walletAdjustments: Record<
  string,
  {
    walletId: string;
    type: "credit" | "debit";
    amount: number;
    currency: string;
    reason: string;
    adminId: string;
    timestamp: string;
    /** #3483: the one reward record. */
    reward_kind?: string;
    reference?: string;
  }[]
> = {};

/** #3479: per-member freeze log, newest first, like the API's freeze-log. */
const walletFreezeLog: Record<
  string,
  {
    occurred_at: string;
    action: "wallet.frozen" | "wallet.unfrozen";
    reason: string | null;
    actor_label: string | null;
    actor_role: string | null;
  }[]
> = {};

type TxRow = {
  id: string;
  userId: string;
  userName: string;
  merchantId: string;
  merchantName: string;
  amount: number;
  cashbackEarned: number;
  type: "purchase" | "refund" | "adjustment" | "transfer";
  paymentMethod: string;
  status: "completed" | "pending" | "failed" | "disputed";
  date: string;
  metadata: Record<string, unknown>;
  isFlagged: boolean;
  flagReason: string | null;
};

let transactions: TxRow[] = Array.from({ length: 60 }, (_, i) => ({
  id: `tx_${2000 + i}`,
  userId: mockUsers[i % 30]._id,
  userName: mockUsers[i % 30].username,
  merchantId: `m_${i % 5}`,
  merchantName: ["GadgetHub", "StyleMart", "StayPlus", "FoodMart", "TechWorld"][
    i % 5
  ],
  amount: 200 + i * 45,
  cashbackEarned: 10 + (i % 8) * 3,
  type: (["purchase", "refund", "adjustment", "transfer"] as const)[i % 4],
  paymentMethod: i % 2 === 0 ? "card" : "wallet",
  status: (["completed", "pending", "failed", "disputed"] as const)[
    i % 6 === 0 ? 3 : 0
  ],
  date: new Date(Date.now() - i * 7200000).toISOString(),
  metadata: { channel: "app" },
  isFlagged: i % 11 === 0,
  flagReason: i % 11 === 0 ? "User dispute" : null,
}));

type DiscoverType =
  "hero_banner" | "featured_merchant" | "featured_category" | "trending_offer";

type DiscoverItem = {
  id: string;
  referenceId: string;
  displayOrder: number;
  imageUrl: string;
  title: string;
  subtitle?: string;
  ctaLink?: string;
  startDate: string;
  endDate: string;
  isActive: boolean;
};

const discoverItems: Record<DiscoverType, DiscoverItem[]> = {
  hero_banner: [
    {
      id: "db1",
      referenceId: "hero1",
      displayOrder: 0,
      imageUrl: "/images/merchant-logos/stayplus-travel.png",
      title: "Travel week",
      subtitle: "Extra cashback",
      ctaLink: "/discover",
      startDate: "2026-01-01",
      endDate: "2026-12-31",
      isActive: true,
    },
  ],
  featured_merchant: [
    {
      id: "dm1",
      referenceId: "o1",
      displayOrder: 0,
      imageUrl: "/images/merchant-logos/gadgethub-th.png",
      title: "GadgetHub",
      ctaLink: "/brands/o1",
      startDate: "2026-04-01",
      endDate: "2026-06-30",
      isActive: true,
    },
  ],
  featured_category: [
    {
      id: "dc1",
      referenceId: "cat1",
      displayOrder: 0,
      imageUrl: "/images/merchant-logos/stylemart-id.png",
      title: "Fashion",
      startDate: "2026-04-01",
      endDate: "2026-12-31",
      isActive: true,
    },
  ],
  trending_offer: [
    {
      id: "dt1",
      referenceId: "o2",
      displayOrder: 0,
      imageUrl: "/images/merchant-logos/gadgethub-th.png",
      title: "Top offer",
      startDate: "2026-04-01",
      endDate: "2026-05-01",
      isActive: true,
    },
  ],
};

type FeaturedTerm = {
  id: string;
  keyword: string;
  targetType: "merchant" | "category" | "offer";
  targetId: string;
  targetName: string;
  displayOrder: number;
  isActive: boolean;
};

let featuredTerms: FeaturedTerm[] = [
  {
    id: "ft1",
    keyword: "hotel",
    targetType: "merchant",
    targetId: "m1",
    targetName: "StayPlus",
    displayOrder: 0,
    isActive: true,
  },
];

type BoostRule = {
  id: string;
  targetType: "merchant" | "category" | "offer";
  targetId: string;
  targetName: string;
  boostScore: number;
  isActive: boolean;
  expiryDate: string | null;
};

let boostRules: BoostRule[] = [
  {
    id: "br1",
    targetType: "offer",
    targetId: "o1",
    targetName: "GadgetHub CPS",
    boostScore: 5,
    isActive: true,
    expiryDate: "2026-12-31",
  },
];

type BlackRow = {
  id: string;
  keyword: string;
  addedBy: string;
  addedDate: string;
  notes: string;
};

let blacklist: BlackRow[] = [
  {
    id: "bl1",
    keyword: "scam",
    addedBy: "a1",
    addedDate: "2026-03-01",
    notes: "Fraud pattern",
  },
];

type SearchRuleRow = {
  id: string;
  offer_id: string;
  offer_name?: string;
  treatment: "pinned" | "boost" | "blocked";
  keywords: string[];
  weight?: number;
  is_active: boolean;
  createdAt: string;
  updatedAt: string;
};

let searchRules: SearchRuleRow[] = [
  {
    id: "sr1",
    offer_id: "o1",
    offer_name: "GadgetHub CPS",
    treatment: "boost",
    keywords: [],
    weight: 5,
    is_active: true,
    createdAt: "2026-04-01T00:00:00.000Z",
    updatedAt: "2026-04-01T00:00:00.000Z",
  },
];

function filterCreditRows(
  search: string,
  tier: string,
  minS: number,
  maxS: number,
): CreditScoreRow[] {
  return creditScoreRows.filter((r) => {
    if (search) {
      const s = search.toLowerCase();
      if (
        !r.email.toLowerCase().includes(s) &&
        !r.userName.toLowerCase().includes(s)
      )
        return false;
    }
    if (tier && r.tier !== tier) return false;
    if (Number.isFinite(minS) && r.currentScore < minS) return false;
    if (Number.isFinite(maxS) && r.currentScore > maxS) return false;
    return true;
  });
}

/*
 * Inviter repairs per member, in the API's own record shape (#2608). Each
 * member starts with one repair that was undone and one still in place, so the
 * Repair history shows both states and its Undo; writes here last until reload.
 */
type MockRepairRecord = {
  id: string;
  seq: number;
  action: "set" | "undo";
  friend_id: string;
  from_inviter: string | null;
  to_inviter: string | null;
  /** #4067: the inviter's username beside the id, as the API now sends it. */
  from_inviter_name: string;
  to_inviter_name: string;
  actor_label: string;
  reason: string;
  occurred_at: string;
  reverts: string | null;
  hash_ok: boolean;
  undone: boolean;
};

const mockRepairs = new Map<string, MockRepairRecord[]>();

function mockRepairRecord(
  friendId: string,
  seq: number,
  patch: Partial<MockRepairRecord>,
): MockRepairRecord {
  return {
    id: `repair_${friendId}_${seq}`,
    seq,
    action: "set",
    friend_id: friendId,
    from_inviter: null,
    to_inviter: null,
    from_inviter_name: "",
    to_inviter_name: "",
    actor_label: "admin@gogocash.co",
    reason: "",
    occurred_at: new Date().toISOString(),
    reverts: null,
    hash_ok: true,
    undone: false,
    ...patch,
  };
}

function mockRepairsFor(friendId: string): MockRepairRecord[] {
  const known = mockRepairs.get(friendId);
  if (known) return known;
  const first = mockRepairRecord(friendId, 1, {
    to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
    to_inviter_name: "Suda Rattana",
    actor_label: "nok.s",
    reason: "Ticket 4410 · wrong code given by support",
    occurred_at: "2026-09-20T09:40:00.000Z",
  });
  const seeded = [
    first,
    mockRepairRecord(friendId, 2, {
      action: "undo",
      from_inviter: first.to_inviter,
      from_inviter_name: first.to_inviter_name,
      actor_label: "nok.s",
      reason: "code belonged to another member",
      occurred_at: "2026-09-21T03:00:00.000Z",
      reverts: first.id,
    }),
    mockRepairRecord(friendId, 3, {
      to_inviter: "670a8b13c2d94e5f6a7b8c90",
      to_inviter_name: "Mali Thongdee",
      actor_label: "ploy.k",
      reason: "Ticket 4821 · member showed the invite message",
      occurred_at: "2026-10-02T04:15:00.000Z",
    }),
  ];
  mockRepairs.set(friendId, seeded);
  return seeded;
}

export function tryMockAdminFeaturesRequest(
  input: AdminFeatureMockInput,
): MockApiResult | null {
  const { method, path, searchParams, body } = input;
  const m = method.toUpperCase();
  if (path[0] !== "admin") return null;

  const page = parseInt(searchParams.get("page") || "1", 10);
  const limit = parseInt(searchParams.get("limit") || "10", 10);
  const search = (searchParams.get("search") || "").trim();

  /* ---------- Feature status (#2886): production's current state, all off ---------- */
  if (path[1] === "feature-status" && m === "GET" && path.length === 2) {
    return ok({
      features: [
        ["notification_campaign_sending", "Send notification campaigns"],
        [
          "quest_revisions",
          "Change a running quest's rewards (future revisions)",
        ],
        [
          "brand_affiliate_linking",
          "Link a brand to Involve or a tracking URL",
        ],
        ["missing_order_evidence", "Customer proof on missing-order claims"],
      ].map(([key, label]) => ({
        key,
        label,
        enabled: false,
        when_off: "Not available on this environment yet.",
      })),
    });
  }

  /* ---------- Member tracking links (#2882) ---------- */
  if (path[1] === "tracking-links" && m === "GET" && path.length === 2) {
    const userId = searchParams.get("userId");
    const s = search.toLowerCase();
    const rows = MOCK_TRACKING_LINKS.filter(
      (r) =>
        (!userId || r.user_id === userId) &&
        (!s ||
          r.user_id === search ||
          r.source === s ||
          r.email.toLowerCase().includes(s)),
    );
    return ok(paginate(rows, page, limit));
  }

  /* ---------- Member activity timeline (#3477) ---------- */
  if (
    path[1] === "members" &&
    path[2] &&
    path[3] === "activity" &&
    path.length === 4 &&
    m === "GET"
  ) {
    return ok(mockMemberActivity(searchParams));
  }

  /* ---------- Member GoGoPass billing (#4069) ---------- */
  // Mock mode has no ledger. The empty page is what the API returns while
  // recording is off: no rows, trial unknown, never an invented payment.
  if (
    path[1] === "members" &&
    path[2] &&
    path[3] === "billing" &&
    path.length === 4 &&
    m === "GET"
  ) {
    return ok({
      data: [],
      meta: { total: 0, page: 1, limit: 100, totalPages: 0 },
      trial: { status: "unknown", first_event_at: null },
      recording: false,
    });
  }

  /* ---------- Tracking liveness ---------- */
  if (path[1] === "tracking-liveness") {
    return mockTrackingLiveness(m, path, searchParams, body, page, limit);
  }

  /* ---------- Credit scores ---------- */
  if (path[1] === "credit-scores") {
    if (m === "GET" && path[2] === "config") {
      return ok(scoringConfig);
    }
    if (m === "PUT" && path[2] === "config") {
      const b = (body || {}) as Record<string, unknown>;
      if (typeof b.transactionWeight === "number")
        scoringConfig.transactionWeight = b.transactionWeight;
      if (typeof b.referralWeight === "number")
        scoringConfig.referralWeight = b.referralWeight;
      if (typeof b.membershipWeight === "number")
        scoringConfig.membershipWeight = b.membershipWeight;
      if (Array.isArray(b.tiers)) {
        scoringConfig.tiers = b.tiers as typeof scoringConfig.tiers;
      }
      return ok({ success: true, config: scoringConfig });
    }
    if (m === "GET" && path.length === 2) {
      const tier = (searchParams.get("tier") || "").trim();
      const minS = parseInt(searchParams.get("minScore") || "", 10);
      const maxS = parseInt(searchParams.get("maxScore") || "", 10);
      const filtered = filterCreditRows(
        search,
        tier,
        Number.isNaN(minS) ? -Infinity : minS,
        Number.isNaN(maxS) ? Infinity : maxS,
      );
      return ok(paginate(filtered, page, limit));
    }
    if (m === "GET" && path[2] && path[3] === "audit") {
      const uid = path[2];
      // The API answers the stored rows as a bare array, newest first.
      return ok(creditAuditByUser[uid] ?? []);
    }
    if (m === "GET" && path[2] && path[2] !== "config") {
      const uid = path[2];
      const row = creditScoreRows.find((x) => x.userId === uid);
      return row ? ok(creditDetailAsApi(row)) : ok(null);
    }
    if (m === "PUT" && path[3] === "override" && path[2]) {
      const uid = path[2];
      const b = (body || {}) as { newScore?: number; reason?: unknown };
      const row = creditScoreRows.find((x) => x.userId === uid);
      if (!row) return jsonErr(404, { message: "Not found" });
      // #4070: the API refuses a blank reason with 400 before any write.
      const reason = typeof b.reason === "string" ? b.reason.trim() : "";
      if (!reason) {
        return jsonErr(400, {
          statusCode: 400,
          message: "reason should not be empty",
        });
      }
      const from = row.currentScore;
      const fromTier = row.tier;
      const to = Math.max(0, Math.min(1000, Number(b.newScore ?? from)));
      row.currentScore = to;
      row.tier = tierFromScore(to);
      row.lastUpdated = new Date().toISOString();
      const now = new Date().toISOString();
      const entry: MockCreditAuditRow = {
        _id: `audit_${uid}_${(creditAuditByUser[uid]?.length ?? 0) + 1}`,
        user_id: uid,
        previous_score: from,
        new_score: to,
        previous_tier: apiTierName(fromTier),
        new_tier: apiTierName(row.tier),
        change_type: "manual_override",
        reason,
        admin_id: MOCK_CREDIT_ADMIN.id,
        admin_label: MOCK_CREDIT_ADMIN.label,
        admin_role: MOCK_CREDIT_ADMIN.role,
        score_breakdown: {},
        createdAt: now,
        updatedAt: now,
      };
      creditAuditByUser[uid] = [entry, ...(creditAuditByUser[uid] ?? [])];
      // The API answers the stored row.
      return ok(entry);
    }
    return null;
  }

  /* ---------- Membership ---------- */
  if (path[1] === "membership") {
    if (m === "GET" && path[2] === "stats") {
      const active = userMemberships.filter(
        (x) => x.status === "active",
      ).length;
      return ok({
        totalActiveMembers: active,
        revenueMtd: 482_000,
        churnRate: 2.1,
        newThisMonth: 42,
      });
    }
    if (m === "GET" && path[2] === "tiers")
      return ok({ data: membershipTiers });
    if (m === "POST" && path[2] === "tiers") {
      const notInDto = unknownTierFieldsRefusal(body, path);
      if (notInDto) return notInDto;
      const b = body as MembershipTier;
      const id = `tier_${Date.now()}`;
      const t = { ...b, id, memberCount: 0 };
      membershipTiers = [...membershipTiers, t];
      return ok(t);
    }
    if (m === "PUT" && path[2] === "tiers" && path[3]) {
      const id = path[3];
      const notInDto = unknownTierFieldsRefusal(body, path);
      if (notInDto) return notInDto;
      const refused = mappedTierOffRefusal(id, body, path);
      if (refused) return refused;
      const b = body as Partial<MembershipTier>;
      membershipTiers = membershipTiers.map((x) =>
        x.id === id ? { ...x, ...b, id } : x,
      );
      return ok(membershipTiers.find((x) => x.id === id));
    }
    if (m === "DELETE" && path[2] === "tiers" && path[3]) {
      membershipTiers = membershipTiers.filter((x) => x.id !== path[3]);
      return ok({ success: true });
    }
    if (m === "GET" && path[2] === "users") {
      let rows = [...userMemberships];
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter(
          (r) =>
            r.email.toLowerCase().includes(s) ||
            r.userName.toLowerCase().includes(s),
        );
      }
      const st = searchParams.get("status");
      if (st) {
        const allowed = st.split(",").map((s) => s.trim());
        rows = rows.filter((r) => allowed.includes(r.status));
      }
      const tid = searchParams.get("tierId");
      if (tid) rows = rows.filter((r) => r.tierId === tid);
      const ar = searchParams.get("autoRenew");
      if (ar === "true") rows = rows.filter((r) => r.autoRenew === true);
      else if (ar === "false") rows = rows.filter((r) => r.autoRenew === false);
      const sort = searchParams.get("sort");
      if (sort) rows = sortMembers(rows, sort as MemberSortKey);
      return ok(paginate(rows, page, limit));
    }
    if (m === "PUT" && path[2] === "users" && path[4] === "tier") {
      const uid = path[3];
      const b = body as { tierId?: string };
      const t = membershipTiers.find((x) => x.id === b.tierId);
      userMemberships = userMemberships.map((r) =>
        r.userId === uid && t ? { ...r, tierId: t.id, tierName: t.name } : r,
      );
      return ok({ success: true });
    }
    if (m === "PUT" && path[2] === "users" && path[4]) {
      const uid = path[3];
      const action = path[4];
      userMemberships = userMemberships.map((r) => {
        if (r.userId !== uid) return r;
        if (action === "cancel") return { ...r, status: "cancelled" as const };
        if (action === "pause") return { ...r, status: "paused" as const };
        if (action === "resume") return { ...r, status: "active" as const };
        if (action === "extend") {
          const days = Number((body as { days?: number }).days ?? 30);
          const d = new Date(r.expiryDate);
          d.setDate(d.getDate() + days);
          return { ...r, expiryDate: d.toISOString().slice(0, 10) };
        }
        return r;
      });
      return ok({ success: true });
    }
    return null;
  }

  /* ---------- Subscription (#5286): the Nest API's shapes ---------- */
  if (path[1] === "subscription") {
    if (m === "GET" && path[2] === "stats") {
      const byStatus: Record<string, number> = {};
      for (const row of subscriptions) {
        byStatus[row.status] = (byStatus[row.status] ?? 0) + 1;
      }
      return ok({
        by_status: byStatus,
        total_revenue: subscriptions
          .filter((row) => row.status === "active")
          .reduce(
            (total, row) =>
              total +
              (subscriptionPlans.find((p) => p._id === row.plan_id)?.price ??
                0),
            0,
          ),
      });
    }
    if (m === "GET" && path[2] === "plans") {
      return ok(
        [...subscriptionPlans]
          .sort((a, b) => a.price - b.price)
          .map((plan) => ({
            ...plan,
            subscriber_count: subscriptions.filter(
              (row) => row.plan_id === plan._id && row.status === "active",
            ).length,
          })),
      );
    }
    if (m === "POST" && path[2] === "plans") {
      const b = (body ?? {}) as Record<string, unknown>;
      const refusal = mockPlanRefusal(b);
      if (refusal) return jsonErr(400, { message: [refusal] });
      const now = new Date().toISOString();
      const plan: MockSubscriptionPlan = {
        _id: `64f1a2b3c4d5e6f7${String(Date.now()).slice(-8)}`,
        name: String(b.name ?? ""),
        description: String(b.description ?? ""),
        price: Number(b.price ?? 0),
        currency: typeof b.currency === "string" ? b.currency : "THB",
        billing_cycle: (b.billing_cycle as MockBillingCycle) ?? "monthly",
        features: Array.isArray(b.features) ? (b.features as string[]) : [],
        trial_days: Number(b.trial_days ?? 0),
        is_active: b.is_active !== false,
        createdAt: now,
        updatedAt: now,
      };
      subscriptionPlans = [...subscriptionPlans, plan];
      return ok(plan);
    }
    if (m === "PUT" && path[2] === "plans" && path[3]) {
      const id = path[3];
      const b = (body ?? {}) as Partial<MockSubscriptionPlan>;
      const refusal = mockPlanRefusal(b);
      if (refusal) return jsonErr(400, { message: [refusal] });
      subscriptionPlans = subscriptionPlans.map((x) =>
        x._id === id
          ? { ...x, ...b, _id: id, updatedAt: new Date().toISOString() }
          : x,
      );
      const plan = subscriptionPlans.find((x) => x._id === id);
      return plan
        ? ok(plan)
        : jsonErr(404, { message: `Plan ${id} not found` });
    }
    if (m === "DELETE" && path[2] === "plans" && path[3]) {
      subscriptionPlans = subscriptionPlans.filter((x) => x._id !== path[3]);
      return ok({ deleted: true });
    }
    if (m === "GET" && path[2] === "subscriptions" && !path[3]) {
      let rows = [...subscriptions];
      // As on the API: the search reads email and username only, and one
      // member's subscriptions are read by `userId` (#5514).
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter((r) => {
          const user = mockSubscriber(r.user_id, false);
          return (
            user?.username.toLowerCase().includes(s) ||
            user?.email.toLowerCase().includes(s)
          );
        });
      }
      const userId = searchParams.get("userId");
      if (userId) rows = rows.filter((r) => r.user_id === userId);
      const pst = searchParams.get("status");
      if (pst) rows = rows.filter((r) => r.status === pst);
      const planId = searchParams.get("planId");
      if (planId) rows = rows.filter((r) => r.plan_id === planId);
      const p = Math.max(1, page);
      // The API's page size when none is asked for is 20.
      const l = Math.min(
        100,
        Math.max(1, Number(searchParams.get("limit")) || 20),
      );
      return ok({
        data: rows
          .slice((p - 1) * l, p * l)
          .map((row) => mockSubscriptionRead(row, false)),
        meta: {
          total: rows.length,
          page: p,
          limit: l,
          totalPages: Math.ceil(rows.length / l),
        },
      });
    }
    if (m === "GET" && path[2] === "subscriptions" && path[3]) {
      const sub = subscriptions.find((s) => s._id === path[3]);
      if (!sub) {
        return jsonErr(404, { message: `Subscription ${path[3]} not found` });
      }
      return ok(mockSubscriptionRead(sub, true));
    }
    if (m === "PUT" && path[2] === "subscriptions" && path[4]) {
      const id = path[3];
      const action = path[4];
      const now = new Date().toISOString();
      subscriptions = subscriptions.map((s) => {
        if (s._id !== id) return s;
        if (action === "cancel") {
          return { ...s, status: "cancelled" as const, cancelled_at: now };
        }
        if (action === "pause") {
          return { ...s, status: "paused" as const, paused_at: now };
        }
        if (action === "resume") {
          return { ...s, status: "active" as const, paused_at: null };
        }
        if (action === "extend") {
          const days = Number((body as { days?: number }).days ?? 30);
          const d = new Date(s.current_period_end);
          d.setDate(d.getDate() + days);
          return { ...s, current_period_end: d.toISOString() };
        }
        return s;
      });
      const updated = subscriptions.find((s) => s._id === id);
      return updated
        ? ok(updated)
        : jsonErr(404, { message: `Subscription ${id} not found` });
    }
    return null;
  }

  /* ---------- Inviter repair (#2608), the member page's Repair history ---------- */
  if (path[1] === "referrals" && path[3] === "attribution-repairs" && path[2]) {
    const friendId = path[2];
    const records = mockRepairsFor(friendId);
    const inPlace = records.find(
      (r) => r.action === "set" && !records.some((u) => u.reverts === r.id),
    );
    if (m === "GET" && path.length === 4) return ok({ items: records });
    const input = (body ?? {}) as Record<string, unknown>;
    const inviter = String(input.inviter ?? "").trim();
    if (m === "POST" && path[4] === "preview") {
      // Only a MISSING inviter can be added, as on the API.
      return ok({
        friend: { id: friendId, username: "" },
        current_inviter: inPlace
          ? { id: inPlace.to_inviter, username: "" }
          : null,
        proposed_inviter: inviter ? { id: inviter, username: "" } : null,
        credited: { count: 0, total: 0 },
        allowed: !inPlace,
        blocked: inPlace
          ? {
              code: "inviter_already_recorded",
              message: "This member already has an inviter recorded.",
            }
          : null,
        effects: {
          pays_now: 0,
          future_paying_conversions: MOCK_MAX_CONVERSIONS,
          summary: [
            `${inviter} becomes the recorded inviter.`,
            "Nothing is paid now. Purchases already settled are not reopened.",
          ],
        },
      });
    }
    if (m === "POST" && path.length === 4) {
      if (String(input.reason ?? "").trim().length < 5) {
        return jsonErr(400, {
          message: "A reason of at least 5 characters is required.",
        });
      }
      records.push(
        mockRepairRecord(friendId, records.length + 1, {
          action: "set",
          to_inviter: inviter,
          to_inviter_name:
            mockUsers.find((u) => u._id === inviter)?.username ?? "",
          reason: String(input.reason).trim(),
        }),
      );
      return ok({ status: "applied" });
    }
  }
  if (
    path[1] === "referral-attribution-repairs" &&
    path[3] === "undo" &&
    m === "POST"
  ) {
    const reason = String(
      ((body ?? {}) as Record<string, unknown>).reason ?? "",
    ).trim();
    if (reason.length < 5) {
      return jsonErr(400, {
        message: "A reason of at least 5 characters is required.",
      });
    }
    for (const [friendId, records] of mockRepairs) {
      const original = records.find((r) => r.id === path[2]);
      if (!original) continue;
      if (records.some((r) => r.reverts === original.id)) {
        return ok({ status: "already_undone" });
      }
      records.push(
        mockRepairRecord(friendId, records.length + 1, {
          action: "undo",
          from_inviter: original.to_inviter,
          from_inviter_name: original.to_inviter_name,
          reason,
          reverts: original.id,
        }),
      );
      return ok({ status: "undone" });
    }
    return jsonErr(404, { message: "Repair not found" });
  }

  /* ---------- Referral ---------- */
  if (path[1] === "referrals") {
    if (m === "GET" && path.length === 2) {
      let rows = [...referrals];
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter(
          (r) =>
            r.referrer_username.toLowerCase().includes(s) ||
            r.username.toLowerCase().includes(s),
        );
      }
      // `{ data, meta }`, because that is what the API sends. The paying limit
      // rides along on every page — the table prints it under each count.
      const paged = paginate(rows, page, limit);
      return ok({
        data: paged.data,
        meta: {
          total: paged.total,
          page: paged.page,
          limit: paged.limit,
          totalPages: paged.totalPages,
          max_conversions: MOCK_MAX_CONVERSIONS,
        },
      });
    }
    if (m === "GET" && path[3] === "journey" && path[2]) {
      // How one friend arrived (A2), beside the receipt above. Illustrative,
      // like every other mock: the real endpoint reads a collection the mock
      // has no equivalent of. Shaped to exercise the two readings the panel has
      // to get right — a step reached with no time, and a step never reached.
      const friend = findReferralRow(path[2]);
      if (!friend) return jsonErr(404, { message: "User not found" });
      const landed = "2026-09-10T02:00:00.000Z";
      return ok({
        journeys: [
          {
            referral_code: "K7M2QX",
            device: "iphone",
            link_shape: "ref",
            consent_granted: true,
            first_seen_at: landed,
            last_seen_at: "2026-09-10T02:03:00.000Z",
            converted_at: "2026-09-10T02:03:00.000Z",
            stopped_at: "signup_completed",
            steps: [
              { step: "link_opened", reached: true, reached_at: landed },
              {
                step: "inviter_shown",
                reached: true,
                reached_at: "2026-09-10T02:00:02.000Z",
              },
              {
                step: "consent_shown",
                reached: true,
                reached_at: "2026-09-10T02:00:05.000Z",
              },
              { step: "consent_declined", reached: false, reached_at: null },
              { step: "consent_accepted", reached: true, reached_at: null },
              {
                step: "signup_started",
                reached: true,
                reached_at: "2026-09-10T02:01:40.000Z",
              },
              {
                step: "signup_completed",
                reached: true,
                reached_at: "2026-09-10T02:03:00.000Z",
              },
            ],
          },
        ],
      });
    }
    if (m === "GET" && path[3] === "receipt" && path[2]) {
      // Either list: the same pop-up opens from the main table and from the
      // Referrals tab on one member's page.
      const friend = findReferralRow(path[2]);
      if (!friend) return jsonErr(404, { message: "User not found" });
      const inviter = referrals.find((r) => r._id === friend.referred_by);
      /*
       * Lines that add up to the row's own figures, because the real thing
       * does: both come from the same payout records. A mock that invented
       * them would make a drifting total look normal.
       */
      /*
       * 214 at 15% is 32.1, which the engine floors to 32 — so the rounding
       * note the panel shows is true of this data too. A figure that rounded
       * UP here would have the mock contradicting the note beside it.
       *
       * Newest first, like the API, and counting back from today rather than
       * forward from the join date: conversions dated in the future made the
       * ordering look broken when it was the data that was wrong.
       */
      const lines = Array.from({ length: friend.conversions }, (_, i) => ({
        conversion_id: String(4419023 - i * 1731),
        state: "paid" as const,
        // 18B (#4812, R119): the same two taken-back bonuses the ledger shows.
        ...mockTakenBack(friend._id, i),
        paid_at: new Date(Date.now() - (i + 1) * 86400000 * 3).toISOString(),
        friend_received: 214,
        percent: 15,
        bonus: 32,
      }));
      return ok({
        inviter: {
          _id: friend.referred_by,
          username: inviter?.username ?? friend.referrer_username,
        },
        friend: {
          _id: friend._id,
          username: friend.username,
          createdAt: friend.createdAt,
        },
        max_conversions: MOCK_MAX_CONVERSIONS,
        lines,
        totals: {
          // As the API counts slots: every bonus but a voided one, and but a
          // final take-back, whose slot the clawback freed (18B, R119). Every
          // line here is paid, so the paid totals stay gross.
          slots: lines.filter((line) => line.taken_back !== "final").length,
          conversions: lines.length,
          friend_received: lines.length * 214,
          earned: friend.earned,
        },
      });
    }
    /*
     * `GET /admin/referrals/user/:userId` — the Referrals tab on one member's
     * own page. Shaped exactly like the API sends it, snake_case and all,
     * including the `{ data, meta }` envelope it shares with the main list.
     */
    if (m === "GET" && path[2] === "user" && path[3]) {
      const uid = path[3];
      const member = mockUsers.find((u) => u._id === uid);
      const friends = subPageFriends(uid);
      // Who invited THEM comes from the main list, which is where that fact
      // lives; this tab adds friends, it does not rewrite the chain.
      const ownRow = referrals.find((r) => r._id === uid);
      const paged = paginate(
        friends.filter((f) => mockFriendMatches(f, search, searchParams)),
        page,
        limit,
      );
      return ok({
        user: {
          _id: uid,
          username: member?.username ?? ownRow?.username ?? "",
          referral_code: mockReferralCode(uid),
        },
        invited_by: ownRow
          ? { _id: ownRow.referred_by, username: ownRow.referrer_username }
          : null,
        // Every friend, not the page — the tiles describe the whole
        // relationship, as the API's own totals do.
        totals: {
          friends: friends.length,
          conversions: friends.reduce((sum, f) => sum + f.conversions, 0),
          earned: friends.reduce((sum, f) => sum + f.earned, 0),
        },
        data: paged.data,
        meta: {
          total: paged.total,
          page: paged.page,
          limit: paged.limit,
          totalPages: paged.totalPages,
          max_conversions: MOCK_MAX_CONVERSIONS,
        },
      });
    }
    /*
     * Approve and Reject are gone, here and on the screen. They wrote to a
     * Point row with action 'referral' that nothing creates any more, and the
     * ids they were handed were user ids, which could never match one. Keeping
     * a mock for them would have gone on making dead buttons look alive.
     */
    return null;
  }

  /* ---------- Referral insights panel ---------- */
  if (path[1] === "referral-insights" && m === "GET") {
    const window = mockInsightWindow(searchParams.get("range"));
    const joined = referrals.filter(
      (r) => r.createdAt >= window.from && r.createdAt <= window.to,
    );
    const shopped = joined.filter((r) => r.conversions > 0).length;
    const bonusPaid = payoutLedger()
      // The Paid tile counts paid bonuses only, by the day each was paid (M1).
      .filter(
        (p) =>
          p.state === "paid" &&
          payoutDay(p) >= window.from &&
          payoutDay(p) <= window.to,
      )
      .reduce((sum, p) => sum + p.bonus, 0);
    // 18B (#4812, R119): how many of those THB bonuses the clawback took
    // back. They stay in bonus_paid, which is gross; sent only when there is
    // one.
    const takenBack = payoutLedger().filter(
      (p) =>
        p.state === "paid" &&
        p.taken_back !== undefined &&
        payoutDay(p) >= window.from &&
        payoutDay(p) <= window.to,
    ).length;

    return ok({
      range: window.range,
      currency: "THB",
      inviters: new Set(joined.map((r) => r.referred_by)).size,
      friends_joined: joined.length,
      friends_shopped: shopped,
      join_to_shop_percent: joined.length
        ? Math.round((shopped / joined.length) * 1000) / 10
        : null,
      bonus_paid: Math.round(bonusPaid * 100) / 100,
      /*
       * 18B (#4812, R119): one other currency, with one of its bonuses taken
       * back, so the tile's other-currency line and its count can be
       * reviewed. Illustrative, like the summary frames' USD item
       * (mockAdminV2Shared): the ledger's own bonuses stay THB, as
       * production's would be.
       */
      bonus_paid_other_currencies: [
        { currency: "USD", count: 2, amount: 3.5, taken_back_count: 1 },
      ],
      ...(takenBack > 0 ? { bonus_paid_taken_back: takenBack } : {}),
    });
  }

  /* ---------- Invite claims (A3) ---------- */
  if (path[1] === "referral-claims" && m === "GET") {
    // Illustrative, like every other mock. Two waiting so the queue is not a
    // single row, and one already settled so the decided view has something to
    // show without an operator having to decide first.
    const status = searchParams.get("status") ?? "pending";
    const waiting = [
      {
        id: "507f1f77bcf86cd799439044",
        claimant_id: "507f1f77bcf86cd799439022",
        claimant_name: "Kittipong R.",
        inviter_id: "507f1f77bcf86cd799439011",
        inviter_name: "Nattaporn S.",
        referral_code: "K7M2QX",
        status: "pending",
        filed_at: "2026-09-14T02:00:00.000Z",
        decided_at: null,
        decided_by: null,
        decided_reason: null,
      },
      {
        id: "507f1f77bcf86cd799439045",
        claimant_id: "507f1f77bcf86cd799439023",
        claimant_name: "Siriporn W.",
        inviter_id: "507f1f77bcf86cd799439012",
        inviter_name: "Anucha P.",
        referral_code: "4PLZ8N",
        status: "pending",
        filed_at: "2026-09-15T06:30:00.000Z",
        decided_at: null,
        decided_by: null,
        decided_reason: null,
      },
    ];
    const settled = [
      {
        id: "507f1f77bcf86cd799439046",
        claimant_id: "507f1f77bcf86cd799439024",
        claimant_name: "Thanaporn K.",
        inviter_id: "507f1f77bcf86cd799439013",
        inviter_name: "Somchai L.",
        referral_code: "M8XK2P",
        status: "rejected",
        filed_at: "2026-09-02T04:00:00.000Z",
        decided_at: "2026-09-03T08:15:00.000Z",
        decided_by: "ops@gogocash.co",
        decided_reason: "No evidence of an invitation.",
      },
    ];
    const items =
      status === "pending"
        ? waiting
        : settled.filter((row) => row.status === status);
    return ok({ items, total: items.length });
  }
  if (path[1] === "referral-claims" && path[3] === "decide" && m === "POST") {
    // The mock always settles. The refusal paths that matter — a friend who
    // gained an inviter while the claim waited — need real records to produce,
    // and inventing one here would teach an operator a shape the mock made up.
    return ok({ settled: true, status: "approved" });
  }

  /* ---------- Invite funnel ---------- */
  if (path[1] === "referral-funnel" && m === "GET") {
    const window = mockInsightWindow(searchParams.get("range"));
    /*
     * Illustrative, like every other mock: the real endpoint reads collections
     * the mock has no equivalent of. Shaped to exercise the readings the screen
     * has to get right — a step nobody reached, a device with no opens, and a
     * code that is dead in the wild.
     */
    const steps = [
      { step: "link_opened", reached: 1284, lost: null, lost_percent: null },
      { step: "inviter_shown", reached: 1097, lost: 187, lost_percent: 15 },
      { step: "consent_shown", reached: 1041, lost: 56, lost_percent: 5 },
      { step: "consent_declined", reached: 318, lost: 723, lost_percent: 69 },
      { step: "consent_accepted", reached: 612, lost: 0, lost_percent: 0 },
      { step: "signup_started", reached: 548, lost: 64, lost_percent: 10 },
      { step: "signup_completed", reached: 431, lost: 117, lost_percent: 21 },
    ];
    return ok({
      range: window.range,
      steps,
      devices: [
        { device: "iphone", opened: 604, joined: 236, join_percent: 39 },
        { device: "samsung", opened: 331, joined: 87, join_percent: 26 },
        { device: "android", opened: 214, joined: 61, join_percent: 29 },
        { device: "windows", opened: 51, joined: 20, join_percent: 39 },
        { device: "ipad", opened: 47, joined: 19, join_percent: 40 },
        { device: "mac", opened: 28, joined: 8, join_percent: 29 },
        { device: "unknown", opened: 9, joined: 0, join_percent: 0 },
      ],
      dead_links: [
        { referral_code: "K7M2QX", opened: 143, shown: 4, dead_percent: 97 },
        { referral_code: "4PLZ8N", opened: 88, shown: 2, dead_percent: 98 },
        { referral_code: "M8XK2P", opened: 54, shown: 11, dead_percent: 80 },
        { referral_code: "R2D9WQ", opened: 31, shown: 9, dead_percent: 71 },
      ],
      holding: {
        visitors: 2431,
        next_deletion: new Date(
          new Date(window.to).getTime() + 90 * 86_400_000,
        ).toISOString(),
      },
    });
  }

  /* ---------- Referral payout ledger ---------- */
  if (path[1] === "referral-payouts" && m === "GET") {
    // #4195 BE-30b: the split the Paid and "Waiting or voided" frames count.
    // Any other value is 400 in the pipe's words, as the API refuses it.
    const state = searchParams.get("state");
    if (
      state !== null &&
      !ADMIN_V2_REFERRAL_PAYOUT_STATES.some((known) => known === state)
    ) {
      return jsonErr(400, {
        statusCode: 400,
        message: ADMIN_V2_REFERRAL_PAYOUT_STATE_MESSAGE,
      });
    }

    let rows = payoutLedger();
    if (state === "paid") rows = rows.filter((r) => r.state === "paid");
    if (state === "not_paid") rows = rows.filter((r) => r.state !== "paid");

    const term = search.trim();
    if (term) {
      if (/^\d+$/.test(term)) {
        rows = rows.filter((r) => String(r.conversion_id) === term);
      } else {
        // Either side of the payment, as the API does.
        rows = rows.filter(
          (r) => r.inviter._id === term || r.friend._id === term,
        );
      }
    }

    const from = searchParams.get("from")?.trim();
    const to = searchParams.get("to")?.trim();
    if (from)
      rows = rows.filter((r) => payoutDay(r) >= `${from}T00:00:00.000Z`);
    if (to) rows = rows.filter((r) => payoutDay(r) <= `${to}T23:59:59.999Z`);

    const paged = paginate(rows, page, limit);
    return ok({
      data: paged.data,
      meta: {
        total: paged.total,
        page: paged.page,
        limit: paged.limit,
        totalPages: paged.totalPages,
      },
    });
  }

  /* ---------- Missing orders ---------- */
  if (path[1] === "missing-orders") {
    if (m === "GET" && path[2] === "stats") {
      const pending = missingClaims.filter(
        (c) => c.status === "pending",
      ).length;
      const countStatus = (status: string) =>
        missingClaims.filter((claim) => claim.status === status).length;
      return ok({
        pendingReview: pending,
        approvedWeek: 4,
        rejectedWeek: 1,
        avgResolutionHours: 18,
        byStage: {
          toSend: countStatus("pending"),
          submitted: countStatus("under_review"),
          approved: countStatus("approved"),
          paid: 0,
          rejected: countStatus("rejected"),
          noAnswer: missingClaims.filter(isMockNoAnswer).length,
        },
        stageCountCapped: false,
      });
    }
    if (m === "GET" && path.length === 2) {
      let rows = [...missingClaims];
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter(
          (r) =>
            r.userName.toLowerCase().includes(s) ||
            r.merchantName.toLowerCase().includes(s) ||
            r.orderId.toLowerCase().includes(s) ||
            r.email.toLowerCase().includes(s) ||
            r.userId.toLowerCase().includes(s) ||
            r.id.toLowerCase().includes(s),
        );
      }
      // #3481: one member's claims, and a comma list of statuses.
      const userId = searchParams.get("userId");
      if (userId) rows = rows.filter((r) => r.userId === userId);
      const st = searchParams.get("status");
      if (st) {
        const wanted = new Set(st.split(","));
        rows = rows.filter((r) => wanted.has(r.status));
      }
      // #3502: partner network, and the frame. Paid is empty until a claim
      // carries a partner paid word; Approved is every approved claim.
      const partner = searchParams.get("partner");
      if (partner) rows = rows.filter((r) => r.offerSource === partner);
      const stage = searchParams.get("stage");
      if (stage === "to_send") {
        rows = rows.filter((r) => r.status === "pending");
      } else if (stage === "submitted") {
        rows = rows.filter((r) => r.status === "under_review");
      } else if (stage === "approved") {
        rows = rows.filter((r) => r.status === "approved");
      } else if (stage === "rejected") {
        rows = rows.filter((r) => r.status === "rejected");
      } else if (stage === "no_answer") {
        rows = rows.filter(isMockNoAnswer);
      } else if (stage === "paid") {
        rows = [];
      }
      // Date-range filter on the claim's submitted date (yyyy-mm-dd compare).
      const from = searchParams.get("from");
      const to = searchParams.get("to");
      if (from) rows = rows.filter((r) => r.submittedDate.slice(0, 10) >= from);
      if (to) rows = rows.filter((r) => r.submittedDate.slice(0, 10) <= to);
      return ok(paginate(rows, page, limit));
    }
    if (m === "GET" && path[2] && path.length === 3) {
      const c = missingClaims.find((x) => x.id === path[2]);
      return c ? ok(c) : jsonErr(404, { message: "Not found" });
    }
    // One-way, like the API (#3503): only a New claim can be submitted.
    if (m === "PUT" && path[2] && path[3] === "submit") {
      const current = missingClaims.find((c) => c.id === path[2]);
      if (!current) return jsonErr(404, { message: "Not found" });
      if (current.status !== "pending") {
        return jsonErr(409, { message: "Only a New claim can be submitted." });
      }
      const submitted: MissingClaim = {
        ...current,
        status: "under_review",
        partnerSubmittedAt: new Date().toISOString(),
        partnerSubmittedByName: "Admin",
      };
      missingClaims = missingClaims.map((c) =>
        c.id === path[2] ? submitted : c,
      );
      return ok(submitted);
    }
    if (m === "POST" && path[2] && path[3] === "notes") {
      const b = body as { note?: string; adminId?: string; adminName?: string };
      missingClaims = missingClaims.map((c) =>
        c.id === path[2]
          ? {
              ...c,
              notes: [
                ...c.notes,
                {
                  adminId: String(b.adminId || "a1"),
                  adminName: String(b.adminName || "Admin"),
                  note: String(b.note || ""),
                  timestamp: new Date().toISOString(),
                },
              ],
            }
          : c,
      );
      return ok({ success: true });
    }
    return null;
  }

  /* ---------- Rewards history (#3483) ---------- */
  if (m === "GET" && path[1] === "rewards" && path.length === 2) {
    const rows = Object.entries(walletAdjustments)
      .flatMap(([uid, list]) =>
        list
          .filter((adj) => adj.type === "credit")
          .map((adj, index) => ({
            given_at: adj.timestamp,
            user_id: uid,
            username: wallets.find((w) => w.userId === uid)?.userName ?? null,
            reward_kind: adj.reward_kind ?? null,
            amount: adj.amount,
            currency: adj.currency,
            reason: adj.reason || null,
            reference: adj.reference ?? null,
            given_by: adj.adminId,
            source: "wallet_adjustment" as const,
            source_id: `${uid}-${index}`,
          })),
      )
      .sort((a, b) => b.given_at.localeCompare(a.given_at));
    return ok({
      data: rows,
      meta: { total: rows.length, page: 1, limit: 20, totalPages: 1 },
    });
  }

  /* ---------- Wallet ---------- */
  if (path[1] === "wallets") {
    if (m === "GET" && path.length === 2) {
      let rows = [...wallets];
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter(
          (r) =>
            r.email.includes(s) ||
            r.userName.includes(s) ||
            r.userId.includes(s),
        );
      }
      const st = searchParams.get("status");
      if (st) rows = rows.filter((r) => r.status === st);
      return ok(paginate(rows, page, limit));
    }
    if (m === "GET" && path[2] && path[3] === "adjustments") {
      return ok({ data: walletAdjustments[path[2]] ?? [] });
    }
    if (m === "GET" && path[2] && path[3] === "freeze-log") {
      const rows = walletFreezeLog[path[2]] ?? [];
      return ok({
        data: rows,
        meta: { total: rows.length, page: 1, limit: 20, totalPages: 1 },
      });
    }
    if (m === "GET" && path[2]) {
      const w = wallets.find((x) => x.userId === path[2]);
      if (!w) return jsonErr(404, { message: "Not found" });
      const recentTx = transactions
        .filter((t) => t.userId === path[2])
        .slice(0, 20);
      return ok({ wallet: w, recentTransactions: recentTx });
    }
    if (m === "PUT" && (path[3] === "freeze" || path[3] === "unfreeze")) {
      // #3479: mirror the API — a 5-500 character reason, and a 409 when the
      // wallet is already in the requested state.
      const uid = path[2];
      const freezing = path[3] === "freeze";
      const reason = String(
        (body as { reason?: unknown })?.reason ?? "",
      ).trim();
      if (reason.length < 5 || reason.length > 500) {
        return jsonErr(400, {
          message: "reason must be between 5 and 500 characters",
        });
      }
      const w = wallets.find((x) => x.userId === uid);
      if (!w) return jsonErr(404, { message: "Not found" });
      if ((w.status === "frozen") === freezing) {
        return jsonErr(409, {
          message: freezing
            ? "This wallet is already frozen. Nothing was changed."
            : "This wallet is not frozen. Nothing was changed.",
        });
      }
      wallets = wallets.map((x) =>
        x.userId === uid
          ? {
              ...x,
              status: freezing ? ("frozen" as const) : ("active" as const),
            }
          : x,
      );
      walletFreezeLog[uid] = [
        {
          occurred_at: new Date().toISOString(),
          action: freezing ? "wallet.frozen" : "wallet.unfrozen",
          reason,
          actor_label: "verified-admin",
          actor_role: "superadmin",
        },
        ...(walletFreezeLog[uid] ?? []),
      ];
      return ok({ _id: uid, wallet_frozen: freezing });
    }
    if (m === "POST" && path[3] === "adjust" && path[2]) {
      const b = body as {
        type?: string;
        amount?: number;
        currency?: string;
        reason?: string;
        reward_kind?: string;
        reference?: string;
      };
      const uid = path[2];
      const adj = {
        walletId: uid,
        type: (b.type === "debit" ? "debit" : "credit") as "credit" | "debit",
        amount: Number(b.amount ?? 0),
        currency: (b.currency === "USD" ? "USD" : "THB") as "THB" | "USD",
        reason: String(b.reason || ""),
        adminId: "verified-admin",
        timestamp: new Date().toISOString(),
        ...(b.reward_kind ? { reward_kind: b.reward_kind } : {}),
        ...(b.reference ? { reference: b.reference } : {}),
      };
      walletAdjustments[uid] = [...(walletAdjustments[uid] ?? []), adj];
      wallets = wallets.map((w) => {
        if (w.userId !== uid) return w;
        const mul = adj.type === "credit" ? 1 : -1;
        return {
          ...w,
          cashbackBalance: w.cashbackBalance + mul * adj.amount,
        };
      });
      return ok({ success: true, adjustment: adj });
    }
    if (m === "POST" && path[2] === "cashback-request" && path[3]) {
      const conversionId = Number(path[3]);
      const action =
        (body as { action?: string })?.action === "reject"
          ? "rejected"
          : "approved";
      const reason = (body as { reason?: string })?.reason;
      const result = setManualCashbackStatus(conversionId, action, reason);
      if (!result) return jsonErr(404, { message: "Request not found" });
      if (action === "approved") {
        wallets = wallets.map((w) =>
          w.userId === result.userId
            ? { ...w, cashbackBalance: w.cashbackBalance + result.amount }
            : w,
        );
      }
      return ok({ success: true, status: action, reason: reason ?? null });
    }
    return null;
  }

  /* ---------- Transactions ---------- */
  if (path[1] === "transactions") {
    if (m === "GET" && path[2] === "export") {
      const header = "id,userId,amount,status,date\n";
      const lines = transactions
        .map((t) => `${t.id},${t.userId},${t.amount},${t.status},${t.date}`)
        .join("\n");
      return ok({ csv: header + lines });
    }
    if (m === "GET" && path.length === 2) {
      let rows = [...transactions];
      if (search) {
        const s = search.toLowerCase();
        rows = rows.filter(
          (t) =>
            t.id.toLowerCase().includes(s) ||
            t.userName.toLowerCase().includes(s) ||
            t.merchantName.toLowerCase().includes(s),
        );
      }
      const tst = searchParams.get("type");
      if (tst) rows = rows.filter((t) => t.type === tst);
      const st = searchParams.get("status");
      if (st) rows = rows.filter((t) => t.status === st);
      return ok(paginate(rows, page, limit));
    }
    if (m === "GET" && path[2]) {
      const t = transactions.find((x) => x.id === path[2]);
      return t ? ok(t) : jsonErr(404, { message: "Not found" });
    }
    if (m === "PUT" && path[3] === "flag" && path[2]) {
      const b = body as { flagged?: boolean; reason?: string };
      transactions = transactions.map((t) =>
        t.id === path[2]
          ? {
              ...t,
              isFlagged: Boolean(b.flagged),
              flagReason: String(b.reason || t.flagReason),
            }
          : t,
      );
      return ok({ success: true });
    }
    return null;
  }

  /* ---------- Discover ---------- */
  if (path[1] === "discover") {
    if (m === "GET" && path[2] === "sections") {
      return ok({
        sections: (Object.keys(discoverItems) as DiscoverType[]).map(
          (type) => ({
            id: type,
            type,
            items: discoverItems[type],
          }),
        ),
      });
    }
    if (
      m === "PUT" &&
      path[2] === "sections" &&
      path[4] === "reorder" &&
      path[3]
    ) {
      const type = path[3] as DiscoverType;
      const b = body as { order?: string[] };
      const order = b.order ?? [];
      const cur = discoverItems[type] ?? [];
      const map = new Map(cur.map((i) => [i.id, i]));
      discoverItems[type] = order
        .map((id, idx) => {
          const it = map.get(id);
          return it ? { ...it, displayOrder: idx } : it;
        })
        .filter(Boolean) as DiscoverItem[];
      return ok({ success: true, items: discoverItems[type] });
    }
    if (
      m === "POST" &&
      path[2] === "sections" &&
      path[3] &&
      path[4] === "items"
    ) {
      const type = path[3] as DiscoverType;
      const b = body as Partial<DiscoverItem>;
      const item: DiscoverItem = {
        id: `di_${Date.now()}`,
        referenceId: String(b.referenceId || "ref"),
        displayOrder: (discoverItems[type] ?? []).length,
        imageUrl: String(
          b.imageUrl || "/images/merchant-logos/gadgethub-th.png",
        ),
        title: String(b.title || "Item"),
        subtitle: b.subtitle,
        ctaLink: b.ctaLink,
        startDate: String(b.startDate || "2026-04-01"),
        endDate: String(b.endDate || "2026-12-31"),
        isActive: b.isActive !== false,
      };
      discoverItems[type] = [...(discoverItems[type] ?? []), item];
      return ok(item);
    }
    if (
      m === "PUT" &&
      path[2] === "sections" &&
      path[4] === "items" &&
      path[5] &&
      path[3]
    ) {
      const type = path[3] as DiscoverType;
      const id = path[5];
      const b = body as Partial<DiscoverItem>;
      discoverItems[type] = (discoverItems[type] ?? []).map((i) =>
        i.id === id ? { ...i, ...b, id } : i,
      );
      return ok(discoverItems[type].find((i) => i.id === id));
    }
    if (
      m === "DELETE" &&
      path[2] === "sections" &&
      path[4] === "items" &&
      path[5] &&
      path[3]
    ) {
      const type = path[3] as DiscoverType;
      const id = path[5];
      discoverItems[type] = (discoverItems[type] ?? []).filter(
        (i) => i.id !== id,
      );
      return ok({ success: true });
    }
    return null;
  }

  /* ---------- Search ---------- */
  if (path[1] === "search") {
    if (m === "GET" && path[2] === "rules") {
      return ok({ data: searchRules });
    }
    if (m === "POST" && path[2] === "rules") {
      const b = body as Omit<SearchRuleRow, "id" | "createdAt" | "updatedAt">;
      const now = new Date().toISOString();
      const row: SearchRuleRow = {
        ...b,
        id: `sr_${Date.now()}`,
        keywords: [
          ...new Set(
            (b.keywords ?? [])
              .map((k) => k.trim().toLowerCase())
              .filter(Boolean),
          ),
        ],
        is_active: b.is_active !== false,
        createdAt: now,
        updatedAt: now,
      };
      searchRules = [...searchRules, row];
      return ok(row);
    }
    if (m === "PUT" && path[2] === "rules" && path[3]) {
      const id = path[3];
      const b = body as Partial<SearchRuleRow>;
      searchRules = searchRules.map((rule) =>
        rule.id === id
          ? {
              ...rule,
              ...b,
              id,
              keywords:
                b.keywords === undefined
                  ? rule.keywords
                  : [
                      ...new Set(
                        b.keywords
                          .map((k) => k.trim().toLowerCase())
                          .filter(Boolean),
                      ),
                    ],
              updatedAt: new Date().toISOString(),
            }
          : rule,
      );
      return ok(searchRules.find((rule) => rule.id === id));
    }
    if (m === "DELETE" && path[2] === "rules" && path[3]) {
      searchRules = searchRules.filter((rule) => rule.id !== path[3]);
      return ok({ success: true });
    }
    if (m === "GET" && path[2] === "featured-terms")
      return ok({ data: featuredTerms });
    if (m === "POST" && path[2] === "featured-terms") {
      const b = body as FeaturedTerm;
      const id = `ft_${Date.now()}`;
      const row = { ...b, id, displayOrder: featuredTerms.length };
      featuredTerms = [...featuredTerms, row];
      return ok(row);
    }
    if (m === "PUT" && path[2] === "featured-terms" && path[3] === "reorder") {
      const b = body as { order?: string[] };
      const order = b.order ?? [];
      const m2 = new Map(featuredTerms.map((t) => [t.id, t]));
      featuredTerms = order
        .map((id, i) => {
          const x = m2.get(id);
          return x ? { ...x, displayOrder: i } : x;
        })
        .filter(Boolean) as FeaturedTerm[];
      return ok({ data: featuredTerms });
    }
    if (
      m === "PUT" &&
      path[2] === "featured-terms" &&
      path[3] &&
      path[3] !== "reorder"
    ) {
      const id = path[3];
      const b = body as Partial<FeaturedTerm>;
      featuredTerms = featuredTerms.map((t) =>
        t.id === id ? { ...t, ...b, id } : t,
      );
      return ok(featuredTerms.find((t) => t.id === id));
    }
    if (m === "DELETE" && path[2] === "featured-terms" && path[3]) {
      featuredTerms = featuredTerms.filter((t) => t.id !== path[3]);
      return ok({ success: true });
    }

    if (m === "GET" && path[2] === "boost-rules")
      return ok({ data: boostRules });
    if (m === "POST" && path[2] === "boost-rules") {
      const b = body as BoostRule;
      const id = `br_${Date.now()}`;
      const row = { ...b, id };
      boostRules = [...boostRules, row];
      return ok(row);
    }
    if (m === "PUT" && path[2] === "boost-rules" && path[3]) {
      const id = path[3];
      const b = body as Partial<BoostRule>;
      boostRules = boostRules.map((t) =>
        t.id === id ? { ...t, ...b, id } : t,
      );
      return ok(boostRules.find((t) => t.id === id));
    }
    if (m === "DELETE" && path[2] === "boost-rules" && path[3]) {
      boostRules = boostRules.filter((t) => t.id !== path[3]);
      return ok({ success: true });
    }

    if (m === "GET" && path[2] === "blacklist") return ok({ data: blacklist });
    if (m === "POST" && path[2] === "blacklist" && path[3] === "import") {
      const b = body as { keywords?: string[] };
      const kws = b.keywords ?? [];
      for (const kw of kws) {
        blacklist.push({
          id: `bl_${Date.now()}_${kw}`,
          keyword: kw,
          addedBy: "import",
          addedDate: new Date().toISOString().slice(0, 10),
          notes: "csv import",
        });
      }
      return ok({ success: true, count: kws.length });
    }
    if (m === "POST" && path[2] === "blacklist") {
      const b = body as BlackRow;
      const id = `bl_${Date.now()}`;
      const row = {
        id,
        keyword: String(b.keyword || ""),
        addedBy: String(b.addedBy || "a1"),
        addedDate: new Date().toISOString().slice(0, 10),
        notes: String(b.notes || ""),
      };
      blacklist = [...blacklist, row];
      return ok(row);
    }
    if (m === "DELETE" && path[2] === "blacklist" && path[3]) {
      blacklist = blacklist.filter((t) => t.id !== path[3]);
      return ok({ success: true });
    }
    return null;
  }

  return null;
}

type MockHopClass =
  | "merchant"
  | "paused_interstitial"
  | "identity_remap"
  | "unknown"
  | "never_probed";

type MockLivenessRow = {
  _id: string;
  offer_id: number;
  merchant_id: number;
  offer_name: string;
  source: "involve" | "accesstrade" | "optimise" | "impact";
  tracking_link_host: string;
  preview_host: string;
  provider_offer_id: number | null;
  provider_merchant_id: number | null;
  partner_availability: "available" | "unavailable" | "unknown";
  hop_class: MockHopClass;
  hop_probed_at: string | null;
  hop_status: number | null;
  hop_host: string | null;
  hop_error: string | null;
  remap_previous_offer_id: number | null;
  remap_next_offer_id: number | null;
  relinked_at: string | null;
  relink_from_offer_id: number | null;
  relink_to_offer_id: number | null;
  applied_by_type: "admin" | "system" | null;
  applied_by_label: string | null;
  applied_at: string | null;
  unhide_override_reason: string | null;
  skip_auto_hide: boolean;
  can_relink: boolean;
  can_unhide: boolean;
  mintability: {
    can_mint: boolean;
    reason: "ok" | "partner_unavailable";
    product_authority: "reviewed";
  };
};

const mockLivenessRows: MockLivenessRow[] = [
  {
    _id: "68ffba1ab92bdb08196e7ba1",
    offer_id: 4216,
    merchant_id: 103062,
    offer_name: "Trip.com",
    source: "involve",
    tracking_link_host: "invl.app",
    preview_host: "trip.com",
    provider_offer_id: 5103,
    provider_merchant_id: 103949,
    partner_availability: "available",
    hop_class: "merchant",
    hop_probed_at: "2026-08-22T14:03:00.000Z",
    hop_status: 302,
    hop_host: "trip.com",
    hop_error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
    relinked_at: "2026-08-22T12:00:00.000Z",
    relink_from_offer_id: 4216,
    relink_to_offer_id: 5103,
    applied_by_type: "system",
    applied_by_label: "monthly-findAll",
    applied_at: "2026-08-22T12:00:00.000Z",
    unhide_override_reason: null,
    skip_auto_hide: false,
    can_relink: false,
    can_unhide: false,
    mintability: {
      can_mint: true,
      reason: "ok",
      product_authority: "reviewed",
    },
  },
  {
    _id: "68ffba1ab92bdb08196e7bb2",
    offer_id: 3317,
    merchant_id: 102163,
    offer_name: "Double A",
    source: "involve",
    tracking_link_host: "invl.me",
    preview_host: "doublea.com",
    provider_offer_id: null,
    provider_merchant_id: null,
    partner_availability: "unavailable",
    hop_class: "paused_interstitial",
    hop_probed_at: "2026-08-22T14:03:00.000Z",
    hop_status: 200,
    hop_host: "invl.me",
    hop_error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
    relinked_at: null,
    relink_from_offer_id: null,
    relink_to_offer_id: null,
    applied_by_type: "system",
    applied_by_label: "catalog-probe",
    applied_at: "2026-08-22T14:03:00.000Z",
    unhide_override_reason: null,
    skip_auto_hide: false,
    can_relink: false,
    can_unhide: false,
    mintability: {
      can_mint: false,
      reason: "partner_unavailable",
      product_authority: "reviewed",
    },
  },
  {
    _id: "68ffba1ab92bdb08196e7bc3",
    offer_id: 5510,
    merchant_id: 88001,
    offer_name: "Shopee TH",
    source: "accesstrade",
    tracking_link_host: "go.accesstrade.vn",
    preview_host: "shopee.co.th",
    provider_offer_id: null,
    provider_merchant_id: null,
    partner_availability: "unknown",
    hop_class: "never_probed",
    hop_probed_at: null,
    hop_status: null,
    hop_host: null,
    hop_error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
    relinked_at: null,
    relink_from_offer_id: null,
    relink_to_offer_id: null,
    applied_by_type: null,
    applied_by_label: null,
    applied_at: null,
    unhide_override_reason: null,
    skip_auto_hide: false,
    can_relink: false,
    can_unhide: false,
    mintability: {
      can_mint: true,
      reason: "ok",
      product_authority: "reviewed",
    },
  },
  {
    _id: "68ffba1ab92bdb08196e7bd4",
    offer_id: 6102,
    merchant_id: 77002,
    offer_name: "Agoda",
    source: "optimise",
    tracking_link_host: "clk.omgt3.com",
    preview_host: "agoda.com",
    provider_offer_id: null,
    provider_merchant_id: null,
    partner_availability: "unavailable",
    hop_class: "merchant",
    hop_probed_at: "2026-08-22T14:05:00.000Z",
    hop_status: 302,
    hop_host: "agoda.com",
    hop_error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
    relinked_at: null,
    relink_from_offer_id: null,
    relink_to_offer_id: null,
    applied_by_type: "admin",
    applied_by_label: "krit.s",
    applied_at: "2026-08-22T14:05:00.000Z",
    unhide_override_reason: null,
    skip_auto_hide: false,
    can_relink: false,
    can_unhide: true,
    mintability: {
      can_mint: true,
      reason: "ok",
      product_authority: "reviewed",
    },
  },
  {
    _id: "68ffba1ab92bdb08196e7be5",
    offer_id: 7203,
    merchant_id: 66003,
    offer_name: "Nike",
    source: "impact",
    tracking_link_host: "goto.nike.com",
    preview_host: "nike.com",
    provider_offer_id: null,
    provider_merchant_id: null,
    partner_availability: "unavailable",
    hop_class: "paused_interstitial",
    hop_probed_at: "2026-08-22T14:06:00.000Z",
    hop_status: 200,
    hop_host: "impact.com",
    hop_error: null,
    remap_previous_offer_id: null,
    remap_next_offer_id: null,
    relinked_at: null,
    relink_from_offer_id: null,
    relink_to_offer_id: null,
    applied_by_type: "system",
    applied_by_label: "catalog-probe",
    applied_at: "2026-08-22T14:06:00.000Z",
    unhide_override_reason: null,
    skip_auto_hide: false,
    can_relink: false,
    can_unhide: false,
    mintability: {
      can_mint: false,
      reason: "partner_unavailable",
      product_authority: "reviewed",
    },
  },
];

function mockTrackingLiveness(
  method: string,
  path: string[],
  searchParams: URLSearchParams,
  body: unknown,
  page: number,
  limit: number,
): MockApiResult {
  if (method === "GET" && path.length === 2) {
    const hop = searchParams.get("hop_class") || "";
    const avail = searchParams.get("partner_availability") || "";
    const q = (searchParams.get("search") || "").trim().toLowerCase();
    const filtered = mockLivenessRows.filter((row) => {
      if (hop && row.hop_class !== hop) return false;
      if (avail && row.partner_availability !== avail) return false;
      if (
        q &&
        !row.offer_name.toLowerCase().includes(q) &&
        !String(row.offer_id).includes(q)
      ) {
        return false;
      }
      return true;
    });
    return ok({
      ...paginate(filtered, page, limit),
      summary: {
        merchant: mockLivenessRows.filter((r) => r.hop_class === "merchant")
          .length,
        paused_interstitial: mockLivenessRows.filter(
          (r) => r.hop_class === "paused_interstitial",
        ).length,
        identity_remap: mockLivenessRows.filter(
          (r) => r.hop_class === "identity_remap",
        ).length,
        unknown: mockLivenessRows.filter((r) => r.hop_class === "unknown")
          .length,
        never_probed: mockLivenessRows.filter(
          (r) => r.hop_class === "never_probed",
        ).length,
        unavailable_count: mockLivenessRows.filter(
          (r) => r.partner_availability === "unavailable",
        ).length,
        last_catalog_probe_at: "2026-08-22T14:06:00.000Z",
      },
    });
  }
  if (method === "GET" && path[2] === "runs" && path[3]) {
    return ok({
      _id: path[3],
      kind: "catalog_probe",
      status: "succeeded",
      total: mockLivenessRows.length,
      completed: mockLivenessRows.length,
      counts: { merchant: 1, paused_interstitial: 1, hidden: 0 },
      error_code: null,
      started_at: "2026-08-22T14:02:00.000Z",
      finished_at: "2026-08-22T14:03:00.000Z",
      progressed_at: "2026-08-22T14:03:00.000Z",
      actor_type: "admin",
      actor_label: "ops",
    });
  }
  if (method === "POST" && path[2] === "catalog-probe") {
    return { status: 202, body: { run_id: "mock-run-1", status: "queued" } };
  }
  if (method === "POST" && path[2] === "relink-scan") {
    return { status: 202, body: { run_id: "mock-run-2", status: "queued" } };
  }
  if (method === "POST" && path[2] === "catalog-sync") {
    return { status: 202, body: { run_id: "mock-run-3", status: "queued" } };
  }
  const id = path[2];
  const row = mockLivenessRows.find((item) => item._id === id);
  if (method === "GET" && id && path.length === 3) {
    if (!row)
      return jsonErr(404, { code: "NOT_INVOLVE_OFFER", message: "Not found" });
    return ok(row);
  }
  if (method === "POST" && path[3] === "probe" && row) {
    return ok({
      ...row,
      hop_probed_at: new Date().toISOString(),
      hop_class: row.hop_class === "never_probed" ? "merchant" : row.hop_class,
    });
  }
  if (method === "POST" && path[3] === "relink" && row) {
    return ok({
      ...row,
      can_relink: false,
      provider_offer_id: 5103,
      hop_class: "merchant",
    });
  }
  if (method === "POST" && path[3] === "unhide") {
    const payload = (body || {}) as { override?: boolean; reason?: string };
    if (!row) {
      return jsonErr(409, {
        code: "NOT_INVOLVE_OFFER",
        message: "This brand is not an Involve catalog card.",
      });
    }
    if (row.hop_class !== "merchant" && payload.override !== true) {
      return jsonErr(409, {
        code: "UNHIDE_HOP_NOT_MERCHANT",
        message:
          "Unhide requires a live merchant hop in this request, or a superadmin override.",
      });
    }
    if (
      payload.override === true &&
      (payload.reason || "").trim().length < 20
    ) {
      return jsonErr(400, {
        code: "OVERRIDE_REASON_REQUIRED",
        message: "Override reason must be at least 20 characters.",
      });
    }
    return ok({
      ...row,
      partner_availability: "available",
      skip_auto_hide: payload.override === true,
    });
  }
  if (method === "POST" && path[3] === "clear-override" && row) {
    return ok({ ...row, skip_auto_hide: false });
  }
  return jsonErr(404, { code: "JOB_NOT_FOUND", message: "Not found" });
}

/* ---------- Member activity timeline (#3477) ---------- */

const MOCK_WITHDRAW_ID = "000000000000000000000a01";
const MOCK_PURCHASE_ID = "000000000000000000000c01";

/** Sample events, already newest first, in the API's exact shape. */
const MOCK_MEMBER_ACTIVITY: MemberActivityEvent[] = [
  {
    id: `withdraw:${MOCK_WITHDRAW_ID}:paid`,
    type: "withdrawal_paid",
    title: "Withdrawal paid",
    amount: 250,
    currency: "THB",
    status: "paid",
    related_type: "withdraw",
    related_id: MOCK_WITHDRAW_ID,
    detail: null,
    occurred_at: "2026-10-03T02:00:00.000Z",
  },
  {
    id: `withdraw:${MOCK_WITHDRAW_ID}:approved`,
    type: "withdrawal_approved",
    title: "Withdrawal approved",
    amount: 250,
    currency: "THB",
    status: "paid",
    related_type: "withdraw",
    related_id: MOCK_WITHDRAW_ID,
    detail: null,
    occurred_at: "2026-10-02T02:00:00.000Z",
  },
  {
    id: `withdraw:${MOCK_WITHDRAW_ID}:requested`,
    type: "withdrawal_requested",
    title: "Withdrawal requested",
    amount: 250,
    currency: "THB",
    status: "paid",
    related_type: "withdraw",
    related_id: MOCK_WITHDRAW_ID,
    detail: null,
    occurred_at: "2026-10-01T02:00:00.000Z",
  },
  {
    id: "point:000000000000000000001001:earned",
    type: "points_earned",
    title: "Points earned",
    amount: 30,
    currency: "POINTS",
    status: null,
    related_type: "point",
    related_id: "000000000000000000001001",
    detail: "purchase",
    occurred_at: "2026-09-21T05:00:00.000Z",
  },
  {
    id: `conversion:${MOCK_PURCHASE_ID}:approved`,
    type: "cashback_approved",
    title: "Cashback approved",
    amount: 70,
    currency: "THB",
    status: "approved",
    related_type: "conversion",
    related_id: MOCK_PURCHASE_ID,
    detail: "Lazada",
    occurred_at: "2026-09-20T05:00:00.000Z",
  },
  {
    id: "conversion:000000000000000000000c05:invite_reward",
    type: "invite_reward",
    title: "Invite reward",
    amount: 10.5,
    currency: "THB",
    status: "approved",
    related_type: "conversion",
    related_id: "000000000000000000000c05",
    detail: null,
    occurred_at: "2026-09-16T05:00:00.000Z",
  },
  {
    id: "conversion:000000000000000000000c04:reward",
    type: "reward",
    title: "Reward",
    amount: 20,
    currency: "THB",
    status: "approved",
    related_type: "conversion",
    related_id: "000000000000000000000c04",
    detail: null,
    occurred_at: "2026-09-15T05:00:00.000Z",
  },
  {
    id: `conversion:${MOCK_PURCHASE_ID}:tracked`,
    type: "cashback_tracked",
    title: "Cashback tracked",
    amount: 70,
    currency: "THB",
    status: "approved",
    related_type: "conversion",
    related_id: MOCK_PURCHASE_ID,
    detail: "Lazada",
    occurred_at: "2026-09-10T05:00:00.000Z",
  },
  {
    id: "gogopass_billing:000000000000000000000b01:renewal",
    type: "gogopass_renewal",
    title: "GoGoPass renewed",
    amount: 99,
    currency: "THB",
    status: null,
    related_type: "gogopass_billing",
    related_id: "000000000000000000000b01",
    detail: "App Store · gogopass_monthly",
    occurred_at: "2026-09-08T05:00:00.000Z",
  },
  {
    id: "gogopass_billing:000000000000000000000b02:refund",
    type: "gogopass_refund",
    title: "GoGoPass refunded",
    amount: -99,
    currency: "THB",
    status: null,
    related_type: "gogopass_billing",
    related_id: "000000000000000000000b02",
    detail: "App Store · gogopass_monthly",
    occurred_at: "2026-09-07T05:00:00.000Z",
  },
  {
    id: "gogopass_billing:000000000000000000000b03:cancel",
    type: "gogopass_cancel",
    title: "GoGoPass cancelled",
    amount: null,
    currency: null,
    status: null,
    related_type: "gogopass_billing",
    related_id: "000000000000000000000b03",
    detail: "App Store · gogopass_monthly · unsubscribe",
    occurred_at: "2026-09-06T05:00:00.000Z",
  },
  {
    id: "user:665f0c0ffee0000000000003:joined",
    type: "invite_joined",
    title: "Friend joined",
    amount: null,
    currency: null,
    status: null,
    related_type: "user",
    related_id: "665f0c0ffee0000000000003",
    detail: null,
    occurred_at: "2026-09-05T03:00:00.000Z",
  },
  {
    id: "wallet_adjustment:000000000000000000000e01:credit",
    type: "wallet_credit",
    title: "Admin credit",
    amount: 15,
    currency: "THB",
    status: null,
    related_type: "wallet_adjustment",
    related_id: "000000000000000000000e01",
    detail: "Goodwill for late payout",
    occurred_at: "2026-09-01T05:00:00.000Z",
  },
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** Bangkok midnight of a `YYYY-MM-DD` day, as epoch ms. */
function bangkokDayStartMs(day: string): number {
  return Date.parse(`${day}T00:00:00.000+07:00`);
}

/**
 * `GET /admin/members/:userId/activity` in mock mode: the same filters,
 * paging and envelope as the API (type, Bangkok-day range, search, page,
 * limit capped at 100).
 */
function mockMemberActivity(searchParams: URLSearchParams): MemberActivityPage {
  const types = new Set(
    (searchParams.get("type") || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean),
  );
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const q = (searchParams.get("search") || "").trim().toLowerCase();
  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10) || 1);
  const limit = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get("limit") || "20", 10) || 20),
  );
  const rows = MOCK_MEMBER_ACTIVITY.filter((e) => {
    const t = Date.parse(e.occurred_at);
    if (types.size && !types.has(e.type)) return false;
    if (from && t < bangkokDayStartMs(from)) return false;
    if (to && t >= bangkokDayStartMs(to) + DAY_MS) return false;
    if (
      q &&
      !e.title.toLowerCase().includes(q) &&
      e.related_id !== q &&
      !(e.detail ?? "").toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });
  return {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
}
