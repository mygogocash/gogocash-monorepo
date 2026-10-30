/**
 * Admin redesign v2, Phase 5 contracts (#4379): the requests and responses
 * the Members and Quest pages read and write, agreed before the server work
 * so the pages build against the admin mock
 * (`apps/admin/src/lib/mockAdminV2MembersQuest.ts`) while the API implements
 * the same types.
 *
 * Slice 1:
 * - BE-25 (#3480): a member's credit score by month (page 3, board 3A).
 * - BE-25 (#3478): a member's sign-ins (page 3, board 7A).
 * - BE-22 (#4367): a membership tier delete is refused while members are on
 *   it (page 26, board 1D).
 * - BE-13 (#4246): the points grant as the API takes and answers it today
 *   (page 63, Give now).
 *
 * Held, not typed here: BE-13's "Give later" date and the status the system
 * sets (until #4246 agrees the grants list and its switch), and BE-09 merge
 * (D9, #4348). BE-10, BE-33 and BE-34 come in later slices of #4379.
 *
 * Field case follows the API module a route lives in (points and membership
 * answer in snake_case); brand-new shapes use camelCase. Erasable TypeScript
 * only: the API loads this file at Node runtime.
 */

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", ". `path` is the
 * request path with each query value redacted. The filter passes a `code`
 * only from its allowlist, and no refusal below needs one: the page shows
 * `message` as it is. A 5xx or a network failure is the drawn "Could not
 * load" or "Could not save" state.
 * - 400 validation: the ValidationPipe's messages (per field, the last
 *   decorator first); a route's own check answers its own message.
 * - 403 refused (role or country scope), 404, 409: the same envelope.
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2MembersQuestErrorBody {
  statusCode: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp: string;
  /** The request path, query values redacted, stamped by the API's filter. */
  path: string;
}

/* ---------- BE-25 (#3480): credit score history (page 3, board 3A) ---------- */

/**
 * NEW route beside `GET /admin/credit-scores/:userId/audit`, with its guards:
 * `viewer`; 400 "The user id you provided is not valid."; 404 "User <userId>
 * not found"; 403 "This record is outside your assigned markets." for a
 * member outside the admin's countries. It reads `creditscoreaudits` (the
 * last row before the range and the rows in it; score, tier and `createdAt`
 * only) and writes nothing.
 */
export function adminV2ScoreHistoryPath(userId: string): string {
  return `/admin/credit-scores/${encodeURIComponent(userId)}/history`;
}

/** The most months one answer covers. */
export const ADMIN_V2_SCORE_HISTORY_MAX_MONTHS = 120;
export const ADMIN_V2_SCORE_HISTORY_MONTH_MESSAGE =
  "Months must be real months written YYYY-MM.";
export const ADMIN_V2_SCORE_HISTORY_ORDER_MESSAGE =
  "The start month is after the end month.";
export const ADMIN_V2_SCORE_HISTORY_RANGE_MESSAGE =
  "Ask for 120 months or fewer.";

/**
 * Asia/Bangkok calendar months, written YYYY-MM; both optional. After the
 * user id and the member lookup, in order:
 * 1. A sent value that is not a real month: 400 with the MONTH message, once.
 * 2. `from` defaults to the month the account opened ("All time" leaves it
 *    out); `to` to the current month.
 * 3. `from` after `to`: 400 ORDER. More than 120 months: 400 RANGE.
 * 4. `from` moves up to the opening month and `to` back to the current
 *    month; when `from` is then after `to`, `points` is empty.
 */
export interface AdminV2ScoreHistoryQuery {
  from?: string;
  to?: string;
}

export interface AdminV2ScoreHistoryPoint {
  /** YYYY-MM, Bangkok. */
  month: string;
  /**
   * The score at the end of the month: `new_score` of the last audit row
   * before the next month starts; before the first row, that row's
   * `previous_score`; with no rows, the stored `credit_score` (0 when unset).
   */
  score: number;
  /**
   * The tier from the same source as `score`, case as stored ("Bronze",
   * "Silver", "Gold", "Platinum", or "none").
   */
  tier: string;
  /** True when an audit row landed in this month; false when carried. */
  recorded: boolean;
}

