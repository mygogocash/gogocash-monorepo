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
 *                answers them since #5239: Super Admin only, with RolesGuard's
 *                words for every other role; the whole resolved reward; and a
 *                PATCH that takes only the keys SaveReferralProgrammeDto
 *                declares (the bonus period's four included), refuses them in
 *                the DTO's and the service's words, saves the payouts hold only
 *                on its own and never judges a hold saved alone on the stored
 *                numbers (#5255), and stores a date-only start at 00:00 and a
 *                date-only end at 23:59:59.999 Bangkok time, answered in
 *                +07:00. The frames, the table and one referral fall through to
 *                mockAdminFeatures.
 *   empty        board, plus no referrals and zero figures.
 *   error        500 on every read the page makes.
 *   no-thailand  board, plus the frames and one referral refused in the
 *                market words and an empty table, as the API answers an admin
 *                whose markets leave out Thailand.
 *   refused      board, plus every PATCH refused in RolesGuard's words, as the
 *                API answers a session whose role changed after the page
 *                loaded (#5244: the refused-save and panel-switch screenshots).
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

type ReferralProgramState =
  "board" | "empty" | "error" | "no-thailand" | "refused";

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
/** SaveReferralProgrammeDto's words for the bonus period (save-referral-programme.dto.ts, #5239). */
const PERIOD_WORDS = {
  starts:
    "bonus_period_starts_at must be a date like 2026-11-01, or null to clear it",
  ends: "bonus_period_ends_at must be a date like 2026-11-30, or null to clear it",
  conversions:
    "bonus_period_max_conversions must be a whole number of 0 or more (0 means no limit), or null",
  conversionsCeiling: "bonus_period_max_conversions cannot be more than 1000",
  cap: "bonus_period_max_cap must be an amount of 0 or more (0 means no ceiling), or null",
  capDecimals: "bonus_period_max_cap can have at most 2 decimal places",
  capNegative: "bonus_period_max_cap cannot be negative. Use 0 for no ceiling.",
  capCeiling: "bonus_period_max_cap cannot be more than 100000000",
} as const;
/** The service's words (referral-programme.service.ts; validateBonusPeriodPatch). */
const HOLD_ALONE_MESSAGE =
  "Nothing was saved. Pausing or resuming payouts must be saved on its own, without other changes. Reload the page and try again.";
const PERIOD_NOT_SAVED = "The special bonus period was not saved.";
/**
 * #3960 item 3: the optional Pause and Resume reason, as the API takes it
 * (ADMIN_V2_REFERRAL_HOLD_REASON_MAX_LENGTH and
 * ADMIN_V2_REFERRAL_HOLD_REASON_NEEDS_HOLD_MESSAGE in @gogocash/contracts,
 * copied here because this module imports nothing; the test pins them equal).
 */
export const MOCK_HOLD_REASON_MAX_LENGTH = 500;
export const MOCK_HOLD_REASON_NEEDS_HOLD_MESSAGE =
  "Nothing was saved. A reason is saved only with Pause payouts or Resume payouts.";
const PERIOD_BOTH_DATES =
  "A special bonus period needs both dates. One on its own does nothing at all.";
const PERIOD_END_BEFORE_START = "The period cannot end before it starts.";

const PERIOD_KEYS = [
  "bonus_period_starts_at",
  "bonus_period_ends_at",
  "bonus_period_max_conversions",
  "bonus_period_max_cap",
] as const;

/** Asia/Bangkok is UTC+07:00 with no daylight saving. Kept here: this module depends on nothing. */
const BANGKOK_OFFSET_MS = 7 * 60 * 60 * 1000;

/** A calendar day, or a date-time with its zone (the DTO's BONUS_PERIOD_DATE). */
const PERIOD_DATE =
  /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2}))?$/;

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
  "hold_reason",
  "bonus_period_starts_at",
  "bonus_period_ends_at",
  "bonus_period_max_conversions",
  "bonus_period_max_cap",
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

/**
 * Tests start each case from the live values, or from the live values with
 * `seed` laid over them (for numbers stored before a rule tightened, #5255).
 */
