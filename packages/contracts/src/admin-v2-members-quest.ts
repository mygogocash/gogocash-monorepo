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
 *   it, or while RevenueCat maps it (OD1) (page 26, board 1D).
 * - BE-13 (#4246): the points grant as the API takes and answers it today
 *   (page 63, Give now).
 *
 * Slice 2:
 * - BE-34 (#4066): delete a member's personal data as the API does it today,
 *   and the member summary's deletion fields (page 3, board 9A).
 * - BE-33 (#4368): credit a quest prize to the wallet, with the reason the
 *   API keeps on the Platform activity event (page 61, board 1C).
 *
 * Slice 3:
 * - BE-10 (#4209): GoGoPass admin reads for page 28 (#4214). Read only.
 *   Whether GoGoPass is switched on stays `GET /admin/feature-status` key
 *   `gogopass` (#4362). This slice does not type that switch again.
 *
 * Held, not typed here: BE-13's "Give later" (#4246) and BE-09 merge. Slice
 * 4 of #4379.
 *
 * Field case follows the API module a route lives in (points and membership
 * answer in snake_case); brand-new shapes use camelCase. Erasable TypeScript
 * only: the API loads this file at Node runtime.
 */
import type { AdminV2MemberName } from "./admin-v2-shared.ts";

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", ". `path` is the
 * request path with each query value redacted. The filter passes a `code`
 * only from its allowlist; a route below that sends one says so (the points
 * grant's member refusals, the tier delete's RevenueCat refusal). The page
 * shows `message` as it is. A 5xx or a network failure is the drawn "Could
 * not load" or "Could not save" state.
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
 * Platform activity event for a delete that happens. A refused delete writes
 * nothing, so it records no event.
 *
 * OD1 (founder, 3 Nov 2026, answer A), after the 404 and before the member
 * count: 409 `ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE` with
 * `ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE` while RevenueCat maps the
 * tier, even when no member is on it. RevenueCat maps one tier: the one the
 * API's `REVENUECAT_GOGOPASS_TIER_ID` names, whether or not
 * `REVENUECAT_ENTITLEMENTS_ENABLED` is on. Every product in
 * `REVENUECAT_GOGOPASS_PRODUCT_IDS` and the entitlement land on that tier,
 * and the API keeps no offering map. Each GoGoPass purchase and renewal sync
 * puts the member on that tier and answers 503 without it. Because the check
 * comes first, the mapped tier answers this refusal even with members on it
 * (an admin cannot move a GoGoPass member).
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

/** OD1's 409 code, on the API's client allowlist (`feature-error-codes.ts`). */
export const ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE =
  "MEMBERSHIP_TIER_REVENUECAT_MAPPED";
/** OD1's 409 words; the page shows them as they are. */
export const ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_MESSAGE =
  "The billing provider puts every GoGoPass purchase and renewal on this tier, so it cannot be deleted, even with no member on it.";
/**
 * #5535: the tier save's 409 words when a save would turn that tier Off. It
 * carries the same code; the page shows the words as they are.
 */
export const ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_OFF_MESSAGE =
  "The billing provider puts every GoGoPass purchase and renewal on this tier, so it cannot be turned off: every GoGoPass member would lose their benefits.";

export interface AdminV2MembershipTierDeleteResponse {
  deleted: true;
}

/**
 * The tier delete's error body: the shared envelope, plus `code` on OD1's 409
 * only. The members 409 carries no code. The tier save's 409 for turning that
 * tier Off (#5535) has the same shape and code.
 */
export interface AdminV2MembershipTierDeleteErrorBody {
  statusCode: number;
  message: string;
  code?: typeof ADMIN_V2_MEMBERSHIP_TIER_REVENUECAT_CODE;
  timestamp: string;
  path: string;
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
 * A frozen wallet is 403 `MEMBER_WALLET_FROZEN`, and an anonymized account or
 * one scheduled for deletion is 403 `MEMBER_ACCOUNT_CLOSED`; both write
 * nothing (#5124). A disabled account is 403
 * `ADMIN_V2_POINT_GRANT_DISABLED_CODE` with
 * `ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE`, and writes nothing (#5325,
 * founder, 2 Nov 2026): a disabled member cannot sign in, so the points would
 * be stranded. The member checks run in the order missing, closed, disabled,
 * frozen, so an anonymized account (anonymizing also disables it) is still
 * `MEMBER_ACCOUNT_CLOSED`. A retry with the same Idempotency-Key of a grant
 * that landed before the refusal still replays it.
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
/** #5325: on the API's client allowlist (`feature-error-codes.ts`). */
export const ADMIN_V2_POINT_GRANT_DISABLED_CODE = "MEMBER_ACCOUNT_DISABLED";
export const ADMIN_V2_POINT_GRANT_DISABLED_MESSAGE =
  "This member's account is disabled, so they cannot sign in. No points were given.";
/**
 * #4970 S2 (BE-13): the switch for giving points later or after approval.
 * Unset or anything but the literal `1`: both routes answer 503
 * `ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE` with this message and nothing is
 * stored. "Give now" does not read it.
 */
export const ADMIN_V2_POINT_GRANT_SCHEDULE_SWITCH =
  "ADMIN_POINT_GRANT_SCHEDULE_ENABLED";
export const ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_CODE =
  "POINT_GRANT_SCHEDULE_DISABLED";
export const ADMIN_V2_POINT_GRANT_SCHEDULE_OFF_MESSAGE =
  "Giving points later or after approval is switched off. Nothing was given.";

/**
 * This route's error body: the shared envelope, plus `code` on the member
 * refusals the API's filter allowlists (403 `MEMBER_ACCOUNT_CLOSED`,
 * `MEMBER_ACCOUNT_DISABLED` and `MEMBER_WALLET_FROZEN`, 409
 * `MEMBER_ACCOUNT_MERGED`). The page shows the message as written.
 */
export interface AdminV2PointGrantErrorBody {
  statusCode: number;
  message: string;
  code?:
    | "MEMBER_ACCOUNT_CLOSED"
    | typeof ADMIN_V2_POINT_GRANT_DISABLED_CODE
    | "MEMBER_WALLET_FROZEN"
    | "MEMBER_ACCOUNT_MERGED";
  timestamp: string;
  path: string;
}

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

/* ---------- BE-34 (#4066): delete personal data (page 3, board 9A) ---------- */

/**
 * Today's route, as it is (`withdraw.controller.ts`,
 * `AdminMemberErasureService`). `superadmin` only: an admin, an editor, a
 * viewer and the Accountant get 403. Body `{ userId }`: anything but 24 hex
 * characters is the pipe's 400 "userId must be a mongodb id", and any other
 * key 400 "property <key> should not exist". Then 404 "User not found", then
 * 403 "This record is outside your assigned markets." for a member outside
 * the admin's countries. 201 on success.
 *
 * It starts the member's own account deletion: the member keeps every field
 * for `ADMIN_V2_MEMBER_DELETION_GRACE_DAYS` days and may still sign in and
 * cancel; then the nightly purge anonymizes the account and keeps its money
 * records. Only a member with no deletion request moves, so asking again
 * never moves the date: `already_scheduled` and `already_deleted` wrote
 * nothing. The request and its Platform activity event
 * (`user.erasure_scheduled`) commit together. 409
 * `ADMIN_V2_MEMBER_DELETION_CHANGED_MESSAGE` when the member's own request
 * landed between the read and the write.
 */
export const ADMIN_V2_MEMBER_DELETION_PATH = "/withdraw/delete-user-data";
/** The days before the purge (`ACCOUNT_DELETION_GRACE_DAYS`). */
export const ADMIN_V2_MEMBER_DELETION_GRACE_DAYS = 30;
export const ADMIN_V2_MEMBER_DELETION_CHANGED_MESSAGE =
  "This member's deletion changed while you were saving. Refresh and try again.";
export const ADMIN_V2_MEMBER_DELETION_STATUSES = [
  "scheduled",
  "already_scheduled",
  "already_deleted",
] as const;
export type AdminV2MemberDeletionStatus =
  (typeof ADMIN_V2_MEMBER_DELETION_STATUSES)[number];

/** `POST /withdraw/delete-user-data` body. Any other key is a 400. */
export interface AdminV2MemberDeletionRequest {
  /** The member's id, 24 hex characters. */
  userId: string;
}

/** `POST /withdraw/delete-user-data` answer, 201. */
export interface AdminV2MemberDeletionResponse {
  /** Only `scheduled` started a deletion; the other two wrote nothing. */
  status: AdminV2MemberDeletionStatus;
  /** When the nightly purge anonymizes the account (ISO 8601), or null. */
  deletionScheduledFor: string | null;
  /** When the purge anonymized it (ISO 8601); null until then. */
  anonymizedAt: string | null;
  /**
   * #4336 (founder answer 3 B): the closed accounts merged into this one,
   * straight or along a chain, that are erased with it (after it; their money
   * records stay). A deletion this call started schedules them on the same
   * dates. Empty when there are none and for an account already deleted.
   * Deleting a closed account never schedules the account it was merged into.
   */
  mergedAccountIds: string[];
}

/**
 * The deletion fields of the member summary: `user` in
 * `POST /withdraw/list-check-admin/:userId` (`buildWithdrawUserSummary`).
 * The API always sends all three, null when there is none. Read the state
 * from them, never from a name (the API sends no `fullName`):
 * - none: all three null;
 * - scheduled: both dates; the member keeps every other field;
 * - anonymized: all three (the purge keeps both dates). The summary then
 *   leaves out the email, mobile, username, wallet, postal address, city,
 *   zip code, birth date, gender and legacy MyCashback email (the purge
 *   removed them); `creditScore` is 0, `phoneVerified` and
 *   `hasLinkedMyCashback` are false, `withdrawMethods` (the saved payout
 *   accounts) is empty, and `updatedAt` is the purge. `country`,
 *   `createdAt` and `emailVerified` stay, and so do the withdrawals and
 *   conversions.
 */
export interface AdminV2MemberDeletionState {
  /** When the deletion was asked for (ISO 8601), or null. */
  deletionRequestedAt: string | null;
  deletionScheduledFor: string | null;
  anonymizedAt: string | null;
}

/* ---------- BE-33 (#4368): credit a quest prize (page 61, board 1C) ---------- */

/**
 * The route (`withdraw.controller.ts`, `WithdrawService.distributeQuestRank`),
 * with the reason #4368 added.
 *
 * Who: `superadmin` with `@MoneyApproval()`, as the points grant. A Super
 * Admin or the Accountant may credit; an admin, an editor and a viewer get
 * 403. With `WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1` only holders of
 * `withdraw:approve` may. Head office only: a country-scoped admin gets 403
 * `ADMIN_V2_QUEST_PRIZE_HQ_ONLY_MESSAGE`.
 *
 * Two required headers:
 * - `ADMIN_V2_QUEST_PRIZE_KEY_HEADER`: 1 to 128 of A-Z a-z 0-9 . _ : -;
 *   missing or anything else is 400 `ADMIN_V2_QUEST_PRIZE_KEY_MESSAGE`. A key
 *   already used for another reward is 409
 *   `ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE`. The classic page sends the API's
 *   own payout key, `legacy:quest:<questId>:rank:<rank>:user:<userId>`.
 * - `ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER`: the signed-in admin's id; missing,
 *   longer than 128 characters or another admin's is 409 with `code`
 *   `ADMIN_V2_QUEST_PRIZE_ACTOR_CODE` and `ADMIN_V2_QUEST_PRIZE_ACTOR_MESSAGE`,
 *   the one refusal here that carries a code the filter keeps.
 *
 * In order: the role (403), the pipe (400, see the request), the admin id
 * header (409), 503 `ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE` (the
 * filter strips `ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE`, so the page
 * sees message only), head office (403), the key header (400), then NO_QUEST (404);
 * ROUND_RUNNING (409) until the quest's end has passed; SETTLING (409) until
 * the winners settle (its stored `reward_distribution_scheduled_at`, else
 * 09:00 Bangkok on the Bangkok day the quest ended plus its delay, 7 days by
 * default, or the end itself for a delay of 0; never before the arrival
 * grace of a provisionally scored quest); NOT_AUTHORITATIVE (409) when the
 * board has no points in the quest's own window; NO_WINNER (409) for a rank
 * with no row; HOLDER_CHANGED (409) when another member holds the rank;
 * NOT_FUNDED (400) for a rank without a prize; CHANGED (409) unless the prize
 * is `expected_amount` in `expected_currency`; then, against an earlier
 * credit, OTHER_RANK (409) for this member at another rank, ALREADY_PAID
 * (409) for this rank to another member or amount, or that same credit
 * answered again (201). Every refusal is the envelope with `message` only:
 * the API's filter passes no `QUEST_*` code these refusals carry.
 *
 * A new credit writes one approved quest conversion and its Platform activity
 * event (`conversion.reward_granted`, with the quest, the rank and the
 * trimmed `reason`) in one transaction, 201. The reason is kept on that event
 * only, never on the conversion, and is not part of the money effect: a retry
 * (the same key, or the same rank and member) answers the first credit, 201,
 * keeps the first reason and writes no second event (#4368).
 */
export const ADMIN_V2_QUEST_PRIZE_PATH = "/withdraw/distribute-quest-rank";
export const ADMIN_V2_QUEST_PRIZE_KEY_HEADER = "Idempotency-Key";
export const ADMIN_V2_QUEST_PRIZE_ACTOR_HEADER = "X-Expected-Admin-Id";
export const ADMIN_V2_QUEST_PRIZE_ACTOR_CODE =
  "ADMIN_ACTOR_PRECONDITION_FAILED";
export const ADMIN_V2_QUEST_PRIZE_KEY_MESSAGE =
  "The Idempotency-Key header you provided is not valid.";
export const ADMIN_V2_QUEST_PRIZE_KEY_REUSE_MESSAGE =
  "This Idempotency-Key is already bound to a different reward grant.";
export const ADMIN_V2_QUEST_PRIZE_ACTOR_MESSAGE =
  "The signed-in admin changed after this reward was reviewed. Review it again before submitting.";
export const ADMIN_V2_QUEST_PRIZE_HQ_ONLY_MESSAGE = "Minting stays HQ-only.";
export const ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_CODE =
  "REWARD_CONVERSION_IDEMPOTENCY_INDEX_NOT_READY";
export const ADMIN_V2_QUEST_PRIZE_INDEX_NOT_READY_MESSAGE =
  "Reward grants are disabled until their idempotency index is audited and verified.";
export const ADMIN_V2_QUEST_PRIZE_NO_QUEST_MESSAGE = "Quest not found";
export const ADMIN_V2_QUEST_PRIZE_ROUND_RUNNING_MESSAGE =
  "This round is still running, so ranks can still change.";
export const ADMIN_V2_QUEST_PRIZE_SETTLING_MESSAGE =
  "This round is still settling late approvals.";
export const ADMIN_V2_QUEST_PRIZE_NOT_AUTHORITATIVE_MESSAGE =
  "This quest has no points in its own window, so the standings on screen are from another round.";
export const ADMIN_V2_QUEST_PRIZE_NO_WINNER_MESSAGE =
  "That rank has no winner on the current board.";
export const ADMIN_V2_QUEST_PRIZE_HOLDER_CHANGED_MESSAGE =
  "That rank now belongs to a different member. Reload the list.";
export const ADMIN_V2_QUEST_PRIZE_NOT_FUNDED_MESSAGE =
  "That rank has no prize configured.";
export const ADMIN_V2_QUEST_PRIZE_CHANGED_MESSAGE =
  "The prize on that rank no longer matches the amount reviewed.";
export const ADMIN_V2_QUEST_PRIZE_OTHER_RANK_MESSAGE =
  "This member already received a prize conversion for another rank in this round.";
export const ADMIN_V2_QUEST_PRIZE_ALREADY_PAID_MESSAGE =
  "This rank already has a prize conversion that does not match.";
export const ADMIN_V2_QUEST_PRIZE_CURRENCIES = ["THB", "USD"] as const;
export type AdminV2QuestPrizeCurrency =
  (typeof ADMIN_V2_QUEST_PRIZE_CURRENCIES)[number];
export const ADMIN_V2_QUEST_PRIZE_MAX_RANK = 100;
/** `MAX_ADMIN_MONEY_AMOUNT`, in major units of the currency. */
export const ADMIN_V2_QUEST_PRIZE_MAX_AMOUNT = 100_000_000;
export const ADMIN_V2_QUEST_PRIZE_AMOUNT_DECIMALS = 6;
/** The reason's limit, as Create Reward's (`REWARD_REASON_MAX`). */
export const ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH = 500;

/**
 * `POST /withdraw/distribute-quest-rank` body. The pipe's 400s come unknown
 * keys first, then each field in this order with the last decorator first:
 * - `quest_id`, `user`: "<name> must be a mongodb id", "<name> should not be
 *   empty", "<name> must be a string";
 * - `rank`: "rank must not be greater than 100", "rank must not be less than
 *   1", "rank must be an integer number";
 * - `expected_amount`: "amount must have at most 6 decimal places",
 *   "expected_amount must not be greater than 100000000", "expected_amount
 *   must be a positive number", "expected_amount must be a number conforming
 *   to the specified constraints";
 * - `expected_currency`: "expected_currency must be one of the following
 *   values: THB, USD", "expected_currency should not be empty",
 *   "expected_currency must be a string";
 * - `reason`, trimmed first (so only spaces is empty) and counted in UTF-16
 *   code units (an emoji is 2): "reason must be shorter than or equal to 500
 *   characters", "reason should not be empty", "reason must be a string".
 */
export interface AdminV2QuestPrizeRequest {
  /** The quest's id, 24 hex characters. */
  quest_id: string;
  /** A whole number, 1 to 100. */
  rank: number;
  /** The member the admin saw on that rank, 24 hex characters. */
  user: string;
  /**
   * The prize the admin saw, in major units of `expected_currency` (1200 is
   * 1,200 THB), as the API stores a conversion's payout: above 0, at most
   * 100,000,000, at most 6 decimal places.
   */
  expected_amount: number;
  expected_currency: AdminV2QuestPrizeCurrency;
  /**
   * Why the prize is paid by hand (#4368): 1 to
   * `ADMIN_V2_QUEST_PRIZE_REASON_MAX_LENGTH` characters after trimming,
   * counted in UTF-16 code units as JavaScript's `length` and a text box's
   * `maxLength` count them (an emoji is 2), so a box capped at that number
   * never holds a reason the API refuses. Kept on the Platform activity event
   * only. Missing, blank or longer is the pipe's 400 (see above). An API from
   * before #4368 answers 400 "property reason should not exist", so the API
   * and the admin ship together.
   */
  reason: string;
}

/**
 * `POST /withdraw/distribute-quest-rank` answer, 201: the prize's conversion
 * row (a new one, or the earlier credit of this rank to this member). The
 * API sends the whole stored row; these are the keys a page may read.
 */
export interface AdminV2QuestPrizeResponse {
  /** The conversion's id. */
  _id: string;
  /** The number the leaderboard shows as `payout_conversion_number`. */
  conversion_id: number;
  offer_name: "reward_conversion_quest";
  conversion_status: "approved";
  quest_synthetic_reward: true;
  /** The prize, in major units of `currency`. */
  payout: number;
  currency: AdminV2QuestPrizeCurrency;
  /** The member credited. */
  user_id: string;
  /** The quest's id. */
  adv_sub3: string;
  /** The rank, as text ("1"). */
  adv_sub5: string;
}

/**
 * This route's error body: the shared envelope, plus `code` only on the
 * X-Expected-Admin-Id refusal (the filter allowlists that one code).
 */
export interface AdminV2QuestPrizeErrorBody {
  statusCode: number;
  message: string;
  code?: typeof ADMIN_V2_QUEST_PRIZE_ACTOR_CODE;
  timestamp: string;
  path: string;
}

/* ---------- BE-10 (#4209): GoGoPass admin reads (page 28) ---------- */

/**
 * NEW reads for page 28 (#4214). `viewer`, like `GET /admin/members/:userId/
 * billing`. Head office sees every market; a country-scoped admin sees only
 * members in their countries (the one-member read answers 403 "This record is
 * outside your assigned markets." and the list omits them). The summary is
 * counts only. The list and the one-member read show a username, so each is
 * one personal-data read (`ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION`,
 * `ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION`; entity `user` on the one-member
 * read, the page numbers on the list, never the search text). Not admin-MCP
 * tools. Nothing here writes.
 *
 * Paths #4209 implements:
 * - `GET /admin/gogopass` — the three frames and the fixed benefits.
 * - `GET /admin/gogopass/members` — the table (search, status, pager).
 * - `GET /admin/gogopass/members/:userId` — the side panel.
 * The billing history stays `GET /admin/members/:userId/billing` (#4069).
 * Switched off (board 1C) is `GET /admin/feature-status` key `gogopass`, not
 * these routes: the page then shows no counts.
 *
 * Who is listed: a RevenueCat membership (`source` "revenuecat") whose
 * `provider_entitlement_id` is `gogopass`, whose `provider_environment` is
 * the accepted one (production, unless this process is not production and
 * `REVENUECAT_ACCEPTED_ENVIRONMENT` is sandbox), whose `provider_status` is
 * one of `ADMIN_V2_GOGOPASS_MEMBER_STATUSES`, and whose account is not
 * anonymized. Any other status is left out.
 *
 * `pilotMembers` is that set with `provider_status` not "expired" and
 * `end_date` still ahead: active, cancelled, billing_issue and grace_period
 * all count while the period has not ended. The cap is
 * `GOGOPASS_PILOT_MEMBER_CAP` (100), fixed in code.
 *
 * "This month" is the member's benefit month (`adminV2GoGoPassBenefitWindow`,
 * the same window as `resolveGoGoPassBenefitMonth`), not a Bangkok calendar
 * month. A waiver counts when `now` is in `[start, end)`, its `benefit_key`
 * is `withdraw_fee_waiver_v1`, and its slot is 1 or 2. Only a member who
 * counts toward `pilotMembers` contributes. `feesWaived` is the sum of those
 * rows' `discount_amount` (each already cut, at most 20 THB).
 *
 * Extra Quest points are rows in `points` with action
 * `quest_task_v2_gogopass_bonus`: added minus taken back, per member, never
 * negative (`adminV2GoGoPassNetPoints`). The frame sums the members, expired
 * ones included.
 *
 * Renewals come from the billing ledger (#4069). `renewalsRecorded` is true
 * only when `GOGOPASS_BILLING_LEDGER_ENABLED` is exactly "1". While it is
 * false the page says "Not recorded yet" and `renewsAt` is null. While it is
 * true, `renewsAt` is `end_date` when `will_renew` is true, and null when the
 * membership will not renew.
 */
export const ADMIN_V2_GOGOPASS_PATH = "/admin/gogopass";
export const ADMIN_V2_GOGOPASS_MEMBERS_PATH = "/admin/gogopass/members";

export function adminV2GoGoPassMemberPath(userId: string): string {
  return `${ADMIN_V2_GOGOPASS_MEMBERS_PATH}/${encodeURIComponent(userId)}`;
}

/** Frozen. `REVENUECAT_ENTITLEMENT_ID` defaults to this and eligibility fails closed on any other id. */
export const ADMIN_V2_GOGOPASS_ENTITLEMENT_ID = "gogopass";
/** `GOGOPASS_BOOST_PERCENT`. The page says "20% more Quest points". */
export const ADMIN_V2_GOGOPASS_QUEST_BOOST_PERCENT = 20;
/** `GOGOPASS_WITHDRAW_WAIVERS_PER_MONTH`. */
export const ADMIN_V2_GOGOPASS_WAIVERS_PER_MONTH = 2;
/** `GOGOPASS_WITHDRAW_WAIVER_CAP_THB`. One waiver, major units. */
export const ADMIN_V2_GOGOPASS_WAIVER_CAP_THB = 20;
/** `GOGOPASS_PILOT_MEMBER_CAP`. */
export const ADMIN_V2_GOGOPASS_PILOT_CAP = 100;
/** `GOGOPASS_WITHDRAW_FEE_BENEFIT_KEY` on `gogopass_benefit_redemptions`. */
export const ADMIN_V2_GOGOPASS_BENEFIT_KEY = "withdraw_fee_waiver_v1";
/** `points.action` for the Quest boost ledger row. */
export const ADMIN_V2_GOGOPASS_BONUS_ACTION = "quest_task_v2_gogopass_bonus";

export const ADMIN_V2_GOGOPASS_MEMBERS_READ_ACTION = "gogopass.members_viewed";
export const ADMIN_V2_GOGOPASS_MEMBER_READ_ACTION = "gogopass.member_viewed";

export const ADMIN_V2_GOGOPASS_DEFAULT_LIMIT = 20;
export const ADMIN_V2_GOGOPASS_MAX_LIMIT = 100;
export const ADMIN_V2_GOGOPASS_MAX_PAGE = 1000;
export const ADMIN_V2_GOGOPASS_QUERY_MAX_LENGTH = 80;
export const ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE =
  "This member has no GoGoPass membership.";
/** Too long, or a control character. Empty after trimming is no search. */
export const ADMIN_V2_GOGOPASS_QUERY_MESSAGE =
  "Search by a username or a member id, up to 80 characters.";

/**
 * `provider_status`, as the RevenueCat mapper names it. The page shows these
 * in words.
 */
export const ADMIN_V2_GOGOPASS_MEMBER_STATUSES = [
  "active",
  "billing_issue",
  "cancelled",
  "expired",
  "grace_period",
] as const;
export type AdminV2GoGoPassMemberStatus =
  (typeof ADMIN_V2_GOGOPASS_MEMBER_STATUSES)[number];

/** The pipe's words for a status outside the list. */
export const ADMIN_V2_GOGOPASS_STATUS_MESSAGE = `status must be one of the following values: ${ADMIN_V2_GOGOPASS_MEMBER_STATUSES.join(", ")}`;

/**
 * `provider_store`, lower case. Anything else the API stored is "unknown".
 * The page says "App Store" for app_store and mac_app_store, and "Google
 * Play" for play_store.
 */
export const ADMIN_V2_GOGOPASS_STORES = [
  "app_store",
  "mac_app_store",
  "play_store",
  "stripe",
  "rc_billing",
  "amazon",
  "promotional",
  "unknown",
] as const;
export type AdminV2GoGoPassStore = (typeof ADMIN_V2_GOGOPASS_STORES)[number];

/** A THB amount in major units, already cut to 2 decimals. */
export interface AdminV2GoGoPassMoney {
  amount: number;
  currency: "THB";
}

/** What a member gets. Fixed in server code. The page shows it read-only. */
export interface AdminV2GoGoPassBenefits {
  questBoostPercent: number;
  freeWithdrawalsPerMonth: number;
  /** The most one waiver takes off, 20.00 THB. */
  waiverCap: AdminV2GoGoPassMoney;
}

/**
 * `GET /admin/gogopass`. `benefits` and `pilotCap` stay when the pilot is
 * empty. `renewalsRecorded` follows the billing ledger switch, not how many
 * members there are.
 */
export interface AdminV2GoGoPassSummaryResponse {
  entitlementId: typeof ADMIN_V2_GOGOPASS_ENTITLEMENT_ID;
  pilotMembers: number;
  pilotCap: number;
  /** Waiver rows in the current benefit month, across members in the pilot. */
  freeWithdrawalsUsed: number;
  feesWaived: AdminV2GoGoPassMoney;
  /** Sum of each member's net bonus, expired members included. */
  extraQuestPoints: number;
  benefits: AdminV2GoGoPassBenefits;
  renewalsRecorded: boolean;
}

/**
 * `q`, `status`, `page`, `limit`, in that order, checked before the read.
 * `q`: trimmed; empty is no search; longer than 80 characters, or a control
 * character (U+0000–U+001F, U+007F, U+0080–U+009F), is 400
 * `ADMIN_V2_GOGOPASS_QUERY_MESSAGE`. It matches a member id exactly (case
 * ignored) or a username by substring (case ignored), and `*` and `%` are
 * ordinary characters. `status` outside the list is 400
 * `ADMIN_V2_GOGOPASS_STATUS_MESSAGE`. `page` 1 to 1000 (default 1) and
 * `limit` 1 to 100 (default 20) use the pipe's words ("page must not be less
 * than 1"). Unknown query keys are the pipe's 400.
 */
export interface AdminV2GoGoPassMembersQuery {
  q?: string;
  status?: AdminV2GoGoPassMemberStatus;
  page?: number;
  limit?: number;
}

/** One table row. `joinedAt` is the membership `start_date` (ISO 8601, UTC). */
export interface AdminV2GoGoPassMember {
  userId: string;
  /** D3: the username. Null display name when the account has none. */
  memberName: AdminV2MemberName;
  joinedAt: string;
  store: AdminV2GoGoPassStore;
  status: AdminV2GoGoPassMemberStatus;
  /** 0, 1 or 2. Waivers in this member's current benefit month. */
  freeWithdrawalsUsed: number;
}

export interface AdminV2GoGoPassMembersMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** `GET /admin/gogopass/members`, newest `joinedAt` first, then user id. */
export interface AdminV2GoGoPassMembersResponse {
  data: AdminV2GoGoPassMember[];
  meta: AdminV2GoGoPassMembersMeta;
}

/**
 * `GET /admin/gogopass/members/:userId`. The member lookup uses the member
 * page's words: an id that is not 24 hex characters is 400 "User not found",
 * an unknown or anonymized member is 404 "User not found", and a member with
 * no GoGoPass row is 404 `ADMIN_V2_GOGOPASS_NO_MEMBERSHIP_MESSAGE`. This
 * route takes no query.
 */
export interface AdminV2GoGoPassMemberResponse {
  userId: string;
  memberName: AdminV2MemberName;
  joinedAt: string;
  store: AdminV2GoGoPassStore;
  status: AdminV2GoGoPassMemberStatus;
  freeWithdrawalsUsed: number;
  /**
   * `end_date` when renewals are recorded and `will_renew` is true; otherwise
   * null. False `renewalsRecorded` means the page says "Not recorded yet".
   */
  renewsAt: string | null;
  renewalsRecorded: boolean;
  feesWaived: AdminV2GoGoPassMoney;
  /** This member's net bonus, expired members included. Never negative. */
  extraQuestPoints: number;
}

/**
 * The member's benefit month containing `at`, anchored on the original
 * purchase (the read falls back to `start_date` when that is missing). Same
 * window as `resolveGoGoPassBenefitMonth`. Null when either instant is not a
 * real date or `at` is before the anchor; the API helper throws on that.
 */
export function adminV2GoGoPassBenefitWindow(
  anchor: Date,
  at: Date,
): { start: Date; end: Date } | null {
  if (
    Number.isNaN(anchor.getTime()) ||
    Number.isNaN(at.getTime()) ||
    at.getTime() < anchor.getTime()
  ) {
    return null;
  }
  let elapsed =
    (at.getUTCFullYear() - anchor.getUTCFullYear()) * 12 +
    at.getUTCMonth() -
    anchor.getUTCMonth();
  let start = addUtcMonths(anchor, elapsed);
  if (start.getTime() > at.getTime()) {
    elapsed -= 1;
    start = addUtcMonths(anchor, elapsed);
  }
  return { start, end: addUtcMonths(anchor, elapsed + 1) };
}

function daysInUtcMonth(year: number, monthIndex: number): number {
  return new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate();
}

function addUtcMonths(anchor: Date, months: number): Date {
  const absolute = anchor.getUTCFullYear() * 12 + anchor.getUTCMonth() + months;
  const year = Math.floor(absolute / 12);
  const month = absolute - year * 12;
  const day = Math.min(anchor.getUTCDate(), daysInUtcMonth(year, month));
  return new Date(
    Date.UTC(
      year,
      month,
      day,
      anchor.getUTCHours(),
      anchor.getUTCMinutes(),
      anchor.getUTCSeconds(),
      anchor.getUTCMilliseconds(),
    ),
  );
}

/**
 * Added minus taken back for one member's `quest_task_v2_gogopass_bonus`
 * rows. A non-finite amount is skipped. The result is never negative.
 */
export function adminV2GoGoPassNetPoints(
  rows: readonly { type: "add" | "remove"; point: number }[],
): number {
  let net = 0;
  for (const row of rows) {
    if (!Number.isFinite(row.point)) continue;
    net += row.type === "remove" ? -row.point : row.point;
  }
  if (!(net > 0)) return 0;
  return Math.trunc(net);
}
