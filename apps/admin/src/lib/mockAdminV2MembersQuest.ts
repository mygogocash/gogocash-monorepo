/**
 * Admin redesign v2, Phase 5 mock (#4379): answers the routes typed in
 * `packages/contracts/src/admin-v2-members-quest.ts`, so the Members and
 * Quest pages build against the mock while the API lands. Fixture-only;
 * `/api/backend` (real API) never reaches this module.
 *
 * Owned here (older handlers that match these paths are no longer reached):
 *   GET    /admin/credit-scores/:userId/history   key score-history
 *   GET    /admin/members/:userId/sign-ins        key member-sign-ins
 *   DELETE /admin/membership/tiers/:id            key tier-delete
 *   POST   /point/admin-create-point              key point-grant
 *   POST   /withdraw/delete-user-data             key member-deletion
 *   POST   /withdraw/distribute-quest-rank        key quest-prize
 *   GET    /admin/gogopass                        key gogopass-summary
 *   GET    /admin/gogopass/members                key gogopass-members
 *   GET    /admin/gogopass/members/:userId        key gogopass-member
 *   GET    /point/admin-point-grants              key point-grants-list
 *   POST   /point/admin-point-grants              key point-grants-ask
 *   POST   /point/admin-point-grants/:id/approve  key point-grants-approve
 *   POST   /point/admin-point-grants/:id/cancel   key point-grants-cancel
 * (the last four are #6151 BE-13 "Give later", typed in
 * `packages/contracts/src/admin-v2-point-grants.ts`; their fixture state is
 * `mockAdminV2PointGrants.ts`).
 * The tier delete reads and changes the classic tier list only through
 * `tryMockAdminFeaturesRequest`, the classic module's own entry, so the
 * classic Membership page and this route see the same tiers and members.
 * The member deletion keeps one state per member, seeded with u3 scheduled
 * and u82 anonymized; mockApiCore's member summary (`list-check-admin`)
 * reads it through `mockAdminV2MemberDeletion`, so the classic and the
 * redesigned member pages show what this route wrote. The quest prize credit
 * reads the classic quest fixture, and marks the classic leaderboard's paid
 * ranks, through the source mockApiCore passes on each call.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request. A comma
 * list of <key>:<state>, where state is
 *   empty    the success shape with nothing in it (no history points, no
 *            sign-ins);
 *   error    500, the API's envelope with "Internal server error"
 *            (the drawn "Could not load" or "Could not save");
 *   refused  403, the API's envelope with the API's words.
 * "*" applies to every key; an exact key wins over "*". Unknown keys and
 * states are ignored. Writes ignore "empty". Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="member-sign-ins:empty,score-history:error" npm run dev
 * Board 1D (no members yet) is
 *   gogopass-summary:empty,gogopass-members:empty
 * Empty on gogopass-member answers 404 "This member has no GoGoPass
 * membership." after the id checks. Empty on the summary keeps the fixed
 * benefits and the cap of 100, with every count at 0.
 * Unset: every route answers success. Tests set it with vi.stubEnv.
 * The refusals drawn with their own words come from the data: deleting
 * the classic Basic tier answers the members 409 (it has active members),
 * deleting GoGoPass Plus, the tier the mock's RevenueCat maps, answers the
 * coded 409 `MEMBERSHIP_TIER_REVENUECAT_MAPPED` before any count (#4367 OD1),
 * the same grant twice answers the duplicate 409, and a grant to the member
 * lookup's disabled member answers the API's 403 `MEMBER_ACCOUNT_DISABLED`
 * (#5325). The grant's frozen-wallet and closed-account refusals are not
 * modelled: the page never sends a frozen wallet.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, `timestamp` and `path` (the request path with each
 * query value redacted), and no `error` key.
 *
 * Roles, as the API. The tier delete is superadmin, so an admin, an editor, a
 * viewer and the Accountant are refused here (for the tier delete mockApiCore
 * refuses roles without users:manage first, with its own body). The grant is
 * superadmin with `@MoneyApproval()`: a Super Admin and the built-in
 * Accountant pass, as with `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY` unset, and an
 * admin, an editor and a viewer are refused. The mock models that switch-off
 * state. With the variable set to `1` the API admits only `withdraw:approve`
 * holders and refuses a Super Admin with the money-approval words; the mock
 * does not model that. The score history, the sign-ins and the three
 * GoGoPass reads are viewer and not checked. The admin's country scope is an
 * API concern this mock does not model. The GoGoPass reads do not write the
 * access log.
 * The member deletion is superadmin: an admin, an editor, a viewer and the
 * Accountant are refused here. mockApiCore skips its withdraw:manage check
 * for this POST, so they get this module's envelope, not the classic body.
 * The quest prize credit is superadmin with `@MoneyApproval()`, as the grant:
 * a Super Admin and the built-in Accountant pass, and an admin, an editor
 * and a viewer are refused here. mockApiCore skips its withdraw:manage check
 * for that write too.
 *
 * Give later (#6151 S0) models the switch-off state only:
 * `ADMIN_POINT_GRANT_SCHEDULE_ENABLED` is never on, so asking and approving
 * answer the 503 `POINT_GRANT_SCHEDULE_DISABLED` right after the role check
 * and before the body is read, and write nothing. The list reads six fixed
 * grants, one of each status and both kinds of give, and a cancel works on
 * the two open ones, as the API's cancel does with the switch off. The
 * mock sees no headers, so it cannot refuse a bad `Idempotency-Key`; it has
 * no second admin, so four-eyes is never shown; and the API's own words for
 * the 404 and the 409 `POINT_GRANT_NOT_OPEN` are not in the ticket, so those
 * two are the mock's. All four routes carry Give now's role floor, the list
 * included.
 *
 * Fixture-only differences from the API:
 * - Member ids are the mock members' `u<n>` and tier ids the classic
 *   `tier_<name>`; the API answers 400 for both.
 * - The mock does not see request headers, so a grant is always keyed by its
 *   effect: the same grant again is the duplicate 409 even with an
 *   Idempotency-Key, which the API would replay.
 * - Score history comes from this file: u1 and u2 have fixed dates; every
 *   other member carries its stored score flat from the month its mock
 *   account was made. An override through the classic credit-score mock
 *   does not show in it.
 * - The API's pipe forbids unknown query keys (`forbidNonWhitelisted`); the
 *   mock ignores them.
 * - The mock cannot refuse a missing or bad Idempotency-Key or
 *   X-Expected-Admin-Id on the quest prize credit (it sees no headers); the
 *   typed client always sends both.
 * - The quest prize credit takes the classic fixture's `q_<name>` quest ids
 *   and `mcb<n>` members, which the API answers 400. It requires a
 *   `reason`, as the API does since #4368, and keeps it nowhere (the API
 *   keeps it on the activity event, which this mock does not model). The
 *   board is never another round's, so the NOT_AUTHORITATIVE refusal never
 *   shows; the paid ranks keep no amount, so a prize changed after its
 *   credit is answered again instead of refused.
 * - GoGoPass is five fixed memberships (u1, u2, u4, u7, u8). Usernames come
 *   from the mock users. The benefit month matches
 *   `adminV2GoGoPassBenefitWindow`, anchored on the fixture's joined date;
 *   the API anchors on `original_purchase_at`. A waiver marked previous, and
 *   any waiver of a member who is not in the pilot, does not count as this
 *   month. `renewalsRecorded` is true only when
 *   `GOGOPASS_BILLING_LEDGER_ENABLED` is exactly "1" (unset is false, so the
 *   page says "Not recorded yet"). u82 is anonymized, so opening it is
 *   "User not found".
 * - No nightly purge runs: a member scheduled here stays scheduled, and only
 *   u82 is anonymized. The deletion race (409) cannot happen. Other classic
 *   routes (the Users list, the withdrawal queue) still show u82's fixture
 *   contacts, the member's Referrals summary still shows its username, and
 *   its account dates come from the fixture (relative to load time), so it
 *   reads as opened after it was erased.
 */
