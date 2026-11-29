/**
 * Admin redesign v2, Phase 1 mock (#4375): answers the routes typed in
 * `packages/contracts/src/admin-v2-shared.ts`, so the v2 pages build against
 * the mock while the API lands. Fixture-only and read-only; `/api/backend`
 * (real API) never reaches this module.
 *
 * Routes (all GET) and their switch keys:
 *   /admin/customer-inbox/summary                 inbox-summary
 *   /admin/referral-payouts/summary               referral-payouts-summary
 *   /admin/conversion-all/summary                 conversions-summary
 *   /admin/list-mycashback-users/summary          mycashback-users-summary
 *   /admin/credit-scores/summary                  credit-scores-summary
 *   /admin/membership/users/summary               membership-summary
 *   /admin/product-access/summary                 product-access-summary
 *   /offer/admin/category/list/summary            categories-summary
 *   /admin/withdraw-fee-coupons/summary           fee-coupons-summary
 *   /admin/market-availability/summary            markets-summary
 *   /admin/rewards/summary                        rewards-summary
 *   /admin/activity                               activity
 *   /admin/feature-status                         feature-status
 *   /admin/members/lookup?q=                      member-lookup
 *   /point/admin-quest/:id/live-scoring           quest-live-scoring
 * and one POST, a read with the search in the body (#5796 slice 2):
 *   /admin/lookup                                 admin-lookup
 * It owns /admin/activity and /admin/feature-status in mock mode (the classic
 * pages read the same shape plus the new fields).
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, set when the dev server starts. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it: summaries all zero with
 *            empty items, no activity events, every switch off, no member
 *            found, live scoring not switched on;
 *   error    500 { statusCode: 500, message: "Internal server error" }
 *            (the drawn "Could not load");
 *   refused  403 { statusCode: 403, message: <the API's words>, error: "Forbidden" };
 *   unrecorded  membership-summary only: the drawn numbers with
 *            paid_this_month null, as the API answers while the GoGoPass
 *            billing record is not recording ("Not recorded yet"). Every
 *            other route answers success.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="feature-status:empty,member-lookup:refused" npm run dev
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 *
 * Roles, as the API: the membership summary is superadmin,
 * the member lookup is support and up, plus the built-in Accountant (rewards
 * and points). The palette lookup admits every built-in role and a custom
 * role holding conversion:view, users:view, withdraw:view and brands:view.
 * Other reads at the viewer floor are not checked.
 */

import { mockCategories } from "@/app/api/mock/data";
import type { Permission } from "@/lib/rbac/permissions";
import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";
import {
  ADMIN_V2_ACTIVITY_DEFAULT_LIMIT,
  ADMIN_V2_ACTIVITY_MAX_LIMIT,
  ADMIN_V2_FEATURE_KEYS,
  ADMIN_V2_INBOX_SEARCH_MAX_LENGTH,
  ADMIN_V2_INBOX_SEARCH_MESSAGE,
  ADMIN_V2_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_LOOKUP_PAGE_SIZE,
  ADMIN_V2_LOOKUP_PATH,
  ADMIN_V2_LOOKUP_QUERY_PATTERN,
  ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
  ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH,
  ADMIN_V2_SUMMARY_PATHS,
  adminV2MemberName,
} from "@gogocash/contracts";
import type {
  AdminV2ActivityEvent,
  AdminV2ActivityListResponse,
  AdminV2CategoriesSummary,
  AdminV2CategorySummaryItem,
  AdminV2ConversionListCounts,
  AdminV2ConversionListSummary,
  AdminV2CreditScoresSummary,
  AdminV2CustomerInboxCounts,
  AdminV2CustomerInboxSummaryResponse,
  AdminV2FeatureKey,
  AdminV2FeatureStatus,
  AdminV2FeatureStatusResponse,
  AdminV2FeeCouponsSummary,
  AdminV2LookupMember,
  AdminV2LookupMemberMatch,
  AdminV2LookupRecord,
  AdminV2LookupResponse,
  AdminV2MarketsSummary,
  AdminV2MemberLookupHit,
  AdminV2MemberLookupMatch,
  AdminV2MemberLookupResponse,
  AdminV2MembershipCounts,
  AdminV2MembershipSummary,
  AdminV2MoneyTotal,
  AdminV2MyCashbackUsersCounts,
  AdminV2MyCashbackUsersSummary,
  AdminV2ProductAccessSummary,
  AdminV2QuestLiveScoring,
  AdminV2ReferralPayoutsCounts,
  AdminV2ReferralPayoutsSummary,
  AdminV2RewardsItemCounts,
  AdminV2RewardsItemTotals,
  AdminV2RewardsSummary,
  AdminV2RewardsSummaryItem,
  AdminV2SharedErrorBody,
  AdminV2SummaryNone,
  AdminV2SummaryResponse,
} from "@gogocash/contracts";

/**
 * Same shapes as `MockApiInput` and `MockApiResult` in mockApiCore. Importing
 * them would close a cycle (mockApiCore imports this module), which the
 * no-circular-deps guard rejects; `mockAdminFeatures.ts` does the same.
 */
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const NOT_YET = "Not available on this environment yet.";
const NONE: AdminV2SummaryNone = {};

/* ---------- Drawn states and responses ---------- */

type Drawn = "empty" | "error" | "refused" | "unrecorded";

function isDrawn(state: string): state is Drawn {
  return (
    state === "empty" ||
    state === "error" ||
    state === "refused" ||
    state === "unrecorded"
  );
}

/** The state drawn for `key`: an exact key wins over "*"; null means success. */
function stateFor(key: string): Drawn | null {
  const drawn = new Map<string, Drawn>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name && isDrawn(state)) drawn.set(name, state);
  }
  return drawn.get(key) ?? drawn.get("*") ?? null;
}

