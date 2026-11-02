/**
 * Admin mock for Referral program, redesign page 44 (#4233). Fixture-only;
 * the real API never reaches this module.
 *
 * Switch only. It answers when NEXT_PUBLIC_ADMIN_V2_MOCK names
 * `referral-program` (or `*` for empty and error); otherwise it returns null,
 * and mockApiCore and mockAdminFeatures answer the classic page as today.
 *
 * States for `referral-program`:
 *   board        GET and PATCH /point/admin-referral-programme as the API
 *                answers them: Super Admin only, with RolesGuard's words for
 *                every other role; the whole resolved reward; and a PATCH that
 *                takes only the keys SaveReferralProgrammeDto declares,
 *                because the global pipe refuses any other key (the bonus
 *                period's four included). The frames, the table and one
 *                referral fall through to mockAdminFeatures.
 *   empty        board, plus no referrals and zero figures.
 *   error        500 on every read the page makes.
 *   no-thailand  board, plus the frames and one referral refused in the
 *                market words and an empty table, as the API answers an admin
 *                whose markets leave out Thailand.
 * "*" applies empty and error; an exact key wins over "*". Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="referral-program:board" npm run dev
 *
 * PATCHes are kept in this process (restart the dev server to start again).
 */
// Imports nothing: mockApiCore loads this module, and every lib/api module
// loads the axios client, which loads mockApiCore (no-circular-deps.test.ts).

type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};

type MockApiResult = { status: number; body: unknown };

type ReferralProgramState = "board" | "empty" | "error" | "no-thailand";

const KEY = "referral-program";
const PROGRAMME = "point/admin-referral-programme";
const INSIGHTS = "admin/referral-insights";
const LIST = "admin/referrals";
const RECEIPT = /^admin\/referrals\/[^/]+\/receipt$/;

/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
/** assertInScope's words (apps/api/src/admin/scope/admin-geo-scope.ts; also ADMIN_V2_OUT_OF_SCOPE_MESSAGE). */
const OUT_OF_SCOPE_MESSAGE = "This record is outside your assigned markets.";
/** The service's words for a rule out of range (referral-programme.service.ts). */
const REWARD_REFUSED_MESSAGE = "The inviter reward was not saved.";

/** Every key SaveReferralProgrammeDto declares; the global pipe refuses any other. */
const DTO_KEYS = new Set([
  "cash_tag_en",
  "cash_tag_th",
  "cash_lead_en",
  "cash_lead_th",
  "cash_body_en",
  "cash_body_th",
  "cash_fine_en",
  "cash_fine_th",
  "inviter_reward_percent",
  "inviter_max_cap",
  "inviter_max_conversions",
  "friend_purchase_window_days",
  "referral_bonus_enabled",
  "referral_bonus_paused",
]);

const NUMBER_KEYS = [
  "inviter_reward_percent",
  "inviter_max_cap",
  "inviter_max_conversions",
  "friend_purchase_window_days",
] as const;

const SWITCH_KEYS = [
  "referral_bonus_enabled",
  "referral_bonus_paused",
] as const;

/** The reward as getForAdmin sends it (InviterRewardSettings, referral-reward-settings.ts). */
export type MockReferralReward = {
  inviter_reward_percent: number;
  inviter_max_cap: number;
  inviter_max_conversions: number;
  friend_purchase_window_days: number;
  referral_bonus_enabled: boolean;
  referral_bonus_paused: boolean;
  inviter_bonus_started_at: string | null;
  bonus_period_starts_at: string | null;
  bonus_period_ends_at: string | null;
  bonus_period_max_conversions: number | null;
  bonus_period_max_cap: number | null;
};

/**
 * The live admin as it read on 27 Oct 2026 (#4233): 10%, no cap, the first
 * 10 approved conversions, a 90-day window, the bonus for new sign-ups off,
 * payouts running, paying since 22/09/2026 21:27 Bangkok, no bonus period.
 */
export function liveReferralReward(): MockReferralReward {
  return {
    inviter_reward_percent: 10,
    inviter_max_cap: 0,
    inviter_max_conversions: 10,
    friend_purchase_window_days: 90,
    referral_bonus_enabled: false,
    referral_bonus_paused: false,
    inviter_bonus_started_at: "2026-09-22T14:27:00.000Z",
    bonus_period_starts_at: null,
    bonus_period_ends_at: null,
    bonus_period_max_conversions: null,
    bonus_period_max_cap: null,
  };
}

let reward: MockReferralReward = liveReferralReward();

/** Tests start each case from the live values. */
export function resetMockReferralProgram(): void {
  reward = liveReferralReward();
}

function stateFor(): ReferralProgramState | null {
  const states = new Map<string, string>();
  for (const pair of (process.env.NEXT_PUBLIC_ADMIN_V2_MOCK ?? "").split(",")) {
    const [name = "", state = ""] = pair.split(":").map((part) => part.trim());
    if (name) states.set(name, state);
  }
  const exact = states.get(KEY);
  if (
    exact === "board" ||
    exact === "empty" ||
    exact === "error" ||
    exact === "no-thailand"
  ) {
    return exact;
  }
  const any = states.get("*");
  if (any === "empty" || any === "error") return any;
  return null;
}