import {
  ADMIN_V2_GOGOPASS_BENEFIT_KEY,
  ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
  ADMIN_V2_GOGOPASS_MAX_LIMIT,
  ADMIN_V2_GOGOPASS_MAX_PAGE,
  ADMIN_V2_GOGOPASS_MEMBER_STATUSES,
  ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE,
  ADMIN_V2_GOGOPASS_PILOT_CAP,
  ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH,
  ADMIN_V2_GOGOPASS_QUERY_MESSAGE,
  ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
  ADMIN_V2_GOGOPASS_STATUS_MESSAGE,
  ADMIN_V2_GOGOPASS_WAIVER_CAP_THB,
  ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
  ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
  ADMIN_V2_MEMBER_DELETION_GRACE_DAYS,
  ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH,
  ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT,
  ADMIN_V2_POINT_GRANTS_MAX_LIMIT,
  ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE,
  ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
  ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE,
  ADMIN_V2_POINT_GRANTS_STATUSES,
  ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE,
  ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE,
  ADMIN_V2_POINT_GRANT_DISABLED_CODE,
  ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH,
  ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS,
  ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_CURRENCIES,
  ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT,
  ADMIN_V2_QUEST_PRIZE_MAX_RANK,
  ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH,
  ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE,
  ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_MAX_MONTHS,
  ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE,
  ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE,
  ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  ADMIN_V2_SIGN_INS_IP_MESSAGE,
  ADMIN_V2_SIGN_INS_MAX_LIMIT,
  ADMIN_V2_SIGN_INS_MAX_PAGE,
  BANGKOK_UTC_OFFSET_MS,
  adminV2GoGoPassBenefitWindow,
  adminV2GoGoPassNetPoints,
  adminV2MemberName,
  adminV2MembershipTierInUseMessage,
  bangkokDayKey,
  cutMoney2,
  cutMoneyToMinor,
  fromMinorUnits,
  sumByCurrency,
  type AdminV2GoGoPassMember,
  type AdminV2GoGoPassMemberResponse,
  type AdminV2GoGoPassMemberStatus,
  type AdminV2GoGoPassMembersResponse,
  type AdminV2GoGoPassMoney,
  type AdminV2GoGoPassStore,
  type AdminV2GoGoPassSummaryResponse,
  type AdminV2MemberDeletionResponse,
  type AdminV2MemberDeletionState,
  type AdminV2MemberSignIn,
  type AdminV2MemberSignInsResponse,
  type AdminV2MembersQuestErrorBody,
  type AdminV2MembershipTierDeleteErrorBody,
  type AdminV2MembershipTierDeleteResponse,
  type AdminV2PointGrantErrorBody,
  type AdminV2PointGrantOutcomeResponse,
  type AdminV2PointGrantResponse,
  type AdminV2PointGrantsErrorBody,
  type AdminV2PointGrantsResponse,
  type AdminV2PointGrantStatus,
  type AdminV2QuestPrizeResponse,
  type AdminV2ScoreHistoryPoint,
  type AdminV2ScoreHistoryResponse,
} from "@gogocash/contracts";
import { mockMyCashback, mockUsers } from "@/app/api/mock/data";
import { tierFromScore } from "@/lib/creditTier";
import {
  MOCK_REVENUECAT_TIER_ID,
  tryMockAdminFeaturesRequest,
} from "@/lib/mockAdminFeatures";
import {
  isMockLookupMemberDisabled,
  isMockLookupMemberId,
} from "@/lib/mockAdminV2Shared";
import {
  cancelMockPointGrant,
  findMockPointGrant,
  isOpenPointGrant,
  queryMockPointGrants,
  resetMockPointGrants,
} from "@/lib/mockAdminV2PointGrants";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult. A type
// import from mockApiCore would close a cycle (mockApiCore imports this hook),
// which the no-circular-deps guard counts even though it is erased at runtime.
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };
type MockState = "empty" | "error" | "refused";
const MOCK_STATES: readonly MockState[] = ["empty", "error", "refused"];

/**
 * What mockApiCore lends the quest prize credit on each call, since this
 * module cannot import it: its quest fixture, and the classic leaderboard's
 * paid ranks (`<questId>:<rank>:<userId>`), which a credit adds to.
 */
type MockQuestPrizeQuest = {
  _id: string;
  end_date: string;
  reward_distribution_delay_days: number;
  reward_distribution_scheduled_at: string | null;
  rewards: readonly { rank: number; reward: number; currency: string }[];
};
type MockQuestPrizeSource = {
  quest: (id: string) => MockQuestPrizeQuest | null;
  paid: Set<string>;
};
/** No quests, so every quest is unknown. Calls without a source get this. */
const NO_QUESTS: MockQuestPrizeSource = {
  quest: () => null,
  paid: new Set<string>(),
};

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const INTERNAL_MESSAGE = "Internal server error";
const BAD_USER_ID_MESSAGE = "The user id you provided is not valid.";
/** The member page reads' lookup words, for a bad and an unknown id alike. */
const MEMBER_NOT_FOUND_MESSAGE = "User not found";
const BAD_TIER_ID_MESSAGE = "The tier id you provided is not valid.";
const NOT_A_DAY_MESSAGE =
  "Dates must be real calendar days written YYYY-MM-DD.";
const DAYS_ORDER_MESSAGE = "The start date is after the end date.";
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;
/** The mock members' ids, `u1` to `u550`. */
const MOCK_MEMBER_ID = /^u\d+$/;
/** The classic tier fixture's ids, `tier_basic` or `tier_<time>`. */
const MOCK_TIER_ID = /^tier_[a-z0-9_]+$/;
/** The activity DTO's CALENDAR_DAY_SHAPE; the pipe prints it in its words. */
const DAY_SHAPE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const IP_FILTER = /^[0-9A-Fa-f:.]{1,45}$/;
/** `normalizeClaimEmail` and `normalizeThaiPhone` (apps/api/src/user/mycashback-claim.ts). */
const EMAIL = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;
const E164 = /^\+[1-9]\d{7,14}$/;
const THAI_NATIONAL = /^0\d{9}$/;
const PHONE_SEPARATORS = /[\s()-]/g;
const GRANT_FIELDS: readonly string[] = ["point_name", "point_amount", "user"];
const WRITE_KEYS: ReadonlySet<string> = new Set([
  "tier-delete",
  "point-grant",
  "member-deletion",
  "quest-prize",
  "point-grants-list",
  "point-grants-ask",
  "point-grants-approve",
  "point-grants-cancel",
]);
/** `@MoneyApproval()` routes: the API also admits the Accountant. */
const MONEY_APPROVAL_KEYS: ReadonlySet<string> = new Set([
  "point-grant",
  "quest-prize",
  "point-grants-list",
  "point-grants-ask",
  "point-grants-approve",
  "point-grants-cancel",
]);
const DELETION_FIELDS: readonly string[] = ["userId"];
const QUEST_PRIZE_FIELDS: readonly string[] = [
  "quest_id",
  "rank",
  "user",
  "expected_amount",
  "expected_currency",
  "reason",
];
/** The classic quest fixture's ids, `q_<name>`. */
const MOCK_QUEST_ID = /^q_[a-z0-9_]+$/;
/** The classic leaderboard's members: the MyCashback rows `mcb<n>`. */
const MOCK_MCB_ID = /^mcb\d+$/;
/** The classic leaderboard (mockApiCore) ranks the first five MyCashback rows. */
const QUEST_BOARD_SIZE = 5;
/** `questWinnerSettleAt`: 7 days unless the quest says, at most 365. */
const DEFAULT_SETTLE_DAYS = 7;
const MAX_SETTLE_DAYS = 365;
const DAY_MS = 86_400_000;

type AuditSeed = {
  at: string;
  previous_score: number;
  new_score: number;
  previous_tier: string;
  new_tier: string;
};
type HistorySeed = {
  openedAt: string;
  creditScore: number;
  creditTier: string;
  audit: readonly AuditSeed[];
};