const ok = (body: unknown): MockApiResult => ({ status: 200, body });
const fail = (status: number, body: unknown): MockApiResult => ({
  status,
  body,
});

function refusedBody(message: string): AdminV2SharedErrorBody {
  return { statusCode: 403, message, error: "Forbidden" };
}

function errorBody(): AdminV2SharedErrorBody {
  return { statusCode: 500, message: "Internal server error" };
}

/** The API's envelope for a 400 (`SanitisedExceptionFilter`): one string message, `timestamp`, `path`. */
function validationError(
  message: string,
  path: string,
): AdminV2SharedErrorBody {
  return {
    statusCode: 400,
    message,
    timestamp: new Date().toISOString(),
    path,
  };
}

/** A drawn refusal or failure wins; otherwise the route answers `reply`, empty when drawn empty. */
function respond(
  key: string,
  reply: (empty: boolean) => MockApiResult,
): MockApiResult {
  const state = stateFor(key);
  if (state === "error") return fail(500, errorBody());
  if (state === "refused") return fail(403, refusedBody(FORBIDDEN_MESSAGE));
  return reply(state === "empty");
}

const money = (amount: number): AdminV2MoneyTotal => ({
  amount,
  currency: "THB",
});

/** Every summary block has the same four keys; `asOf` is stamped when it is answered. */
function block<TCounts, TTotals, TItems>(
  counts: TCounts,
  totals: TTotals,
  items: TItems,
) {
  return { counts, totals, items, asOf: new Date().toISOString() };
}

/* ---------- Summaries (BE-02) ---------- */

function inboxReply(empty: boolean): AdminV2CustomerInboxSummaryResponse {
  const counts: AdminV2CustomerInboxCounts = empty
    ? { all: 0, waiting: 0, in_app: 0, line_oa: 0, messenger: 0 }
    : { all: 42, waiting: 7, in_app: 12, line_oa: 21, messenger: 9 };
  // Mock mode matches the feature-status mock (support_chat on). The API
  // itself is fail-closed: unset SUPPORT_CHAT_ENABLED answers false.
  return { summary: block(counts, NONE, NONE), in_app_enabled: true };
}

/**
 * #4273 slice 3 (review round 1, L6): the counts take the list's search, so
 * the mock refuses it as the API's query pipe does: trimmed, then 1 to 100
 * characters with no NUL byte, else 400 with the contract words. The counts
 * themselves stay the fixed ones (the mock does not search).
 */
function inboxSearchProblem(query: URLSearchParams): MockApiResult | null {
  const search = query.get("search");
  if (search === null) return null;
  const trimmed = search.trim();
  if (
    trimmed.length >= 1 &&
    trimmed.length <= ADMIN_V2_INBOX_SEARCH_MAX_LENGTH &&
    !trimmed.includes("\u0000")
  ) {
    return null;
  }
  return fail(
    400,
    validationError(
      ADMIN_V2_INBOX_SEARCH_MESSAGE,
      ADMIN_V2_SUMMARY_PATHS.customerInbox,
    ),
  );
}

function referralPayoutsReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2ReferralPayoutsSummary> {
  // #4361: 125 bonuses paid in THB, 2 in USD (an item of their own, never
  // added to THB) and 1 whose currency cannot be read.
  const counts: AdminV2ReferralPayoutsCounts = empty
    ? { paid: 0, not_paid: 0 }
    : { paid: 128, not_paid: 6, paid_currency_unknown: 1 };
  const items: AdminV2ReferralPayoutsSummary["items"] = empty
    ? {}
    : {
        USD: {
          counts: { paid: 2 },
          totals: { paid: { amount: 3.5, currency: "USD" } },
        },
      };
  return {
    summary: block(counts, { paid: money(empty ? 0 : 6420.5) }, items),
  };
}

function conversionsReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2ConversionListSummary> {
  const counts: AdminV2ConversionListCounts = empty
    ? { pending: 0, approved: 0, rejected: 0 }
    : { pending: 1834, approved: 83120, rejected: 757 };
  return { summary: block(counts, NONE, NONE) };
}

function myCashbackUsersReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2MyCashbackUsersSummary> {
  const counts: AdminV2MyCashbackUsersCounts = empty
    ? { linked: 0, unlinked: 0, banned: 0 }
    : { linked: 312, unlinked: 1450, banned: 18 };
  return { summary: block(counts, NONE, NONE) };
}

function creditScoresReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2CreditScoresSummary> {
  // Tiers are config: an empty answer names none, rather than listing zeros.
  const counts: Record<string, number> = empty
    ? {}
    : { Bronze: 950, Silver: 410, Gold: 120, Platinum: 15, none: 37 };
  return { summary: block(counts, NONE, NONE) };
}

function membershipReply(
  empty: boolean,
  unrecorded = false,
): AdminV2SummaryResponse<AdminV2MembershipSummary> {
  // #4361: paid_this_month is null while the GoGoPass billing record is not
  // recording (the frame's "Not recorded yet"), drawn with
  // `membership-summary:unrecorded`.
  const counts: AdminV2MembershipCounts = {
    left_this_month: empty ? 0 : 3,
    paid_this_month: unrecorded ? null : empty ? 0 : 41,
  };
  return { summary: block(counts, NONE, NONE) };
}

function productAccessReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2ProductAccessSummary> {
  const everyoneReach = empty ? 0 : 15890;
  return {
    summary: block(NONE, NONE, {
      spend: { counts: { everyone_reach: everyoneReach } },
      compare: { counts: { everyone_reach: everyoneReach } },
    }),
  };
}

function categoriesReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2CategoriesSummary> {
  const items: Record<string, AdminV2CategorySummaryItem> = empty
    ? {}
    : Object.fromEntries(
        mockCategories.map(
          (category, index): [string, AdminV2CategorySummaryItem] => {
            const brands = 3 + ((index * 7) % 40);
            return [
              category._id,
              { counts: { brands, terms_brands: brands - (index % 3) } },
            ];
          },
        ),
      );
  return { summary: block(NONE, NONE, items) };
}

function feeCouponsReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2FeeCouponsSummary> {
  if (empty) {
    return {
      summary: block(
        { live: 0, ended: 0, used_this_month: 0 },
        { waived_this_month: money(0) },
        {},
      ),
    };
  }
  return {
    summary: block(
      { live: 2, ended: 1, used_this_month: 37 },
      { waived_this_month: money(740) },
      {
        "wfc-team-12": {
          counts: { used_this_month: 37 },
          totals: { waived: money(2260) },
        },
      },
    ),
  };
}

function marketsReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2MarketsSummary> {
  if (empty) return { summary: block(NONE, NONE, {}) };
  return {
    summary: block(NONE, NONE, {
      TH: {
        counts: { members: 15890, signups_7d: 214, withdrawals_in_review: 9 },
      },
      VN: {
        counts: { members: 1203, signups_7d: 31, withdrawals_in_review: 2 },
      },
      PH: { counts: { members: 0, signups_7d: 0, withdrawals_in_review: 0 } },
      LA: { counts: { members: 0, signups_7d: 0, withdrawals_in_review: 0 } },
    }),
  };
}

/* ---------- Rewards and compensation (#4177) ---------- */

type RewardAmounts = Record<keyof AdminV2RewardsItemTotals, number>;

const NO_REWARD_COUNTS: AdminV2RewardsItemCounts = {
  given_this_month: 0,
  given_this_year: 0,
  members_this_month: 0,
  members_this_year: 0,
  prize_this_month: 0,
  giveaway_this_month: 0,
  compensation_this_month: 0,
  untyped_this_month: 0,
  prize_this_year: 0,
  giveaway_this_year: 0,
  compensation_this_year: 0,
  untyped_this_year: 0,
};

const NO_REWARD_AMOUNTS: RewardAmounts = {
  given_this_month: 0,
  given_this_year: 0,
  prize_this_month: 0,
  giveaway_this_month: 0,
  compensation_this_month: 0,
  untyped_this_month: 0,
  prize_this_year: 0,
  giveaway_this_year: 0,
  compensation_this_year: 0,
  untyped_this_year: 0,
};

/** One currency's frames; every total carries that currency, as the API sends it. */
function rewardsItem(
  currency: string,
  counts: AdminV2RewardsItemCounts,
  amounts: RewardAmounts,
): AdminV2RewardsSummaryItem {
  const totals = Object.fromEntries(
    Object.entries(amounts).map(([key, amount]) => [key, { amount, currency }]),
  ) as Record<keyof AdminV2RewardsItemTotals, AdminV2MoneyTotal>;
  return { counts, totals };
}

/**
 * Page 4: the approved canvas's October 2026 numbers (`Rewards.dc.html`),
 * plus one old untyped USD credit this year. Empty keeps THB with zeros, which
 * is what the API answers when nothing was given.
 */
function rewardsReply(
  empty: boolean,
): AdminV2SummaryResponse<AdminV2RewardsSummary> {
  if (empty) {
    return {
      summary: block(NONE, NONE, {
        THB: rewardsItem("THB", NO_REWARD_COUNTS, NO_REWARD_AMOUNTS),
      }),
    };
  }
  return {
    summary: block(NONE, NONE, {
      THB: rewardsItem(
        "THB",
        {
          given_this_month: 5,
          given_this_year: 112,
          members_this_month: 5,
          members_this_year: 64,
          prize_this_month: 3,
          giveaway_this_month: 1,
          compensation_this_month: 1,
          untyped_this_month: 0,
          prize_this_year: 66,
          giveaway_this_year: 27,
          compensation_this_year: 19,
          untyped_this_year: 0,
        },
        {
          given_this_month: 620,
          given_this_year: 14870,
          prize_this_month: 550,
          giveaway_this_month: 30,
          compensation_this_month: 40,
          untyped_this_month: 0,
          prize_this_year: 10450,
          giveaway_this_year: 2960,
          compensation_this_year: 1460,
          untyped_this_year: 0,
        },
      ),
      USD: rewardsItem(
        "USD",
        {
          ...NO_REWARD_COUNTS,
          given_this_year: 1,
          members_this_year: 1,
          untyped_this_year: 1,
        },
        {
          ...NO_REWARD_AMOUNTS,
          given_this_year: 25.5,
          untyped_this_year: 25.5,
        },
      ),
    }),
  };
}

/* ---------- Platform activity (BE-03) ---------- */