/** `GET /admin/credit-scores/:userId/history`. */
export interface AdminV2ScoreHistoryResponse {
  userId: string;
  /** The answered range, after step 4. */
  from: string;
  to: string;
  /** The Bangkok month of the account's `createdAt`. */
  accountOpenedMonth: string;
  /** One point per month from `from` to `to`, oldest first. */
  points: AdminV2ScoreHistoryPoint[];
}

/* ---------- BE-25 (#3478): a member's sign-ins (page 3, board 7A) ---------- */

/**
 * NEW route beside the member page's reads (`GET /admin/members/:userId/
 * activity` and `/billing`), with their rules: `viewer`; the same member
 * lookup (an id that is not 24 hex characters is 400 "User not found", an
 * unknown member 404 "User not found", an unlinked MyCashback id an empty
 * page); the admin's country scope; and every read written to the admin
 * access log as `ADMIN_V2_SIGN_INS_READ_ACTION` (entity `user`, the member's
 * id, the page numbers; never the `ip` text). Rows exist only while the API
 * records sign-ins (`MEMBER_SIGN_IN_LOG_ENABLED`, #3478) and for 90 days.
 * The stored user agent is never sent.
 */
export function adminV2MemberSignInsPath(userId: string): string {
  return `/admin/members/${encodeURIComponent(userId)}/sign-ins`;
}

export const ADMIN_V2_SIGN_INS_READ_ACTION = "member.sign_ins_viewed";
export const ADMIN_V2_SIGN_INS_DEFAULT_LIMIT = 20;
export const ADMIN_V2_SIGN_INS_MAX_LIMIT = 100;
export const ADMIN_V2_SIGN_INS_MAX_PAGE = 1000;
/** An `ip` filter that is not 1 to 45 of 0-9, a-f, A-F, "." and ":". */
export const ADMIN_V2_SIGN_INS_IP_MESSAGE =
  "Search by an IP address or its start, for example 203.0.113.";

export const ADMIN_V2_SIGN_IN_ACTIONS = ["sign_in", "register"] as const;
export type AdminV2SignInAction = (typeof ADMIN_V2_SIGN_IN_ACTIONS)[number];

/** The sign-in routes, as the API names them to `notifyNewSignIn`. */
export const ADMIN_V2_SIGN_IN_METHODS = [
  "firebase",
  "line",
  "minipay",
  "telegram",
  "telegram_miniapp",
] as const;
export type AdminV2SignInMethod = (typeof ADMIN_V2_SIGN_IN_METHODS)[number];

/**
 * The activity read's rules and words. `from` and `to`: Bangkok calendar days
 * YYYY-MM-DD, both included; a value not shaped like that is the pipe's 400
 * "from must match /^\d{4}-\d{2}-\d{2}$/ regular expression" (or `to`), a
 * shaped value that is not a real day 400 "Dates must be real calendar days
 * written YYYY-MM-DD.", and `from` after `to` 400 "The start date is after
 * the end date." `ip`: the stored IP equals it or starts with it, compared
 * without case. `page` 1 to 1000 (default 1), `limit` 1 to 100 (default 20),
 * with the pipe's words ("limit must not be greater than 100"). The query
 * checks run before the member lookup.
 */
export interface AdminV2MemberSignInsQuery {
  from?: string;
  to?: string;
  ip?: string;
  page?: number;
  limit?: number;
}

export interface AdminV2MemberSignIn {
  /** When it happened (ISO 8601, UTC); the page shows Bangkok time. */
  at: string;
  action: AdminV2SignInAction;
  authMethod: AdminV2SignInMethod;
  /** The client IP the API saw. */
  ip: string;
  /** False when the edge secret did not prove the IP; the page says "unverified". */
  ipTrusted: boolean;
  /** As the app reported it ("ios", "android", "web"); null when it did not. */
  platform: string | null;
  appVersion: string | null;
}

export interface AdminV2MemberSignInsMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** `GET /admin/members/:userId/sign-ins`, newest first. */
export interface AdminV2MemberSignInsResponse {
  data: AdminV2MemberSignIn[];
  meta: AdminV2MemberSignInsMeta;
}

/* ---------- BE-22 (#4367): delete a membership tier (page 26, board 1D) ---------- */