/**
 * Fixed history for two members, so every drawn state shows: u1 has three
 * changes (the last at 00:30 Bangkok on 1 July, still 30 June in UTC); u2
 * has none. The final values match the classic credit-score detail
 * (u1 200 Bronze, u2 213 Silver).
 */
const SCORE_HISTORY: Readonly<Record<string, HistorySeed>> = {
  u1: {
    openedAt: "2026-02-10T03:00:00.000Z",
    creditScore: 200,
    creditTier: "Bronze",
    audit: [
      {
        at: "2026-04-05T02:00:00.000Z",
        previous_score: 120,
        new_score: 260,
        previous_tier: "Bronze",
        new_tier: "Silver",
      },
      {
        at: "2026-06-20T09:30:00.000Z",
        previous_score: 260,
        new_score: 240,
        previous_tier: "Silver",
        new_tier: "Silver",
      },
      {
        at: "2026-06-30T17:30:00.000Z",
        previous_score: 240,
        new_score: 200,
        previous_tier: "Silver",
        new_tier: "Bronze",
      },
    ],
  },
  u2: {
    openedAt: "2026-08-03T01:00:00.000Z",
    creditScore: 213,
    creditTier: "Silver",
    audit: [],
  },
};

/**
 * Newest first. u1 covers every filter (two rows either side of Bangkok
 * midnight on 28 October, an unverified IP, an IPv6 address); u2 has one;
 * every other member has none. Documentation IP ranges only.
 */
const SIGN_INS: Readonly<Record<string, readonly AdminV2MemberSignIn[]>> = {
  u1: [
    {
      at: "2026-10-28T02:15:00.000Z",
      action: "sign_in",
      authMethod: "line",
      ip: "203.0.113.24",
      ipTrusted: true,
      platform: "ios",
      appVersion: "3.12.0",
    },
    {
      at: "2026-10-27T17:05:00.000Z",
      action: "sign_in",
      authMethod: "firebase",
      ip: "198.51.100.7",
      ipTrusted: false,
      platform: "web",
      appVersion: null,
    },
    {
      at: "2026-10-27T16:55:00.000Z",
      action: "sign_in",
      authMethod: "firebase",
      ip: "203.0.113.24",
      ipTrusted: true,
      platform: "android",
      appVersion: "3.11.2",
    },
    {
      at: "2026-10-12T08:00:00.000Z",
      action: "sign_in",
      authMethod: "telegram_miniapp",
      ip: "2001:db8::1",
      ipTrusted: true,
      platform: null,
      appVersion: null,
    },
    {
      at: "2026-09-30T10:00:00.000Z",
      action: "sign_in",
      authMethod: "minipay",
      ip: "203.0.113.99",
      ipTrusted: true,
      platform: "android",
      appVersion: "3.10.0",
    },
    {
      at: "2026-09-02T04:30:00.000Z",
      action: "register",
      authMethod: "firebase",
      ip: "203.0.113.24",
      ipTrusted: true,
      platform: "ios",
      appVersion: "3.9.1",
    },
  ],
  u2: [
    {
      at: "2026-10-20T03:00:00.000Z",
      action: "register",
      authMethod: "line",
      ip: "198.51.100.40",
      ipTrusted: true,
      platform: "android",
      appVersion: "3.12.0",
    },
  ],
};

/**
 * Deletions on file before any click (#4066), so each drawn state shows. u3
 * asked on 28 Oct 2026 and keeps every field until the purge. u82 was
 * anonymized by the nightly purge (03:00 UTC) after its date, and the purge
 * keeps both dates. u82 is even, so it has no MyCashback link in the mock,
 * and past the first 80 members, so it has no stored credit score.
 */
const DELETION_SEEDS: Readonly<Record<string, AdminV2MemberDeletionState>> = {
  u3: {
    deletionRequestedAt: "2026-10-28T05:00:00.000Z",
    deletionScheduledFor: "2026-11-27T05:00:00.000Z",
    anonymizedAt: null,
  },
  u82: {
    deletionRequestedAt: "2026-09-01T05:00:00.000Z",
    deletionScheduledFor: "2026-10-01T05:00:00.000Z",
    anonymizedAt: "2026-10-02T03:00:00.000Z",
  },
};
const NO_DELETION: AdminV2MemberDeletionState = {
  deletionRequestedAt: null,
  deletionScheduledFor: null,
  anonymizedAt: null,
};

function seededDeletions(): Map<string, AdminV2MemberDeletionState> {
  return new Map(Object.entries(DELETION_SEEDS));
}

// Module state: rebuilt by `__resetMockAdminV2MembersQuestForTest`.
let grantKeys = new Set<string>();
let grantCount = 0;
let deletions = seededDeletions();

export function __resetMockAdminV2MembersQuestForTest(): void {
  grantKeys = new Set<string>();
  grantCount = 0;
  deletions = seededDeletions();
  resetMockPointGrants();
}

/**
 * A member's deletion fields as the member summary sends them, all null for
 * none. mockApiCore's withdraw detail reads this, so the classic and the
 * redesigned member pages show what this module wrote.
 */
export function mockAdminV2MemberDeletion(
  userId: string,
): AdminV2MemberDeletionState {
  return { ...(deletions.get(userId) ?? NO_DELETION) };
}

function ok(body: unknown): MockApiResult {
  return { status: 200, body };
}

/** The one builder for every error: the API's envelope, a list joined with ", ". */
function apiError(
  status: number,
  message: string | string[],
  path: string,
  code?: AdminV2PointGrantsErrorBody["code"],
): MockApiResult {
  const body: AdminV2MembersQuestErrorBody &
    Pick<AdminV2PointGrantsErrorBody, "code"> = {
    statusCode: status,
    message: Array.isArray(message) ? message.join(", ") : message,
    ...(code === undefined ? {} : { code }),
    timestamp: new Date().toISOString(),
    path,
  };
  return { status, body };
}

/** The request path as the filter logs it: each query value redacted, the names kept. */
function apiPath(input: MockApiInput): string {
  const base = `/${input.path.join("/")}`;
  const names = [...input.searchParams.keys()];
  if (names.length === 0) return base;
  return `${base}?${names.map((name) => `${name}=[redacted]`).join("&")}`;
}

function isMockState(value: string | undefined): value is MockState {
  return MOCK_STATES.some((state) => state === value);
}

/** `NEXT_PUBLIC_ADMIN_V2_MOCK`, read on every request: an exact key wins over "*". */
function stateFor(key: string): MockState | null {
  const states = new Map<string, MockState>();
  for (const part of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name, state] = part.split(":").map((text) => text.trim());
    if (name && isMockState(state)) states.set(name, state);
  }
  return states.get(key) ?? states.get("*") ?? null;
}

function bodyObject(body: unknown): Record<string, unknown> {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : {};
}

function isMemberId(id: string): boolean {
  return OBJECT_ID_HEX.test(id) || MOCK_MEMBER_ID.test(id);
}

/* ---------- score history ---------- */

/** "Gold" from "gold": the API stores tier names capitalised. */
function apiTierName(tier: string): string {
  return tier.charAt(0).toUpperCase() + tier.slice(1);
}

/** Months since year 0 for a YYYY-MM or YYYY-MM-DD string. */
function monthIndex(value: string): number {
  return Number(value.slice(0, 4)) * 12 + Number(value.slice(5, 7)) - 1;
}