/** The seeded events, times relative to `now`; `changes` is what the API's parser gives. */
function activityFixture(now: number): AdminV2ActivityEvent[] {
  const hoursAgo = (hours: number) =>
    new Date(now - hours * HOUR_MS).toISOString();
  return [
    {
      _id: "act_fee",
      occurred_at: hoursAgo(1),
      actor_type: "admin",
      actor_id: "a1",
      actor_label: "admin@gogocash.co",
      action: "fee.rate_updated",
      entity_type: "fee_rate",
      entity_id: "fee-1",
      summary: "Changed the withdrawal fee",
      metadata: {
        changes: [
          {
            field: "system",
            country: "TH",
            from: 5,
            from_unit: "%",
            to: 6,
            to_unit: "%",
          },
        ],
        market: "TH",
      },
      access_kind: "write",
      __v: 0,
      changes: [
        {
          field: "system",
          country: "TH",
          before: 5,
          after: 6,
          before_unit: "%",
          after_unit: "%",
        },
      ],
    },
    {
      _id: "act_read",
      occurred_at: hoursAgo(2),
      actor_type: "admin",
      actor_id: "a1",
      actor_label: "admin@gogocash.co",
      action: "member.activity_viewed",
      entity_type: "user",
      entity_id: "665f0c0ffee00000000000a1",
      summary: "Viewed a member's activity",
      metadata: { result_count: 12 },
      access_kind: "read",
      expire_at: new Date(now + 365 * DAY_MS).toISOString(),
      __v: 0,
      changes: [],
    },
    {
      // #5706 S17: a read the admin's in-page browser agent made (its
      // `search_users` tool), which the API stores with `via: "webmcp"`.
      _id: "act_read_agent",
      occurred_at: hoursAgo(2.5),
      actor_type: "admin",
      actor_id: "a1",
      actor_label: "admin@gogocash.co",
      action: "user.list_viewed",
      entity_type: "user",
      summary: "Viewed customer list",
      metadata: { result_count: 3, query_kind: "text", query_len: 6 },
      access_kind: "read",
      via: "webmcp",
      expire_at: new Date(now + 365 * DAY_MS).toISOString(),
      __v: 0,
      changes: [],
    },
    {
      _id: "act_withdraw",
      occurred_at: hoursAgo(3),
      actor_type: "admin",
      actor_id: "a2",
      actor_label: "mod@gogocash.co",
      action: "withdraw.status_changed",
      entity_type: "withdraw",
      entity_id: "wd-1001",
      summary: "Approved a withdrawal",
      metadata: { from: "pending", to: "approved" },
      access_kind: "write",
      __v: 0,
      changes: [
        {
          field: null,
          country: null,
          before: "pending",
          after: "approved",
          before_unit: null,
          after_unit: null,
        },
      ],
    },
    {
      _id: "act_flash",
      occurred_at: hoursAgo(6),
      actor_type: "admin",
      actor_id: "a1",
      actor_label: "admin@gogocash.co",
      action: "flash_sale.updated",
      entity_type: "flash_sale",
      entity_id: "fs-7",
      summary: "Moved a flash sale",
      metadata: {
        previous: { starts_at: "2026-10-30T02:00:00.000Z" },
        starts_at: "2026-10-31T02:00:00.000Z",
        market: "TH",
      },
      access_kind: "write",
      __v: 0,
      changes: [
        {
          field: "starts_at",
          country: null,
          before: "2026-10-30T02:00:00.000Z",
          after: "2026-10-31T02:00:00.000Z",
          before_unit: null,
          after_unit: null,
        },
      ],
    },
    {
      _id: "act_rejection",
      occurred_at: hoursAgo(24),
      actor_type: "admin",
      actor_id: "a1",
      actor_label: "admin@gogocash.co",
      action: "rejection_reason.note_mapped",
      entity_type: "rejection_reason_note",
      entity_id: "returned item",
      summary: "Set the rejection reason type for a partner note to other",
      metadata: { type: "other", previous_type: "cancelled_or_returned" },
      access_kind: "write",
      __v: 0,
      changes: [
        {
          field: "type",
          country: null,
          before: "cancelled_or_returned",
          after: "other",
          before_unit: null,
          after_unit: null,
        },
      ],
    },
    {
      _id: "act_category",
      occurred_at: hoursAgo(48),
      actor_type: "admin",
      actor_id: "a2",
      actor_label: "mod@gogocash.co",
      action: "category.created",
      entity_type: "category",
      entity_id: "cat1",
      summary: "Created a category",
      metadata: { market: "TH" },
      access_kind: "write",
      __v: 0,
      changes: [],
    },
  ];
}

const EXACT_ACTIVITY_FILTERS = [
  "action",
  "entity_type",
  "entity_id",
  "actor_id",
] as const;

function parseIntOr(value: string | null, fallback: number): number {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isNaN(parsed) ? fallback : parsed;
}

/** The API's `limit` validators as their messages, in the order the ValidationPipe reports them: Max, Min, IsInt. */
function limitProblems(raw: string | null): string[] {
  if (raw === null) return [];
  const value = Number(raw);
  const problems: string[] = [];
  if (!(value <= ADMIN_V2_ACTIVITY_MAX_LIMIT))
    problems.push(
      `limit must not be greater than ${ADMIN_V2_ACTIVITY_MAX_LIMIT}`,
    );
  if (!(value >= 1)) problems.push("limit must not be less than 1");
  if (!Number.isInteger(value))
    problems.push("limit must be an integer number");
  return problems;
}

function activityReply(
  query: URLSearchParams,
  events: AdminV2ActivityEvent[],
): MockApiResult {
  const problems = limitProblems(query.get("limit"));
  if (problems.length > 0) {
    return fail(400, validationError(problems.join(", "), "/admin/activity"));
  }
  // Like the API, naming an entity includes its read events too.
  const includeReads =
    query.get("include_reads") === "true" || Boolean(query.get("entity_id"));
  const search = (query.get("search") ?? "").trim().toLowerCase();
  const from = Date.parse(query.get("from") ?? "");
  // A date-only `to` is that day's midnight UTC, read as an exact time.
  const until = Date.parse(query.get("to") ?? "");

  const matching = events.filter((event) => {
    if (!includeReads && event.access_kind === "read") return false;
    for (const name of EXACT_ACTIVITY_FILTERS) {
      const wanted = query.get(name);
      if (wanted && event[name] !== wanted) return false;
    }
    const at = Date.parse(event.occurred_at);
    if (!Number.isNaN(from) && at < from) return false;
    if (!Number.isNaN(until) && at > until) return false;
    if (search) {
      const texts = [event.summary, event.actor_label, event.action];
      if (!texts.some((text) => (text ?? "").toLowerCase().includes(search)))
        return false;
    }
    return true;
  });

  const sorted = matching.sort(
    (a, b) => Date.parse(b.occurred_at) - Date.parse(a.occurred_at),
  );
  const page = Math.max(1, parseIntOr(query.get("page"), 1));
  const limit =
    query.get("limit") === null
      ? ADMIN_V2_ACTIVITY_DEFAULT_LIMIT
      : Number(query.get("limit"));
  const reply: AdminV2ActivityListResponse = {
    data: sorted.slice((page - 1) * limit, page * limit),
    total: sorted.length,
    page,
    limit,
  };
  return ok(reply);
}