/**
 * Today's route, `superadmin` (the controller's class guard). Today: 400 "The
 * tier id you provided is not valid.", 404 "Tier <id> not found", 200
 * `{ deleted: true }`. NEW, after the 404 and before the delete: 409 with
 * `adminV2MembershipTierInUseMessage(n)` while n memberships with this
 * `tier_id` have `status` "active" (GoGoPass rows included); and one
 * Platform activity event for a delete that happens.
 */
export function adminV2MembershipTierPath(tierId: string): string {
  return `/admin/membership/tiers/${encodeURIComponent(tierId)}`;
}

/** The 409's words; the page shows them as they are. */
export function adminV2MembershipTierInUseMessage(members: number): string {
  return members === 1
    ? "1 member is on this tier. Move them to another tier before you delete it."
    : `${members} members are on this tier. Move them to another tier before you delete it.`;
}

export interface AdminV2MembershipTierDeleteResponse {
  deleted: true;
}

/* ---------- BE-13 (#4246): the points grant (page 63, Give now) ---------- */

/**
 * Today's route, as it is: `superadmin` with `@MoneyApproval()`. A Super Admin
 * or the Accountant may grant: the Accountant passes through `withdraw:approve`
 * while `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY` is unset. With that variable set to
 * `1`, only holders of `withdraw:approve` may, and a Super Admin gets 403 with
 * the money-approval words. Head office only (a country-scoped admin gets 403),
 * 201 on success. Optional header
 * `Idempotency-Key`: 1 to 128 of A-Z a-z 0-9 . _ : - (anything else is 400
 * "The Idempotency-Key header you provided is not valid."). Without it the
 * grant is keyed by its effect (member, point name, amount) and the same
 * grant again is 409 `ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE`; with it, the
 * same key replays the first grant with `duplicate: true`. The ledger row and
 * its Platform activity event (`point.admin_granted`) commit together.
 *
 * Held, not in these types: "Give later" (a date and time) and the status the
 * system sets ("Could not give"). The API grants at once and keeps no status;
 * a later grant needs a list the page reads, failure rules and a switch,
 * which #4246 has not agreed.
 */
export const ADMIN_V2_POINT_GRANT_PATH = "/point/admin-create-point";
export const ADMIN_V2_POINT_GRANT_MAX_POINTS = 10_000_000;
export const ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH = 120;
export const ADMIN_V2_POINT_GRANT_RECIPIENT_MAX_LENGTH = 320;
export const ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE =
  "Those points were already granted to that member. Granting again would credit them twice. Send a distinct Idempotency-Key, or change the point name, if a second grant is intended.";
export const ADMIN_V2_POINT_GRANT_AMBIGUOUS_MESSAGE =
  "That contact matches more than one member, so the recipient is ambiguous. Grant by member id instead.";
export const ADMIN_V2_POINT_GRANT_NO_MEMBER_MESSAGE =
  "That member does not exist.";
export const ADMIN_V2_POINT_GRANT_RECIPIENT_MESSAGE =
  "user must be a member id, a valid email address, or a full Thai mobile number.";
export const ADMIN_V2_POINT_GRANT_CONTROL_MESSAGE =
  "point_name must not contain control characters.";

/** `POST /point/admin-create-point` body (today). Any other key is a 400. */
export interface AdminV2PointGrantRequest {
  /** Trimmed, 1 to 120 characters, no control characters; stored as `admin_grant:<point_name>`. */
  point_name: string;
  /** Whole points, 1 to 10,000,000; a point has no minor unit. */
  point_amount: number;
  /**
   * A 24-hex member id; an email (compared without case); or a phone number,
   * + and 8 to 15 digits, or 0 and 9 digits read as +66 (spaces, dashes and
   * brackets ignored). It must match exactly one member.
   */
  user: string;
}

/** `POST /point/admin-create-point` answer (today), 201. */
export interface AdminV2PointGrantResponse {
  /** The ledger row's id. */
  point_id: string;
  /** The label as sent, trimmed. */
  point_name: string;
  point: number;
  /** The member who received the points. */
  user_id: string;
  /** True only when an Idempotency-Key replayed an earlier grant. */
  duplicate: boolean;
}