function monthLabel(index: number): string {
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/** The instant the Bangkok month starts. */
function monthStartMs(index: number): number {
  return (
    Date.UTC(Math.floor(index / 12), index % 12, 1) - BANGKOK_UTC_OFFSET_MS
  );
}

function bangkokMonthIndex(ms: number): number {
  return monthIndex(bangkokDayKey(ms) ?? "1970-01-01");
}

function historySeed(userId: string): HistorySeed | null {
  const fixed = SCORE_HISTORY[userId];
  if (fixed) return fixed;
  const user = mockUsers.find((row) => row._id === userId);
  if (!user) return null;
  const score = user.creditScore;
  return {
    openedAt: user.createdAt,
    creditScore: score ?? 0,
    creditTier:
      score === undefined ? "none" : apiTierName(tierFromScore(score)),
    audit: [],
  };
}

function historyPoints(
  seed: HistorySeed,
  fromIndex: number,
  toIndex: number,
): AdminV2ScoreHistoryPoint[] {
  const rows = [...seed.audit].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at),
  );
  const first = rows[0];
  const points: AdminV2ScoreHistoryPoint[] = [];
  for (let index = fromIndex; index <= toIndex; index += 1) {
    const start = monthStartMs(index);
    const end = monthStartMs(index + 1);
    const before = rows.filter((row) => Date.parse(row.at) < end);
    const last = before[before.length - 1];
    points.push({
      month: monthLabel(index),
      score: last
        ? last.new_score
        : first
          ? first.previous_score
          : seed.creditScore,
      tier: last
        ? last.new_tier
        : first
          ? first.previous_tier
          : seed.creditTier,
      recorded: rows.some((row) => {
        const at = Date.parse(row.at);
        return at >= start && at < end;
      }),
    });
  }
  return points;
}

function scoreHistory(
  userId: string,
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  if (!isMemberId(userId)) return apiError(400, BAD_USER_ID_MESSAGE, path);
  const seed = historySeed(userId);
  if (!seed) return apiError(404, `User ${userId} not found`, path);
  const sentFrom = searchParams.get("from");
  const sentTo = searchParams.get("to");
  if (
    [sentFrom, sentTo].some((value) => value !== null && !MONTH.test(value))
  ) {
    return apiError(400, ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE, path);
  }
  const openedIndex = bangkokMonthIndex(Date.parse(seed.openedAt));
  const currentIndex = bangkokMonthIndex(Date.now());
  const fromIndex = sentFrom === null ? openedIndex : monthIndex(sentFrom);
  const toIndex = sentTo === null ? currentIndex : monthIndex(sentTo);
  if (fromIndex > toIndex)
    return apiError(400, ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE, path);
  if (toIndex - fromIndex + 1 > ADMIN_V2_SCORE_HISTORY_MAX_MONTHS) {
    return apiError(400, ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE, path);
  }
  const shownFrom = Math.max(fromIndex, openedIndex);
  const shownTo = Math.min(toIndex, currentIndex);
  const answer: AdminV2ScoreHistoryResponse = {
    userId,
    from: monthLabel(shownFrom),
    to: monthLabel(shownTo),
    accountOpenedMonth: monthLabel(openedIndex),
    points:
      state === "empty" || shownFrom > shownTo
        ? []
        : historyPoints(seed, shownFrom, shownTo),
  };
  return ok(answer);
}

/* ---------- sign-ins ---------- */

function dayMessages(name: string, value: string | null): string[] {
  return value !== null && !DAY_SHAPE.test(value)
    ? [`${name} must match ${String(DAY_SHAPE)} regular expression`]
    : [];
}

/** `@Type(() => Number) @IsInt() @Min(min) @Max(max)`: reported Max, Min, IsInt. */
function intMessages(
  name: string,
  value: string | null,
  min: number,
  max: number,
): string[] {
  if (value === null) return [];
  const n = Number(value);
  const messages: string[] = [];
  if (!(n <= max)) messages.push(`${name} must not be greater than ${max}`);
  if (!(n >= min)) messages.push(`${name} must not be less than ${min}`);
  if (!Number.isInteger(n)) messages.push(`${name} must be an integer number`);
  return messages;
}

/** `isCalendarDay` in apps/api/src/common/bangkok-calendar.ts. */
function isCalendarDay(value: string): boolean {
  const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
  const asUtc = new Date(Date.UTC(year, month - 1, day));
  return (
    asUtc.getUTCFullYear() === year &&
    asUtc.getUTCMonth() === month - 1 &&
    asUtc.getUTCDate() === day
  );
}

function listSignIns(
  userId: string,
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
): MockApiResult {
  const from = searchParams.get("from");
  const to = searchParams.get("to");
  const ip = searchParams.get("ip");
  const messages = [
    ...dayMessages("from", from),
    ...dayMessages("to", to),
    ...(ip !== null && !IP_FILTER.test(ip)
      ? [ADMIN_V2_SIGN_INS_IP_MESSAGE]
      : []),
    ...intMessages(
      "page",
      searchParams.get("page"),
      1,
      ADMIN_V2_SIGN_INS_MAX_PAGE,
    ),
    ...intMessages(
      "limit",
      searchParams.get("limit"),
      1,
      ADMIN_V2_SIGN_INS_MAX_LIMIT,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  if ([from, to].some((day) => day !== null && !isCalendarDay(day)))
    return apiError(400, NOT_A_DAY_MESSAGE, path);
  if (from !== null && to !== null && from > to)
    return apiError(400, DAYS_ORDER_MESSAGE, path);
  if (!isMemberId(userId)) return apiError(400, MEMBER_NOT_FOUND_MESSAGE, path);
  if (!mockUsers.some((user) => user._id === userId))
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  const page = Number(searchParams.get("page") ?? 1);
  const limit = Number(
    searchParams.get("limit") ?? ADMIN_V2_SIGN_INS_DEFAULT_LIMIT,
  );
  const wanted = ip === null ? null : ip.toLowerCase();
  const rows =
    state === "empty"
      ? []
      : (SIGN_INS[userId] ?? []).filter((row) => {
          const day = bangkokDayKey(Date.parse(row.at)) ?? "";
          return (
            (from === null || day >= from) &&
            (to === null || day <= to) &&
            (wanted === null || row.ip.toLowerCase().startsWith(wanted))
          );
        });
  const answer: AdminV2MemberSignInsResponse = {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(answer);
}

/* ---------- tier delete ---------- */

function classicTierIds(): string[] {
  const hit = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "membership", "tiers"],
    searchParams: new URLSearchParams(),
    body: undefined,
  });
  const data = (hit?.body as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(data)) return [];
  return data.flatMap((tier: unknown) => {
    const id = (tier as { id?: unknown } | null)?.id;
    return typeof id === "string" ? [id] : [];
  });
}

/** Active members on a tier, counted by the classic Members list. */
function activeMembersOn(tierId: string): number {
  const hit = tryMockAdminFeaturesRequest({
    method: "GET",
    path: ["admin", "membership", "users"],
    searchParams: new URLSearchParams({ tierId, status: "active" }),
    body: undefined,
  });
  const total = (hit?.body as { total?: unknown } | undefined)?.total;
  return typeof total === "number" ? total : 0;
}

/** The API's 409 for the tier RevenueCat maps (#4367 OD1): the envelope plus its allowlisted code. */
function revenueCatTierRefusal(path: string): MockApiResult {
  const body: AdminV2MembershipTierDeleteErrorBody = {
    statusCode: 409,
    message: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE,
    code: ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE,
    timestamp: new Date().toISOString(),
    path,
  };
  return { status: 409, body };
}

function deleteTier(tierId: string, path: string): MockApiResult {
  if (!OBJECT_ID_HEX.test(tierId) && !MOCK_TIER_ID.test(tierId))
    return apiError(400, BAD_TIER_ID_MESSAGE, path);
  if (!classicTierIds().includes(tierId))
    return apiError(404, `Tier ${tierId} not found`, path);
  // After the 404 and before the member count, as the API checks it.
  if (tierId === MOCK_REVENUECAT_TIER_ID) return revenueCatTierRefusal(path);
  const members = activeMembersOn(tierId);
  if (members > 0)
    return apiError(409, adminV2MembershipTierInUseMessage(members), path);
  tryMockAdminFeaturesRequest({
    method: "DELETE",
    path: ["admin", "membership", "tiers", tierId],
    searchParams: new URLSearchParams(),
    body: undefined,
  });
  const answer: AdminV2MembershipTierDeleteResponse = { deleted: true };
  return ok(answer);
}