/* ---------- Feature status (BE-04) ---------- */

type FeatureFixture = Omit<AdminV2FeatureStatus, "key">;

/** Typed by key, so a switch without a fixture fails typecheck. */
const FEATURES: Record<AdminV2FeatureKey, FeatureFixture> = {
  notification_campaign_sending: {
    label: "Send notification campaigns",
    enabled: false,
    when_off: NOT_YET,
  },
  quest_revisions: {
    label: "Change a running quest's rewards (future revisions)",
    enabled: false,
    when_off: NOT_YET,
  },
  brand_affiliate_linking: {
    label: "Link a brand to Involve or a tracking URL",
    enabled: false,
    when_off: NOT_YET,
  },
  missing_order_evidence: {
    label: "Customer proof on missing-order claims",
    enabled: false,
    when_off: NOT_YET,
  },
  floating_widget: {
    label: "Floating bubble on the app home",
    enabled: true,
    when_off: "Members see no floating bubble. Engineering turns it on.",
  },
  quest_tasks_v2: {
    label: "New quest tasks",
    enabled: true,
    when_off:
      "Quests keep the old task list; the new task types cannot be saved.",
  },
  partner_reread: {
    label: "Partner re-read (nightly, quest and admin)",
    enabled: true,
    when_off:
      "Until it is back on, the nightly re-read and its manual runs are skipped, the quest-score re-read stops (the 12-hour pull still updates quest scores), and the admin re-reads are refused. The 12-hour pull and the month previews still read the partner.",
  },
  support_chat: {
    label: "In-app chat",
    enabled: true,
    when_off:
      "Members cannot start a chat in the app. Chats already open stay readable here.",
  },
  gogopass: {
    label: "GoGoPass purchases",
    enabled: false,
    when_off:
      "Members cannot buy GoGoPass. Renewals are still charged, but current members' benefits stop within a day, because their membership is no longer checked.",
  },
  mycashback_adjudication: {
    label: "Link a MyCashback account to its owner",
    enabled: false,
    when_off:
      "Link owner answers that it is switched off. The contested list still works.",
  },
  auto_brand_card_tags: {
    label: "Automatic Grab Coupon and Extra cashback tags",
    enabled: false,
    when_off:
      "App brand cards still follow the hand-set Extra cashback and Grab Coupon switches. Brand info already shows live Upsize and Coupon rows. Engineering turns this on when the Brands redesign goes live.",
  },
  reward_list: {
    label: "Give a list of rewards",
    enabled: true,
    when_off:
      "Rewards are given one at a time with Create Reward. Engineering turns the list on after a check on preview.",
  },
  reward_schedule: {
    label: "Pay a reward later",
    enabled: true,
    when_off:
      "Every reward in a list pays when it is given; a row with a later time is refused. Engineering turns later payouts on after a check on preview.",
  },
  point_grant_schedule: {
    label: "Give points later or after approval",
    enabled: false,
    when_off:
      "Give now still works. Giving points at a later time, or after a second person approves, is refused and nothing is given. Engineering turns it on after a check on preview.",
  },
};

function featureReply(empty: boolean): AdminV2FeatureStatusResponse {
  // The contract's key order; an empty answer keeps the same ten, all off.
  const features = ADMIN_V2_FEATURE_KEYS.map((key) => ({
    key,
    ...FEATURES[key],
    enabled: !empty && FEATURES[key].enabled,
  }));
  return { features };
}

/* ---------- Member lookup (BE-05) ---------- */

/**
 * A seeded member; `username` is "" when the account has none. `market` is
 * read only by the palette lookup (#5796); a row without one has none stored.
 */
type MemberRow = {
  userId: string;
  username: string;
  email: string;
  phone: string;
  disabled: boolean;
  walletFrozen: boolean;
  walletFrozenAt: string | null;
  market?: string;
};

const MEMBER_ROWS: MemberRow[] = [
  {
    userId: "665f0c0ffee00000000000a1",
    username: "somchai.k",
    email: "somchai@example.com",
    phone: "+66812345678",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
    market: "TH",
  },
  {
    userId: "665f0c0ffee00000000000a2",
    username: "nok.p",
    email: "nok@example.com",
    phone: "+66898765432",
    disabled: false,
    walletFrozen: true,
    walletFrozenAt: "2026-10-20T04:00:00.000Z",
  },
  {
    userId: "665f0c0ffee00000000000a3",
    username: "",
    email: "noname@example.com",
    phone: "+66811112222",
    disabled: true,
    walletFrozen: false,
    walletFrozenAt: null,
  },
  // The API's email index is unique, so two accounts hold one address only in two cases.
  {
    userId: "665f0c0ffee00000000000a4",
    username: "twin.a",
    email: "Twin@Example.com",
    phone: "+66855555555",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
  },
  // An older account: the phone in the national form.
  {
    userId: "665f0c0ffee00000000000a5",
    username: "twin.b",
    email: "twin@example.com",
    phone: "0866666666",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
  },
  // A blank and a short stored phone: a phone search never finds them, as in the API.
  {
    userId: "665f0c0ffee00000000000ad",
    username: "blank.contacts",
    email: "",
    phone: "",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
  },
  {
    userId: "665f0c0ffee00000000000ae",
    username: "short.dirty",
    email: "",
    phone: "0812",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
  },
  // Email OTP sign-up: the username is the email's first part (#5796).
  {
    userId: "665f0c0ffee00000000000b1",
    username: "linh.tran",
    email: "linh.tran@example.vn",
    phone: "+84901234567",
    disabled: false,
    walletFrozen: false,
    walletFrozenAt: null,
    market: "VN",
  },
];