export function resetMockReferralProgram(
  seed: Partial<MockReferralReward> = {},
): void {
  reward = { ...liveReferralReward(), ...seed };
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
    exact === "no-thailand" ||
    exact === "refused"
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

/** A real calendar day in one of the two shapes the API takes (isBonusPeriodDate). */
function isPeriodDate(value: unknown): boolean {
  if (typeof value !== "string" || !PERIOD_DATE.test(value)) return false;
  const [year, month, day] = value.slice(0, 10).split("-").map(Number);
  const calendar = new Date(Date.UTC(year, month - 1, day));
  return (
    calendar.getUTCFullYear() === year &&
    calendar.getUTCMonth() === month - 1 &&
    calendar.getUTCDate() === day &&
    !Number.isNaN(new Date(value).getTime())
  );
}

/** hasAtMostDecimalPlaces(value, 2) from apps/api/src/common/admin-money-amount.ts. */
function hasAtMostTwoDecimals(value: number): boolean {
  const [coefficient, exponentRaw] = value.toString().toLowerCase().split("e");
  const fractionLength = coefficient.split(".")[1]?.length ?? 0;
  const exponent = exponentRaw === undefined ? 0 : Number(exponentRaw);
  return (
    Number.isSafeInteger(exponent) &&
    Math.max(0, fractionLength - exponent) <= 2
  );
}

/**
 * A period date as the API stores and answers it (referral-bonus-period-days.ts):
 * a date alone is the whole Bangkok day, 00:00:00.000 for a start and
 * 23:59:59.999 for an end; a date-time with its zone is that instant. Written
 * in Bangkok time, as the API answers it (2026-11-01T00:00:00.000+07:00).
 */
function periodInstant(edge: "start" | "end", value: string): string {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? Date.parse(
        `${value}T${edge === "start" ? "00:00:00.000" : "23:59:59.999"}+07:00`,
      )
    : Date.parse(value);
  return `${new Date(ms + BANGKOK_OFFSET_MS).toISOString().slice(0, -1)}+07:00`;
}

/** The DTO's refusals of the period fields, in its words. A null clears and is not judged. */
function periodFieldWords(sent: Record<string, unknown>): string[] {
  const words: string[] = [];
  const given = (key: string) => sent[key] !== undefined && sent[key] !== null;
  if (
    given("bonus_period_starts_at") &&
    !isPeriodDate(sent.bonus_period_starts_at)
  ) {
    words.push(PERIOD_WORDS.starts);
  }
  if (
    given("bonus_period_ends_at") &&
    !isPeriodDate(sent.bonus_period_ends_at)
  ) {
    words.push(PERIOD_WORDS.ends);
  }
  const conversions = sent.bonus_period_max_conversions;
  if (given("bonus_period_max_conversions")) {
    if (
      typeof conversions !== "number" ||
      !Number.isInteger(conversions) ||
      conversions < 0
    ) {
      words.push(PERIOD_WORDS.conversions);
    } else if (conversions > 1000) {
      words.push(PERIOD_WORDS.conversionsCeiling);
    }
  }
  const cap = sent.bonus_period_max_cap;
  if (given("bonus_period_max_cap")) {
    if (typeof cap !== "number" || !Number.isFinite(cap)) {
      words.push(PERIOD_WORDS.cap);
    } else {
      if (!hasAtMostTwoDecimals(cap)) words.push(PERIOD_WORDS.capDecimals);
      if (cap < 0) words.push(PERIOD_WORDS.capNegative);
      if (cap > 100000000) words.push(PERIOD_WORDS.capCeiling);
    }
  }
  return words;
}

/** validateBonusPeriodPatch on the record the save would leave: both dates or none, the end not before the start. */
function periodRule(next: MockReferralReward): string | null {
  const from =
    next.bonus_period_starts_at === null
      ? null
      : Date.parse(next.bonus_period_starts_at);
  const to =
    next.bonus_period_ends_at === null
      ? null
      : Date.parse(next.bonus_period_ends_at);
  if ((from === null) !== (to === null)) return PERIOD_BOTH_DATES;
  if (from !== null && to !== null && to < from) return PERIOD_END_BEFORE_START;
  return null;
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
  // The pipe judges the period fields with the others, in one answer (#5239).
  wrongType.push(...periodFieldWords(sent));
  // #3960: the reason's @IsString and @MaxLength words (type words only for a non-string).
  const reason = sent.hold_reason;
  if (reason !== undefined && reason !== null) {
    if (typeof reason !== "string") {
      wrongType.push("hold_reason must be a string");
    } else if (reason.length > MOCK_HOLD_REASON_MAX_LENGTH) {
      wrongType.push(
        `hold_reason must be shorter than or equal to ${MOCK_HOLD_REASON_MAX_LENGTH} characters`,
      );
    }
  }
  if (wrongType.length > 0) {
    return envelope(400, wrongType.join(", "), PROGRAMME);
  }
  // The service refuses the payouts hold sent with anything but its reason (#5239, #3960).
  if (
    typeof sent.referral_bonus_paused === "boolean" &&
    Object.keys(sent).some(
      (key) =>
        key !== "referral_bonus_paused" &&
        key !== "hold_reason" &&
        sent[key] !== undefined,
    )
  ) {
    return envelope(400, HOLD_ALONE_MESSAGE, PROGRAMME);
  }
  // A reason belongs to a Pause or a Resume (#3960). It is saved to Platform
  // activity only, so the programme answer never carries it.
  if (
    typeof sent.hold_reason === "string" &&
    typeof sent.referral_bonus_paused !== "boolean"
  ) {
    return envelope(400, MOCK_HOLD_REASON_NEEDS_HOLD_MESSAGE, PROGRAMME);
  }
  // Past that rule, a boolean hold is a hold saved alone: it is not judged on
  // the stored numbers (#5255). The mock stores no wording to judge.
  const holdOnly = typeof sent.referral_bonus_paused === "boolean";
  const next: MockReferralReward = { ...reward };
  for (const key of NUMBER_KEYS) {
    const value = sent[key];
    if (typeof value === "number" && Number.isFinite(value)) next[key] = value;
  }
  for (const key of SWITCH_KEYS) {
    const value = sent[key];
    if (typeof value === "boolean") next[key] = value;
  }
  if (!holdOnly && !rewardValid(next))
    return envelope(400, REWARD_REFUSED_MESSAGE, PROGRAMME);
  // The period: a null clears; a day is stored as the whole Bangkok day.
  for (const key of PERIOD_KEYS) {
    const value = sent[key];
    if (value === undefined) continue;
    if (key === "bonus_period_starts_at" || key === "bonus_period_ends_at") {
      next[key] =
        value === null
          ? null
          : periodInstant(
              key === "bonus_period_starts_at" ? "start" : "end",
              String(value),
            );
    } else {
      next[key] = typeof value === "number" ? value : null;
    }
  }
  // Judged only when this save carries a period field, so a Pause never is (#5239).
  if (PERIOD_KEYS.some((key) => sent[key] !== undefined)) {
    const refusal = periodRule(next);
    if (refusal) {
      return envelope(400, `${PERIOD_NOT_SAVED} ${refusal}`, PROGRAMME);
    }
  }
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
    // refused: the session's role changed after the page loaded (#5244 screenshots).
    if (state === "refused" && method === "PATCH")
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