/* ---------- points grant ---------- */

/** `@IsString() @Transform(trim) @IsNotEmpty() @MaxLength(max)`: reported MaxLength, IsNotEmpty, IsString. */
function stringMessages(name: string, raw: unknown, max: number): string[] {
  const value = typeof raw === "string" ? raw.trim() : raw;
  const messages: string[] = [];
  if (!(typeof value === "string" && value.length <= max)) {
    messages.push(`${name} must be shorter than or equal to ${max} characters`);
  }
  if (value === "" || value === null || value === undefined)
    messages.push(`${name} should not be empty`);
  if (typeof value !== "string") messages.push(`${name} must be a string`);
  return messages;
}

/** `@Type(() => Number) @IsInt() @IsPositive() @Max(...)`: reported Max, IsPositive, IsInt. */
function amountMessages(raw: unknown): string[] {
  const value = raw === undefined || raw === null ? undefined : Number(raw);
  const messages: string[] = [];
  if (!(
    typeof value === "number" && value <= ADMIN_V2_POINT_GRANT_MAX_POINTS
  )) {
    messages.push(
      `point_amount must not be greater than ${ADMIN_V2_POINT_GRANT_MAX_POINTS}`,
    );
  }
  if (!(typeof value === "number" && value > 0))
    messages.push("point_amount must be a positive number");
  if (!(typeof value === "number" && Number.isInteger(value)))
    messages.push("point_amount must be an integer number");
  return messages;
}

/** C0 controls, DEL and C1, as the API scans them (a regex would trip no-control-regex). */
function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }
  return false;
}

function normalizeEmail(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase();
  return trimmed && EMAIL.test(trimmed) ? trimmed : null;
}

function normalizePhone(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const compact = value.replace(PHONE_SEPARATORS, "");
  if (!compact) return null;
  if (compact.startsWith("+")) return E164.test(compact) ? compact : null;
  return THAI_NATIONAL.test(compact) ? `+66${compact.slice(1)}` : null;
}

/** The member id, or the API's refusal: 24-hex id, then email, then phone. */
function resolveRecipient(
  recipient: string,
  path: string,
): string | MockApiResult {
  if (OBJECT_ID_HEX.test(recipient)) {
    const id = recipient.toLowerCase();
    // The member lookup's own fixture too: Give points names the member the
    // lookup found by ID (#4253).
    return mockUsers.some((user) => user._id === id) || isMockLookupMemberId(id)
      ? id
      : apiError(400, ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE, path);
  }
  const email = normalizeEmail(recipient);
  const phone = email ? null : normalizePhone(recipient);
  if (!email && !phone)
    return apiError(400, ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE, path);
  const matches = mockUsers.filter((user) =>
    email
      ? normalizeEmail(user.email) === email
      : normalizePhone(user.mobile) === phone,
  );
  if (matches.length === 0)
    return apiError(400, ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE, path);
  if (matches.length > 1)
    return apiError(409, ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE, path);
  return matches[0]?._id ?? "";
}

/** The API's 403 for a disabled account (#5325): the envelope plus its allowlisted code. */
function disabledRefusal(path: string): MockApiResult {
  const body: AdminV2PointGrantErrorBody = {
    statusCode: 403,
    message: ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE,
    code: ADMIN_V2_POINT_GRANT_DISABLED_CODE,
    timestamp: new Date().toISOString(),
    path,
  };
  return { status: 403, body };
}