/**
 * True for a member ID (lower case) the lookup fixture holds, so another mock
 * can act on the member the lookup found: the points grant takes these IDs.
 */
export function isMockLookupMemberId(id: string): boolean {
  return MEMBER_ROWS.some((row) => row.userId === id);
}

/**
 * True for a lookup fixture member (lower-case ID) whose account is disabled:
 * the points grant refuses it, as the API does (#5325).
 */
export function isMockLookupMemberDisabled(id: string): boolean {
  return MEMBER_ROWS.some((row) => row.userId === id && row.disabled);
}

/**
 * A typed phone in the forms the API reads: compact, and a Thai mobile also
 * as +66 or 0. None unless it is an optional + and 8 to 15 digits once
 * compacted, so a blank or short stored phone is never found.
 */
function phoneForms(q: string): string[] {
  const phone = q.replace(/[\s\-()]/g, "");
  if (!/^\+?\d{8,15}$/.test(phone)) return [];
  if (/^0\d{9}$/.test(phone)) return [phone, `+66${phone.slice(1)}`];
  if (/^\+66\d{9}$/.test(phone)) return [phone, `0${phone.slice(3)}`];
  return [phone];
}

/**
 * How a row matches `q`, or null, as the API reads it: 24 hex is a member ID,
 * "@" an email as typed or in lower case, anything else a phone against the
 * stored number.
 */
function matchOf(row: MemberRow, q: string): AdminV2MemberLookupMatch | null {
  if (/^[0-9a-f]{24}$/i.test(q))
    return q.toLowerCase() === row.userId ? "user_id" : null;
  if (q.includes("@"))
    return row.email === q || row.email === q.toLowerCase() ? "email" : null;
  return phoneForms(q).includes(row.phone) ? "phone" : null;
}

function memberOf(
  row: MemberRow,
  matchedBy: AdminV2MemberLookupMatch,
): AdminV2MemberLookupHit {
  return {
    userId: row.userId,
    name: adminV2MemberName(row.username),
    status: row.disabled ? "disabled" : "active",
    walletFrozen: row.walletFrozen,
    walletFrozenAt: row.walletFrozenAt,
    matchedBy,
  };
}

function lookupReply(q: string, rows: MemberRow[]): MockApiResult {
  if (q === "" || q.length > ADMIN_V2_MEMBER_LOOKUP_MAX_QUERY_LENGTH) {
    return fail(
      400,
      validationError(
        ADMIN_V2_MEMBER_LOOKUP_INVALID_MESSAGE,
        "/admin/members/lookup",
      ),
    );
  }
  const hits = rows.flatMap((row) => {
    const matchedBy = matchOf(row, q);
    return matchedBy ? [{ row, matchedBy }] : [];
  });
  const [hit] = hits;
  const reply: AdminV2MemberLookupResponse =
    hits.length > 1
      ? { member: null, ambiguous: true }
      : hit
        ? { member: memberOf(hit.row, hit.matchedBy), ambiguous: false }
        : { member: null, ambiguous: false };
  return ok(reply);
}

/* ---------- Command palette lookup (#5796 slice 2) ---------- */

/**
 * The read permissions of every screen a result opens. Built-in roles pass on
 * the `viewer` floor; a custom role needs all four, as the API.
 */
const PALETTE_LOOKUP_PERMISSIONS: readonly Permission[] = [
  "conversion:view",
  "users:view",
  "withdraw:view",
  "brands:view",
];

type PaletteRecordRow = Omit<AdminV2LookupRecord, "matchedBy">;

/** Newest first within each kind, as the API sorts them. */
const PALETTE_RECORD_ROWS: PaletteRecordRow[] = [
  // An untagged order: no member.
  {
    kind: "partner_record",
    id: "900000002",
    userId: null,
    orderNumber: "LZD-555",
    shopName: "Lazada TH",
    status: "pending",
    market: "TH",
    occurredAt: "2026-11-03T03:00:00.000Z",
  },
  {
    kind: "partner_record",
    id: "763322654",
    userId: "665f0c0ffee00000000000a1",
    orderNumber: "LZD-555",
    shopName: "Lazada TH",
    status: "approved",
    market: "TH",
    occurredAt: "2026-11-01T03:00:00.000Z",
  },
  // The shop reported its own record ID as the order number: found once.
  {
    kind: "partner_record",
    id: "800000001",
    userId: "665f0c0ffee00000000000a2",
    orderNumber: "800000001",
    shopName: "Shopee TH",
    status: "pending",
    market: "TH",
    occurredAt: "2026-10-30T03:00:00.000Z",
  },
  {
    kind: "payout",
    id: "665f0c0ffee00000000000d1",
    userId: "665f0c0ffee00000000000a1",
    orderNumber: null,
    shopName: null,
    status: "pending",
    market: "TH",
    occurredAt: "2026-11-04T03:00:00.000Z",
  },
  {
    kind: "claim",
    id: "665f0c0ffee00000000000e1",
    userId: "665f0c0ffee00000000000a2",
    orderNumber: "SHP-777",
    shopName: "Shopee TH",
    status: "pending",
    market: "TH",
    occurredAt: "2026-11-05T03:00:00.000Z",
  },
];

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** `a***@domain`, as the API masks it; null when there is no email. */
function paletteMaskedEmail(email: string): string | null {
  if (!email.includes("@")) return null;
  const [local = "", domain = ""] = email.split("@");
  return `${local.slice(0, 1)}***@${domain}`;
}