/** The API's error envelope (SanitisedExceptionFilter): one message, no reasons. */
function envelope(
  statusCode: number,
  message: string,
  path: string,
): MockApiResult {
  return {
    status: statusCode,
    body: {
      statusCode,
      message,
      timestamp: new Date().toISOString(),
      path: `/${path}`,
    },
  };
}

function programmeBody() {
  return {
    referral_bonus_percent: reward.inviter_reward_percent,
    copy: {},
    reward: { ...reward },
    errors: [],
  };
}

/** validateInviterRewardSettings, on the record the save would leave. */
function rewardValid(next: MockReferralReward): boolean {
  return (
    next.inviter_reward_percent > 0 &&
    next.inviter_reward_percent <= 100 &&
    next.inviter_max_cap >= 0 &&
    Number.isInteger(next.inviter_max_conversions) &&
    next.inviter_max_conversions >= 1 &&
    Number.isInteger(next.friend_purchase_window_days) &&
    next.friend_purchase_window_days >= 1
  );
}

function saveProgramme(body: unknown): MockApiResult {
  const sent =
    body !== null && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const unknownKeys = Object.keys(sent).filter((key) => !DTO_KEYS.has(key));
  if (unknownKeys.length > 0) {
    return envelope(
      400,
      unknownKeys.map((key) => `property ${key} should not exist`).join(", "),
      PROGRAMME,
    );
  }
  // The pipe refuses a present key of the wrong type (@IsNumber, @IsBoolean). A null is
  // skipped (@IsOptional). The pipe also adds each number key's @Min words (and the
  // share's @Max words); this answer shows the type words only.
  const wrongType: string[] = [];
  for (const key of NUMBER_KEYS) {
    const value = sent[key];
    if (value !== undefined && value !== null && typeof value !== "number") {
      wrongType.push(
        `${key} must be a number conforming to the specified constraints`,
      );
    }
  }
  for (const key of SWITCH_KEYS) {
    const value = sent[key];
    if (value !== undefined && value !== null && typeof value !== "boolean") {
      wrongType.push(`${key} must be a boolean value`);
    }
  }
  if (wrongType.length > 0) {
    return envelope(400, wrongType.join(", "), PROGRAMME);
  }
  const next: MockReferralReward = { ...reward };
  for (const key of NUMBER_KEYS) {
    const value = sent[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = value;
  }
  for (const key of SWITCH_KEYS) {
    const value = sent[key];
    if (typeof value === "boolean") next[key] = value;
  }
  if (!rewardValid(next))
    return envelope(400, REWARD_REFUSED_MESSAGE, PROGRAMME);
  reward = next;
  return { status: 200, body: programmeBody() };
}

function emptyList(searchParams: URLSearchParams) {
  const limit = Math.min(
    100,
    Math.max(1, Number(searchParams.get("limit")) || 20),
  );
  return {
    data: [],
    meta: {
      total: 0,
      page: 1,
      limit,
      totalPages: 0,
      max_conversions: reward.inviter_max_conversions,
    },
  };
}

function emptyInsights(searchParams: URLSearchParams) {
  return {
    range: searchParams.get("range") || "30d",
    currency: "THB",
    inviters: 0,
    friends_joined: 0,
    friends_shopped: 0,
    join_to_shop_percent: null,
    bonus_paid: 0,
  };
}

function isSuperAdmin(role: string | undefined): boolean {
  return role === "super_admin" || role === "superadmin";
}

/** Answers the programme and the page's reads in the drawn states; null for every other request. */
export function tryMockReferralProgramRequest(
  input: MockApiInput,
): MockApiResult | null {
  const method = input.method.toUpperCase();
  const joined = input.path.join("/");
  const programme =
    joined === PROGRAMME && (method === "GET" || method === "PATCH");
  const read =
    method === "GET" &&
    (joined === INSIGHTS || joined === LIST || RECEIPT.test(joined));
  if (!programme && !read) return null;
  const state = stateFor();
  if (state === null) return null;
  if (state === "error" && method === "GET") {
    return envelope(500, "Internal server error", joined);
  }
  if (programme) {
    if (!isSuperAdmin(input.role))
      return envelope(403, FORBIDDEN_MESSAGE, PROGRAMME);
    return method === "GET"
      ? { status: 200, body: programmeBody() }
      : saveProgramme(input.body);
  }
  if (state === "no-thailand") {
    if (joined === LIST)
      return { status: 200, body: emptyList(input.searchParams) };
    return envelope(403, OUT_OF_SCOPE_MESSAGE, joined);
  }
  if (state === "empty" && joined === LIST) {
    return { status: 200, body: emptyList(input.searchParams) };
  }
  if (state === "empty" && joined === INSIGHTS) {
    return { status: 200, body: emptyInsights(input.searchParams) };
  }
  // board, and empty's receipt: mockAdminFeatures answers as it does today.
  return null;
}