function grantPoints(body: unknown, path: string): MockApiResult {
  const fields = bodyObject(body);
  const messages = [
    ...Object.keys(fields)
      .filter((key) => !GRANT_FIELDS.includes(key))
      .map((key) => `property ${key} should not exist`),
    ...stringMessages(
      "point_name",
      fields.point_name,
      ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
    ),
    ...amountMessages(fields.point_amount),
    ...stringMessages(
      "user",
      fields.user,
      ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  const pointName = String(fields.point_name).trim();
  if (hasControlCharacter(pointName))
    return apiError(400, ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE, path);
  const points = Number(fields.point_amount);
  const recipient = resolveRecipient(String(fields.user).trim(), path);
  if (typeof recipient !== "string") return recipient;
  const key = `${recipient}|admin_grant:${pointName}|${points}`;
  if (grantKeys.has(key))
    return apiError(409, ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE, path);
  // #5325: after the duplicate check, as the API's in-transaction member
  // checks run after its ledger-key read. Nothing is written.
  if (isMockLookupMemberDisabled(recipient)) return disabledRefusal(path);
  grantKeys.add(key);
  grantCount += 1;
  const answer: AdminV2PointGrantResponse = {
    point_id: `665f0c0ffee0000000${String(grantCount).padStart(6, "0")}`,
    point_name: pointName,
    point: points,
    user_id: recipient,
    duplicate: false,
  };
  return { status: 201, body: answer };
}

/* ---------- member deletion ---------- */

/** `AdminMemberErasureService.scheduleErasure`, without the scope check. */
function deleteMemberData(body: unknown, path: string): MockApiResult {
  const fields = bodyObject(body);
  const userId = typeof fields.userId === "string" ? fields.userId : "";
  const messages = Object.keys(fields)
    .filter((key) => !DELETION_FIELDS.includes(key))
    .map((key) => `property ${key} should not exist`);
  if (!isMemberId(userId)) messages.push("userId must be a mongodb id");
  if (messages.length > 0) return apiError(400, messages, path);
  if (!mockUsers.some((user) => user._id === userId))
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  const before = deletions.get(userId) ?? NO_DELETION;
  if (before.anonymizedAt) return deletionAnswer("already_deleted", before);
  if (before.deletionRequestedAt)
    return deletionAnswer("already_scheduled", before);
  const now = Date.now();
  const scheduled: AdminV2MemberDeletionState = {
    deletionRequestedAt: new Date(now).toISOString(),
    deletionScheduledFor: new Date(
      now + ADMIN_V2_MEMBER_DELETION_GRACE_DAYS * DAY_MS,
    ).toISOString(),
    anonymizedAt: null,
  };
  deletions.set(userId, scheduled);
  return deletionAnswer("scheduled", scheduled);
}

/**
 * The answer's keys from the member's state; 201, as the API. No mock member
 * has an account merged into it (#4336), so `mergedAccountIds` is empty.
 */
function deletionAnswer(
  status: AdminV2MemberDeletionResponse["status"],
  state: AdminV2MemberDeletionState,
): MockApiResult {
  const answer: AdminV2MemberDeletionResponse = {
    status,
    deletionScheduledFor: state.deletionScheduledFor,
    anonymizedAt: state.anonymizedAt,
    mergedAccountIds: [],
  };
  return { status: 201, body: answer };
}

/* ---------- quest prize credit ---------- */

/** `@IsString() @IsNotEmpty() @IsMongoId()`: reported IsMongoId, IsNotEmpty, IsString. */
function idMessages(name: string, raw: unknown, fixtureId: RegExp): string[] {
  const messages: string[] = [];
  if (!(
    typeof raw === "string" &&
    (OBJECT_ID_HEX.test(raw) || fixtureId.test(raw))
  ))
    messages.push(`${name} must be a mongodb id`);
  if (raw === "" || raw === null || raw === undefined)
    messages.push(`${name} should not be empty`);
  if (typeof raw !== "string") messages.push(`${name} must be a string`);
  return messages;
}

/** `@Type(() => Number) @IsInt() @Min(1) @Max(100)`: reported Max, Min, IsInt. */
function rankMessages(raw: unknown): string[] {
  const value = raw === undefined || raw === null ? undefined : Number(raw);
  const messages: string[] = [];
  if (!(typeof value === "number" && value <= ADMIN_V2_QUEST_PRIZE_MAX_RANK))
    messages.push(
      `rank must not be greater than ${ADMIN_V2_QUEST_PRIZE_MAX_RANK}`,
    );
  if (!(typeof value === "number" && value >= 1))
    messages.push("rank must not be less than 1");
  if (!(typeof value === "number" && Number.isInteger(value)))
    messages.push("rank must be an integer number");
  return messages;
}

/** `hasAtMostDecimalPlaces` (apps/api/src/common/admin-money-amount.ts). */
function hasAtMostDecimals(value: number, maximum: number): boolean {
  const [coefficient = "", exponentRaw] = value
    .toString()
    .toLowerCase()
    .split("e");
  const fractionLength = coefficient.split(".")[1]?.length ?? 0;
  const exponent = exponentRaw === undefined ? 0 : Number(exponentRaw);
  return (
    Number.isSafeInteger(exponent) &&
    Math.max(0, fractionLength - exponent) <= maximum
  );
}

/**
 * `@Type(() => Number) @IsNumber() @IsPositive() @Max(...)
 * @HasAtMostDecimalPlaces(6)`: reported decimals, Max, IsPositive, IsNumber.
 */
function prizeAmountMessages(raw: unknown): string[] {
  const value = raw === undefined || raw === null ? undefined : Number(raw);
  const messages: string[] = [];
  if (!(
    typeof value === "number" &&
    Number.isFinite(value) &&
    hasAtMostDecimals(value, ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS)
  ))
    messages.push(
      `amount must have at most ${ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS} decimal places`,
    );
  if (!(typeof value === "number" && value <= ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT))
    messages.push(
      `expected_amount must not be greater than ${ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT}`,
    );
  if (!(typeof value === "number" && value > 0))
    messages.push("expected_amount must be a positive number");
  if (!(typeof value === "number" && Number.isFinite(value)))
    messages.push(
      "expected_amount must be a number conforming to the specified constraints",
    );
  return messages;
}

/** `@IsString() @IsNotEmpty() @IsIn(['THB', 'USD'])`: reported IsIn, IsNotEmpty, IsString. */
function currencyMessages(raw: unknown): string[] {
  const messages: string[] = [];
  if (!ADMIN_V2_QUEST_PRIZE_CURRENCIES.some((currency) => currency === raw))
    messages.push(
      `expected_currency must be one of the following values: ${ADMIN_V2_QUEST_PRIZE_CURRENCIES.join(", ")}`,
    );
  if (raw === "" || raw === null || raw === undefined)
    messages.push("expected_currency should not be empty");
  if (typeof raw !== "string")
    messages.push("expected_currency must be a string");
  return messages;
}

/**
 * `questWinnerSettleAt` (apps/api/src/point/quest-payout-schedule.ts): the
 * stored date wins, else 09:00 Bangkok (02:00 UTC) on the Bangkok day the
 * quest ended plus its delay, or the end itself for a delay of 0. The mock
 * quests have no arrival grace to wait for.
 */
function questSettlesAt(quest: MockQuestPrizeQuest, end: number): number {
  const stored = quest.reward_distribution_scheduled_at
    ? Date.parse(quest.reward_distribution_scheduled_at)
    : Number.NaN;
  if (Number.isFinite(stored)) return stored;
  const delay = quest.reward_distribution_delay_days;
  const days =
    Number.isSafeInteger(delay) && delay >= 0
      ? Math.min(delay, MAX_SETTLE_DAYS)
      : DEFAULT_SETTLE_DAYS;
  if (days === 0) return end;
  const endDay = new Date(end - 1 + BANGKOK_UTC_OFFSET_MS);
  return Date.UTC(
    endDay.getUTCFullYear(),
    endDay.getUTCMonth(),
    endDay.getUTCDate() + days,
    2,
  );
}

/** `WithdrawService.distributeQuestRank`, after the headers this mock cannot see. */
function creditQuestPrize(
  body: unknown,
  quests: MockQuestPrizeSource,
  path: string,
): MockApiResult {
  const fields = bodyObject(body);
  const messages = [
    ...Object.keys(fields)
      .filter((key) => !QUEST_PRIZE_FIELDS.includes(key))
      .map((key) => `property ${key} should not exist`),
    ...idMessages("quest_id", fields.quest_id, MOCK_QUEST_ID),
    ...rankMessages(fields.rank),
    ...idMessages("user", fields.user, MOCK_MCB_ID),
    ...prizeAmountMessages(fields.expected_amount),
    ...currencyMessages(fields.expected_currency),
    ...stringMessages(
      "reason",
      fields.reason,
      ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  const questId = String(fields.quest_id);
  const rank = Number(fields.rank);
  const userId = String(fields.user);
  const amount = Number(fields.expected_amount);
  const currency =
    ADMIN_V2_QUEST_PRIZE_CURRENCIES.find(
      (code) => code === fields.expected_currency,
    ) ?? "THB";
  const quest = quests.quest(questId);
  if (!quest) return apiError(404, ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE, path);
  const end = Date.parse(quest.end_date);
  if (!Number.isFinite(end) || Date.now() <= end)
    return apiError(409, ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE, path);
  if (Date.now() < questSettlesAt(quest, end))
    return apiError(409, ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE, path);
  const holder =
    rank <= QUEST_BOARD_SIZE ? mockMyCashback[rank - 1]?._id : undefined;
  if (!holder)
    return apiError(409, ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE, path);
  if (holder !== userId)
    return apiError(409, ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE, path);
  const prize = quest.rewards.find((row) => row.rank === rank);
  const reward = prize?.reward ?? 0;
  if (reward <= 0)
    return apiError(400, ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE, path);
  if (
    reward !== amount ||
    (prize?.currency || "THB").toUpperCase() !== currency
  )
    return apiError(409, ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE, path);
  const key = `${questId}:${rank}:${userId}`;
  const answer: AdminV2QuestPrizeResponse = {
    // The id and the number the classic leaderboard shows for a paid rank.
    _id: `mock-payout-${key}`,
    conversion_id: -rank * 1000 - rank,
    offer_name: "reward_conversion_quest",
    conversion_status: "approved",
    quest_synthetic_reward: true,
    payout: amount,
    currency,
    user_id: userId,
    adv_sub3: questId,
    adv_sub5: String(rank),
  };
  if (quests.paid.has(key)) return { status: 201, body: answer };
  for (const paid of quests.paid) {
    if (paid.startsWith(`${questId}:${rank}:`))
      return apiError(409, ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE, path);
    if (paid.startsWith(`${questId}:`) && paid.endsWith(`:${userId}`))
      return apiError(409, ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE, path);
  }
  quests.paid.add(key);
  return { status: 201, body: answer };
}

/* ---------- GoGoPass admin reads ---------- */

type GoGoPassPoint = { type: "add" | "remove"; point: number };
type GoGoPassFixture = {
  userId: string;
  store: AdminV2GoGoPassStore;
  status: AdminV2GoGoPassMemberStatus;
  joinedAt: string;
  endsAt: string;
  willRenew: boolean;
  benefitKey: typeof ADMIN_V2_GOGOPASS_BENEFIT_KEY;
  /** Discounts in the benefit month that contains now. Ignored unless in the pilot. */
  currentDiscounts: readonly number[];
  /** Discounts in the month before that. Never "this month". */
  previousDiscounts: readonly number[];
  points: readonly GoGoPassPoint[];
};

/**
 * Five memberships. Dates are fixed so a frozen clock of November 2026 still
 * has u2 inside its period and u8 already ended.
 */
const GOGOPASS_MEMBERS: readonly GoGoPassFixture[] = [
  {
    userId: "u1",
    store: "app_store",
    status: "active",
    joinedAt: "2026-01-15T00:00:00.000Z",
    endsAt: "2027-01-15T00:00:00.000Z",
    willRenew: true,
    benefitKey: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
    currentDiscounts: [15.5],
    previousDiscounts: [9],
    points: [
      { type: "add", point: 40 },
      { type: "remove", point: 10 },
    ],
  },
  {
    userId: "u2",
    store: "play_store",
    status: "cancelled",
    joinedAt: "2026-03-01T00:00:00.000Z",
    endsAt: "2026-12-01T00:00:00.000Z",
    willRenew: false,
    benefitKey: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
    currentDiscounts: [20, 12.4],
    previousDiscounts: [],
    points: [{ type: "add", point: 8 }],
  },
  {
    userId: "u4",
    store: "app_store",
    status: "billing_issue",
    joinedAt: "2026-06-01T00:00:00.000Z",
    endsAt: "2027-06-01T00:00:00.000Z",
    willRenew: true,
    benefitKey: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
    currentDiscounts: [],
    previousDiscounts: [],
    points: [
      { type: "add", point: 1 },
      { type: "remove", point: 3 },
    ],
  },
  {
    userId: "u7",
    store: "play_store",
    status: "grace_period",
    joinedAt: "2026-08-01T00:00:00.000Z",
    endsAt: "2027-08-01T00:00:00.000Z",
    willRenew: true,
    benefitKey: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
    currentDiscounts: [],
    previousDiscounts: [],
    points: [],
  },
  {
    userId: "u8",
    store: "app_store",
    status: "expired",
    joinedAt: "2025-12-01T00:00:00.000Z",
    endsAt: "2026-06-01T00:00:00.000Z",
    willRenew: false,
    benefitKey: ADMIN_V2_GOGOPASS_BENEFIT_KEY,
    currentDiscounts: [20],
    previousDiscounts: [],
    points: [
      { type: "add", point: 5 },
      { type: "remove", point: 5 },
    ],
  },
];

function renewalsRecorded(): boolean {
  return process.env.GOGOPASS_BILLING_LEDGER_ENABLED === "1";
}

function isGoGoPassStatus(value: string): value is AdminV2GoGoPassMemberStatus {
  return (ADMIN_V2_GOGOPASS_MEMBER_STATUSES as readonly string[]).includes(
    value,
  );
}

function money(amount: number): AdminV2GoGoPassMoney {
  return { amount: cutMoney2(amount), currency: "THB" };
}

/** Sum already-cut THB discounts in satang, then read them back as major units. */
function waivedThb(discounts: readonly number[]): AdminV2GoGoPassMoney {
  const [total] = sumByCurrency(
    discounts.map((discount) => ({
      amount: cutMoneyToMinor(discount),
      currency: "THB",
    })),
  );
  return {
    amount: total ? fromMinorUnits(total.amount) : 0,
    currency: "THB",
  };
}

function inPilot(row: GoGoPassFixture, now: number): boolean {
  return row.status !== "expired" && Date.parse(row.endsAt) > now;
}

function memberName(userId: string): AdminV2GoGoPassMember["memberName"] {
  const user = mockUsers.find((row) => row._id === userId);
  return adminV2MemberName(user?.username);
}

/**
 * Discounts that count as this month: the current benefit window, and only
 * while the member is still in the pilot. `benefit_key` is the contract's
 * waiver key; the fixture has no other kind.
 */
function countedDiscounts(row: GoGoPassFixture, now: Date): number[] {
  if (row.benefitKey !== ADMIN_V2_GOGOPASS_BENEFIT_KEY) return [];
  if (!inPilot(row, now.getTime())) return [];
  const anchor = new Date(row.joinedAt);
  const current = adminV2GoGoPassBenefitWindow(anchor, now);
  if (!current) return [];
  const previous = adminV2GoGoPassBenefitWindow(
    anchor,
    new Date(current.start.getTime() - 1),
  );
  const placed = [
    { window: current, discounts: row.currentDiscounts },
    ...(previous
      ? [{ window: previous, discounts: row.previousDiscounts }]
      : []),
  ];
  const amounts: number[] = [];
  for (const item of placed) {
    const at = now.getTime();
    if (at >= item.window.start.getTime() && at < item.window.end.getTime())
      amounts.push(...item.discounts);
  }
  return amounts;
}

function toListMember(row: GoGoPassFixture, now: Date): AdminV2GoGoPassMember {
  const discounts = countedDiscounts(row, now);
  return {
    userId: row.userId,
    memberName: memberName(row.userId),
    joinedAt: row.joinedAt,
    store: row.store,
    status: row.status,
    freeWithdrawalsUsed: discounts.length,
  };
}

function benefits(): AdminV2GoGoPassSummaryResponse["benefits"] {
  return {
    questBoostPercent: ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT,
    freeWithdrawalsPerMonth: ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH,
    waiverCap: money(ADMIN_V2_GOGOPASS_WAIVER_CAP_THB),
  };
}

function goGoPassSummary(state: MockState | null, now: Date): MockApiResult {
  const rows = state === "empty" ? [] : GOGOPASS_MEMBERS;
  const pilot = rows.filter((row) => inPilot(row, now.getTime()));
  const discounts = pilot.flatMap((row) => countedDiscounts(row, now));
  const answer: AdminV2GoGoPassSummaryResponse = {
    entitlementId: ADMIN_V2_GOGOPASS_ENTITLEMENT_ID,
    pilotMembers: pilot.length,
    pilotCap: ADMIN_V2_GOGOPASS_PILOT_CAP,
    freeWithdrawalsUsed: discounts.length,
    feesWaived: waivedThb(discounts),
    extraQuestPoints: rows.reduce(
      (sum, row) => sum + adminV2GoGoPassNetPoints(row.points),
      0,
    ),
    benefits: benefits(),
    renewalsRecorded: renewalsRecorded(),
  };
  return ok(answer);
}

function goGoPassMembers(
  searchParams: URLSearchParams,
  state: MockState | null,
  path: string,
  now: Date,
): MockApiResult {
  const rawQuery = searchParams.get("q");
  const query = rawQuery === null ? "" : rawQuery.trim();
  const status = searchParams.get("status");
  const messages = [
    ...(query.length > ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH ||
    hasControlCharacter(query)
      ? [ADMIN_V2_GOGOPASS_QUERY_MESSAGE]
      : []),
    ...(status !== null && !isGoGoPassStatus(status)
      ? [ADMIN_V2_GOGOPASS_STATUS_MESSAGE]
      : []),
    ...intMessages(
      "page",
      searchParams.get("page"),
      1,
      ADMIN_V2_GOGOPASS_MAX_PAGE,
    ),
    ...intMessages(
      "limit",
      searchParams.get("limit"),
      1,
      ADMIN_V2_GOGOPASS_MAX_LIMIT,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  const page = Number(searchParams.get("page") ?? 1);
  const limit = Number(
    searchParams.get("limit") ?? ADMIN_V2_GOGOPASS_DEFAULT_LIMIT,
  );
  const needle = query.toLowerCase();
  const rows =
    state === "empty"
      ? []
      : GOGOPASS_MEMBERS.filter((row) => {
          if (mockAdminV2MemberDeletion(row.userId).anonymizedAt) return false;
          if (status !== null && row.status !== status) return false;
          if (!needle) return true;
          if (row.userId.toLowerCase() === needle) return true;
          const name = memberName(row.userId).displayName ?? "";
          return name.toLowerCase().includes(needle);
        })
          .map((row) => toListMember(row, now))
          .sort((a, b) => {
            const byJoined = b.joinedAt.localeCompare(a.joinedAt);
            return byJoined === 0 ? a.userId.localeCompare(b.userId) : byJoined;
          });
  const answer: AdminV2GoGoPassMembersResponse = {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(answer);
}

function goGoPassMember(
  userId: string,
  state: MockState | null,
  path: string,
  now: Date,
): MockApiResult {
  if (!isMemberId(userId)) return apiError(400, MEMBER_NOT_FOUND_MESSAGE, path);
  if (
    !mockUsers.some((user) => user._id === userId) ||
    mockAdminV2MemberDeletion(userId).anonymizedAt
  ) {
    return apiError(404, MEMBER_NOT_FOUND_MESSAGE, path);
  }
  const row =
    state === "empty"
      ? undefined
      : GOGOPASS_MEMBERS.find((member) => member.userId === userId);
  if (!row) return apiError(404, ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE, path);
  const listed = toListMember(row, now);
  const recorded = renewalsRecorded();
  const answer: AdminV2GoGoPassMemberResponse = {
    ...listed,
    renewsAt: recorded && row.willRenew ? row.endsAt : null,
    renewalsRecorded: recorded,
    feesWaived: waivedThb(countedDiscounts(row, now)),
    extraQuestPoints: adminV2GoGoPassNetPoints(row.points),
  };
  return ok(answer);
}

/* ---------- Give later (#6151 S0) ---------- */

const POINT_GRANT_STATUS_MESSAGE = `status must be one of the following values: ${ADMIN_V2_POINT_GRANTS_STATUSES.join(", ")}`;
const POINT_GRANT_ID = /^[0-9a-f]{24}$/;
const POINT_GRANT_CANCEL_FIELDS: readonly string[] = ["reason"];

function isPointGrantStatus(value: string): value is AdminV2PointGrantStatus {
  return ADMIN_V2_POINT_GRANTS_STATUSES.some((status) => status === value);
}

/** Create and approve, with the switch off: refused before the body is read, nothing written. */
function pointGrantsSwitchedOff(path: string): MockApiResult {
  return apiError(
    503,
    ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE,
    path,
    ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE,
  );
}

function listPointGrants(
  searchParams: URLSearchParams,
  path: string,
): MockApiResult {
  const status = searchParams.get("status");
  const date = searchParams.get("date");
  const messages = [
    ...(status !== null && !isPointGrantStatus(status)
      ? [POINT_GRANT_STATUS_MESSAGE]
      : []),
    ...dayMessages("date", date),
    ...intMessages(
      "page",
      searchParams.get("page"),
      1,
      ADMIN_V2_SIGN_INS_MAX_PAGE,
    ),
    ...intMessages(
      "limit",
      searchParams.get("limit"),
      1,
      ADMIN_V2_POINT_GRANTS_MAX_LIMIT,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  if (date !== null && !isCalendarDay(date))
    return apiError(400, NOT_A_DAY_MESSAGE, path);
  const page = Number(searchParams.get("page") ?? 1);
  const limit = Number(
    searchParams.get("limit") ?? ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT,
  );
  const rows = queryMockPointGrants({
    status: status !== null && isPointGrantStatus(status) ? status : null,
    date,
  });
  const answer: AdminV2PointGrantsResponse = {
    data: rows.slice((page - 1) * limit, page * limit),
    meta: {
      total: rows.length,
      page,
      limit,
      totalPages: Math.ceil(rows.length / limit),
    },
  };
  return ok(answer);
}

function cancelPointGrant(
  id: string,
  body: unknown,
  path: string,
): MockApiResult {
  const fields = bodyObject(body);
  const messages = [
    ...Object.keys(fields)
      .filter((key) => !POINT_GRANT_CANCEL_FIELDS.includes(key))
      .map((key) => `property ${key} should not exist`),
    ...stringMessages(
      "reason",
      fields.reason,
      ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH,
    ),
  ];
  if (messages.length > 0) return apiError(400, messages, path);
  const grant = POINT_GRANT_ID.test(id) ? findMockPointGrant(id) : null;
  if (!grant) return apiError(404, "Point grant not found", path);
  if (!isOpenPointGrant(grant))
    return apiError(
      409,
      `This grant is ${grant.status.replace(/_/g, " ")}, so it can no longer be cancelled.`,
      path,
      ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE,
    );
  const cancelled = cancelMockPointGrant(
    id,
    String(fields.reason).trim(),
    new Date(),
  );
  if (!cancelled) return apiError(404, "Point grant not found", path);
  const answer: AdminV2PointGrantOutcomeResponse = { grant: cancelled };
  return ok(answer);
}

/* ---------- dispatch ---------- */

type RouteKey =
  | "score-history"
  | "member-sign-ins"
  | "tier-delete"
  | "point-grant"
  | "member-deletion"
  | "quest-prize"
  | "gogopass-summary"
  | "gogopass-members"
  | "gogopass-member"
  | "point-grants-list"
  | "point-grants-ask"
  | "point-grants-approve"
  | "point-grants-cancel";

/** The mock key of a route this module owns, or null for every other route. */
function routeKey(method: string, path: string[]): RouteKey | null {
  const [root, section, id, action] = path;
  if (method === "GET" && root === "admin" && section === "gogopass") {
    if (path.length === 2) return "gogopass-summary";
    if (path.length === 3 && id === "members") return "gogopass-members";
    if (path.length === 4 && id === "members" && action)
      return "gogopass-member";
    return null;
  }
  if (root === "admin" && path.length === 4 && id && action) {
    if (section === "credit-scores" && action === "history")
      return method === "GET" ? "score-history" : null;
    if (section === "members" && action === "sign-ins")
      return method === "GET" ? "member-sign-ins" : null;
    if (section === "membership" && id === "tiers")
      return method === "DELETE" ? "tier-delete" : null;
    return null;
  }
  if (
    root === "point" &&
    section === "admin-create-point" &&
    path.length === 2
  ) {
    return method === "POST" ? "point-grant" : null;
  }
  if (root === "point" && section === "admin-point-grants") {
    if (path.length === 2) {
      if (method === "GET") return "point-grants-list";
      return method === "POST" ? "point-grants-ask" : null;
    }
    if (path.length === 4 && method === "POST") {
      if (action === "approve") return "point-grants-approve";
      if (action === "cancel") return "point-grants-cancel";
    }
    return null;
  }
  if (root === "withdraw" && path.length === 2) {
    if (section === "delete-user-data")
      return method === "POST" ? "member-deletion" : null;
    if (section === "distribute-quest-rank")
      return method === "POST" ? "quest-prize" : null;
  }
  return null;
}

/**
 * Answers the routes this module owns, or returns null so the next module
 * (and then today's handlers in mockApiCore) answers. Synchronous, like the
 * other hooks; `handleMockApiRequest` calls it after its own write check.
 */
export function tryMockAdminV2MembersQuestRequest(
  input: MockApiInput,
  quests: MockQuestPrizeSource = NO_QUESTS,
): MockApiResult | null {
  const key = routeKey(input.method.toUpperCase(), input.path);
  if (!key) return null;
  const path = apiPath(input);
  const role = input.role ?? "viewer";
  // The grant and the quest prize credit are also `@MoneyApproval()`: with the
  // switch off, the API lets the built-in Accountant through
  // (`roles.guard.ts`), so the mock does too.
  const accountantMayGrant =
    MONEY_APPROVAL_KEYS.has(key) && role === "accountant";
  if (
    WRITE_KEYS.has(key) &&
    !meetsApiRoleFloor(role, "superadmin") &&
    !accountantMayGrant
  ) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(key);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused") return apiError(403, FORBIDDEN_MESSAGE, path);
  const [, , id = "", action = ""] = input.path;
  switch (key) {
    case "score-history":
      return scoreHistory(id, input.searchParams, state, path);
    case "member-sign-ins":
      return listSignIns(id, input.searchParams, state, path);
    case "tier-delete":
      return deleteTier(action, path);
    case "point-grant":
      return grantPoints(input.body, path);
    case "member-deletion":
      return deleteMemberData(input.body, path);
    case "quest-prize":
      return creditQuestPrize(input.body, quests, path);
    case "gogopass-summary":
      return goGoPassSummary(state, new Date());
    case "gogopass-members":
      return goGoPassMembers(input.searchParams, state, path, new Date());
    case "gogopass-member":
      return goGoPassMember(action, state, path, new Date());
    case "point-grants-list":
      return listPointGrants(input.searchParams, path);
    case "point-grants-ask":
    case "point-grants-approve":
      return pointGrantsSwitchedOff(path);
    case "point-grants-cancel":
      return cancelPointGrant(id, input.body, path);
    default: {
      const unreachable: never = key;
      return unreachable;
    }
  }
}