/** A username that is an email, a phone or the email's first part is masked, as in the API. */
function paletteName(row: MemberRow) {
  const name = row.username.trim();
  const local = row.email.split("@")[0]?.trim().toLowerCase() ?? "";
  const revealing =
    name.includes("@") ||
    /^\+?[\d\s-]{6,}$/.test(name) ||
    (local !== "" && name.toLowerCase() === local);
  return adminV2MemberName(revealing ? `${name.slice(0, 1)}***` : name);
}

/** How a row matches the palette search, or null, by the API's branches. */
function paletteMemberMatch(
  row: MemberRow,
  q: string,
): AdminV2LookupMemberMatch | null {
  if (OBJECT_ID_HEX.test(q)) {
    return row.userId === q.toLowerCase() ? "user_id" : null;
  }
  const emailStarts =
    row.email !== "" &&
    [q, q.toLowerCase()].some((form) => row.email.startsWith(form));
  if (q.includes("@")) return emailStarts ? "email" : null;
  const compact = q.replace(/[\s\-()]/g, "");
  if (/^\+?[\d\s\-()]+$/.test(q) && compact.replace(/\D/g, "").length >= 3) {
    const forms = [compact];
    if (/^0\d/.test(compact)) forms.push(`+66${compact.slice(1)}`);
    if (compact.startsWith("+66")) forms.push(`0${compact.slice(3)}`);
    return row.phone !== "" && forms.some((form) => row.phone.startsWith(form))
      ? "phone"
      : null;
  }
  if (row.username.toLowerCase().includes(q.toLowerCase())) return "name";
  return emailStarts ? "email" : null;
}

function paletteMember(
  row: MemberRow,
  matchedBy: AdminV2LookupMemberMatch,
): AdminV2LookupMember {
  return {
    userId: row.userId,
    name: paletteName(row),
    maskedEmail: paletteMaskedEmail(row.email),
    maskedPhone: row.phone.trim() ? `***${row.phone.trim().slice(-4)}` : null,
    market: row.market ?? null,
    status: row.disabled ? "disabled" : "active",
    matchedBy,
  };
}

/** Exact IDs first, then partner records by order number, each record once. */
function paletteRecords(q: string): AdminV2LookupRecord[] {
  const byId = PALETTE_RECORD_ROWS.filter((row) =>
    /^[1-9]\d{0,15}$/.test(q)
      ? row.kind === "partner_record" && row.id === q
      : OBJECT_ID_HEX.test(q) &&
        row.kind !== "partner_record" &&
        row.id === q.toLowerCase(),
  );
  const key = q.normalize("NFKC").toUpperCase();
  const orderShaped =
    /^[A-Za-z0-9._/-]{4,64}$/.test(key) &&
    /\d/.test(key) &&
    !/^\d{4}-\d{2}-\d{2}/.test(key);
  const byOrder = orderShaped
    ? PALETTE_RECORD_ROWS.filter(
        (row) =>
          row.kind === "partner_record" &&
          row.orderNumber === key &&
          !byId.includes(row),
      )
    : [];
  return [
    ...byId.map((row) => ({ ...row, matchedBy: "record_id" as const })),
    ...byOrder.map((row) => ({ ...row, matchedBy: "order_number" as const })),
  ];
}

/**
 * The API's body rules: no other key ("property <key> should not exist"),
 * then `q` trimmed and held to `ADMIN_V2_LOOKUP_QUERY_PATTERN`.
 */
function paletteQuery(body: unknown): string | MockApiResult {
  const record =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const extra = Object.keys(record).find((key) => key !== "q");
  if (extra) {
    return fail(
      400,
      validationError(
        `property ${extra} should not exist`,
        ADMIN_V2_LOOKUP_PATH,
      ),
    );
  }
  const q = typeof record.q === "string" ? record.q.trim() : "";
  if (!ADMIN_V2_LOOKUP_QUERY_PATTERN.test(q)) {
    return fail(
      400,
      validationError(ADMIN_V2_LOOKUP_INVALID_MESSAGE, ADMIN_V2_LOOKUP_PATH),
    );
  }
  return q;
}

function paletteLookupReply(q: string, empty: boolean): MockApiResult {
  const members = empty
    ? []
    : MEMBER_ROWS.flatMap((row) => {
        const matchedBy = paletteMemberMatch(row, q);
        return matchedBy ? [paletteMember(row, matchedBy)] : [];
      }).sort((a, b) => b.userId.localeCompare(a.userId));
  const records = empty ? [] : paletteRecords(q);
  const reply: AdminV2LookupResponse = {
    members: members.slice(0, ADMIN_V2_LOOKUP_PAGE_SIZE),
    membersMore: members.length > ADMIN_V2_LOOKUP_PAGE_SIZE,
    records: records.slice(0, ADMIN_V2_LOOKUP_PAGE_SIZE),
    recordsMore: records.length > ADMIN_V2_LOOKUP_PAGE_SIZE,
    orderNumbersUnavailable: false,
  };
  return ok(reply);
}

/**
 * `POST /admin/lookup`: the role check, then the drawn state, then the body,
 * as the API runs its guards before its validation pipe.
 */
function tryPaletteLookup(input: MockApiInput): MockApiResult | null {
  if (input.method.toUpperCase() !== "POST") return null;
  if (input.path.join("/") !== ADMIN_V2_LOOKUP_PATH.slice(1)) return null;
  const role = input.role ?? "viewer";
  const allowed = meetsApiRoleFloor(role, "viewer", () =>
    PALETTE_LOOKUP_PERMISSIONS.every((permission) => roleCan(role, permission)),
  );
  if (!allowed) return fail(403, refusedBody(FORBIDDEN_MESSAGE));
  return respond("admin-lookup", (empty) => {
    const q = paletteQuery(input.body);
    return typeof q === "string" ? paletteLookupReply(q, empty) : q;
  });
}

/* ---------- Quest live scoring (BE-14) ---------- */

function liveScoringReply(
  questId: string,
  empty: boolean,
): AdminV2QuestLiveScoring {
  if (empty || questId === "q_off")
    return { quest_id: questId, configured: false, mode: "off", live: false };
  if (questId === "q_shadow")
    return { quest_id: questId, configured: true, mode: "shadow", live: false };
  return { quest_id: questId, configured: true, mode: "live", live: true };
}

function decodeId(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/* ---------- Routing ---------- */

/** The fixed routes, by their joined path (a Map, so no inherited key matches). */
const ROUTE_KEYS = new Map<string, string>([
  ["admin/customer-inbox/summary", "inbox-summary"],
  ["admin/referral-payouts/summary", "referral-payouts-summary"],
  ["admin/conversion-all/summary", "conversions-summary"],
  ["admin/list-mycashback-users/summary", "mycashback-users-summary"],
  ["admin/credit-scores/summary", "credit-scores-summary"],
  ["admin/membership/users/summary", "membership-summary"],
  ["admin/product-access/summary", "product-access-summary"],
  ["offer/admin/category/list/summary", "categories-summary"],
  ["admin/withdraw-fee-coupons/summary", "fee-coupons-summary"],
  ["admin/market-availability/summary", "markets-summary"],
  ["admin/rewards/summary", "rewards-summary"],
  /**
   * #4178: the Given by dropdown (empty fixture). The Given rewards list
   * itself (`admin/rewards`, key rewards-history) moved to
   * mockAdminV2Rewards.ts with BE-12 (#4378).
   */
  ["admin/rewards/givers", "rewards-givers"],
  ["admin/activity", "activity"],
  ["admin/feature-status", "feature-status"],
  ["admin/members/lookup", "member-lookup"],
]);

function routeKey(path: string[]): string | null {
  const fixed = ROUTE_KEYS.get(path.join("/"));
  if (fixed) return fixed;
  const [root, section, id, action] = path;
  return path.length === 4 &&
    root === "point" &&
    section === "admin-quest" &&
    action === "live-scoring" &&
    id
    ? "quest-live-scoring"
    : null;
}

export function tryMockAdminV2SharedRequest(
  input: MockApiInput,
): MockApiResult | null {
  const palette = tryPaletteLookup(input);
  if (palette) return palette;
  if (input.method.toUpperCase() !== "GET") return null;
  const key = routeKey(input.path);
  if (!key) return null;

  // The API's role floors: the membership summary is superadmin. The
  // member lookup is support and up, plus the built-in Accountant (rewards and
  // points). The route has no `@RequirePermission`, so a custom role is refused
  // whatever it holds.
  const role = input.role ?? "viewer";
  if (key === "membership-summary" && !meetsApiRoleFloor(role, "superadmin")) {
    return fail(403, refusedBody(FORBIDDEN_MESSAGE));
  }
  if (
    key === "member-lookup" &&
    !(meetsApiRoleFloor(role, "support") || role === "accountant")
  ) {
    return fail(403, refusedBody(FORBIDDEN_MESSAGE));
  }

  const query = input.searchParams;
  switch (key) {
    case "inbox-summary":
      return respond(
        key,
        (empty) => inboxSearchProblem(query) ?? ok(inboxReply(empty)),
      );
    case "referral-payouts-summary":
      return respond(key, (empty) => ok(referralPayoutsReply(empty)));
    case "conversions-summary":
      return respond(key, (empty) => ok(conversionsReply(empty)));
    case "mycashback-users-summary":
      return respond(key, (empty) => ok(myCashbackUsersReply(empty)));
    case "credit-scores-summary":
      return respond(key, (empty) => ok(creditScoresReply(empty)));
    case "membership-summary":
      return respond(key, (empty) =>
        ok(membershipReply(empty, stateFor(key) === "unrecorded")),
      );
    case "product-access-summary":
      return respond(key, (empty) => ok(productAccessReply(empty)));
    case "categories-summary":
      return respond(key, (empty) => ok(categoriesReply(empty)));
    case "fee-coupons-summary":
      return respond(key, (empty) => ok(feeCouponsReply(empty)));
    case "markets-summary":
      return respond(key, (empty) => ok(marketsReply(empty)));
    case "rewards-summary":
      return respond(key, (empty) => ok(rewardsReply(empty)));
    case "rewards-givers":
      return respond(key, () => ok({ data: [] }));
    case "activity":
      return respond(key, (empty) =>
        activityReply(query, empty ? [] : activityFixture(Date.now())),
      );
    case "feature-status":
      return respond(key, (empty) => ok(featureReply(empty)));
    case "member-lookup": {
      const q = (query.get("q") ?? "").trim();
      return respond(key, (empty) => lookupReply(q, empty ? [] : MEMBER_ROWS));
    }
    case "quest-live-scoring": {
      const questId = decodeId(input.path[2] ?? "");
      return respond(key, (empty) => ok(liveScoringReply(questId, empty)));
    }
    default:
      return null;
  }
}
