/**
 * Admin v2 contract for "Give later" and "Give after approval" (#6151, BE-13,
 * gate for #4970). Slice S0: types and constants only. The API route, the
 * schema, the scheduler and the switch land in later slices; until then the
 * admin mock answers this contract with the switch off.
 *
 * Give now (`POST /point/admin-create-point`, typed in
 * `admin-v2-members-quest.ts`) is unchanged and does not read the switch.
 *
 * A grant is a row an admin asks for and the system later turns into one
 * ledger credit, or into a reason it could not. Statuses only move forward:
 * `scheduled` or `waiting_approval` to `given`, `could_not_give` or
 * `cancelled`. The ledger row is written only when the status becomes `given`,
 * keyed by the grant id, so a retry or a second worker cannot credit twice.
 *
 * Routes, all head office, same role floor as Give now (superadmin with money
 * approval). Writes are limited to 20 per 60 seconds per admin, the list to 60:
 * - `GET  /point/admin-point-grants` newest first.
 * - `POST /point/admin-point-grants` ask for a grant; needs `Idempotency-Key`.
 * - `POST /point/admin-point-grants/:id/approve` another admin approves.
 * - `POST /point/admin-point-grants/:id/cancel` cancel an open grant.
 *
 * Order of checks on the API: authentication, role and money approval, head
 * office scope, the switch (503), body validation, four-eyes, the recipient
 * lock. Create and approve answer 503 while the switch is off and write
 * nothing; the list and cancel keep working.
 *
 * Field case follows the points API (snake_case). Erasable TypeScript only:
 * the API loads this file at Node runtime.
 */

export const ADMIN_V2_POINT_GRANTS_PATH = "/point/admin-point-grants";

export function adminV2PointGrantApprovePath(id: string): string {
  return `${ADMIN_V2_POINT_GRANTS_PATH}/${encodeURIComponent(id)}/approve`;
}

export function adminV2PointGrantCancelPath(id: string): string {
  return `${ADMIN_V2_POINT_GRANTS_PATH}/${encodeURIComponent(id)}/cancel`;
}

export const ADMIN_V2_POINT_GRANTS_STATUSES = [
  "scheduled",
  "waiting_approval",
  "given",
  "could_not_give",
  "cancelled",
] as const;
export type AdminV2PointGrantStatus =
  (typeof ADMIN_V2_POINT_GRANTS_STATUSES)[number];

/** A grant can still be approved or cancelled only in these two. */
export const ADMIN_V2_POINT_GRANTS_OPEN_STATUSES = [
  "scheduled",
  "waiting_approval",
] as const satisfies readonly AdminV2PointGrantStatus[];

export const ADMIN_V2_POINT_GRANTS_TERMINAL_STATUSES = [
  "given",
  "could_not_give",
  "cancelled",
] as const satisfies readonly AdminV2PointGrantStatus[];

/** The only moves a status may make. Terminal statuses never move again. */
export const ADMIN_V2_POINT_GRANTS_TRANSITIONS: Readonly<
  Record<AdminV2PointGrantStatus, readonly AdminV2PointGrantStatus[]>
> = {
  scheduled: ADMIN_V2_POINT_GRANTS_TERMINAL_STATUSES,
  waiting_approval: ADMIN_V2_POINT_GRANTS_TERMINAL_STATUSES,
  given: [],
  could_not_give: [],
  cancelled: [],
};

/** `later` gives at `give_at`; `approval` gives when another admin approves. */
export const ADMIN_V2_POINT_GRANTS_WHEN_VALUES = ["later", "approval"] as const;
export type AdminV2PointGrantWhen =
  (typeof ADMIN_V2_POINT_GRANTS_WHEN_VALUES)[number];

/** Why a grant ended as `could_not_give`, stored in `failure_reason`. */
export const ADMIN_V2_POINT_GRANTS_FAILURE_REASONS = [
  "account_closed",
  "account_disabled",
  "account_merged",
  "member_missing",
  "wallet_frozen",
  "missed_time",
  "own_account",
] as const;
export type AdminV2PointGrantFailureReason =
  (typeof ADMIN_V2_POINT_GRANTS_FAILURE_REASONS)[number];

/**
 * The `cancel_reason` the system writes when a `waiting_approval` grant is
 * cancelled for going unapproved.
 */
export const ADMIN_V2_POINT_GRANTS_EXPIRED_REASON = "not_approved_in_time";

/** `give_at` must be at least this far ahead of the request. */
export const ADMIN_V2_POINT_GRANTS_MIN_LEAD_MS = 5 * 60 * 1000;
/** `give_at` must be at most this far ahead of the request. */
export const ADMIN_V2_POINT_GRANTS_MAX_LEAD_MS = 90 * 24 * 60 * 60 * 1000;
/** A `scheduled` grant not given within this long after `give_at` is `could_not_give` (`missed_time`). */
export const ADMIN_V2_POINT_GRANTS_MISSED_AFTER_MS = 24 * 60 * 60 * 1000;
/** A `waiting_approval` grant is cancelled after this long, with the expired reason. */
export const ADMIN_V2_POINT_GRANTS_WAITING_EXPIRY_MS = 7 * 24 * 60 * 60 * 1000;

/** Same bound as `ADMIN_V2_REWARD_CANCEL_REASON_MAX_LENGTH`. */
export const ADMIN_V2_POINT_GRANTS_CANCEL_REASON_MAX_LENGTH = 200;
export const ADMIN_V2_POINT_GRANTS_MAX_LIMIT = 100;
/** Assumed by analogy with the sign-ins list; the ticket gives only the 1 to 100 range. */
export const ADMIN_V2_POINT_GRANTS_DEFAULT_LIMIT = 20;

/** The command key a create must carry; the same key and body replays. */
export const ADMIN_V2_POINT_GRANTS_KEY_HEADER = "Idempotency-Key";
export const ADMIN_V2_POINT_GRANTS_KEY_MAX_LENGTH = 128;
export const ADMIN_V2_POINT_GRANTS_KEY_PATTERN = /^[A-Za-z0-9._:-]+$/;
export const ADMIN_V2_POINT_GRANTS_KEY_MESSAGE =
  "The Idempotency-Key header you provided is not valid.";

/**
 * The ledger key a grant writes when it becomes `given`:
 * `admin-point:grant:v1:<24-hex grant id>`. Apart from Give now's
 * `admin-point:key:v1:` and `admin-point:effect:v1:` keys.
 */
export const ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX = "admin-point:grant:v1:";

/** The ledger key for a grant id, or null when the id is not 24 lowercase hex. */
export function adminV2PointGrantLedgerKey(grantId: string): string | null {
  return /^[a-f0-9]{24}$/.test(grantId)
    ? `${ADMIN_V2_POINT_GRANTS_LEDGER_KEY_PREFIX}${grantId}`
    : null;
}

/** Off unless the API's environment holds exactly `1`; off on every lane today. */
export const ADMIN_V2_POINT_GRANTS_SCHEDULE_SWITCH_ENV =
  "ADMIN_POINT_GRANT_SCHEDULE_ENABLED";
/** The `GET /admin/feature-status` key for the switch (typed there in a later slice). */
export const ADMIN_V2_POINT_GRANTS_FEATURE_KEY = "point_grant_schedule";

/** 503 on create and approve while the switch is off. */
export const ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE =
  "POINT_GRANT_SCHEDULE_DISABLED";
export const ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_MESSAGE =
  "Giving points later or after approval is switched off. Nothing was given.";

/** 403: the approver must differ from `asked_by`. */
export const ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_CODE =
  "SELF_APPROVAL_FORBIDDEN";
export const ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_MESSAGE =
  "You asked for these points, so another admin must approve them.";

/** 409: approve or cancel on a grant that is no longer open. */
export const ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE = "POINT_GRANT_NOT_OPEN";
/** 409: the same Idempotency-Key with a different body. */
export const ADMIN_V2_POINT_GRANTS_KEY_REUSED_CODE = "POINT_GRANT_KEY_REUSED";
/** 400: `give_at` outside the 5 minute to 90 day window. */
export const ADMIN_V2_POINT_GRANTS_TIME_OUT_OF_RANGE_CODE =
  "POINT_GRANT_TIME_OUT_OF_RANGE";

/**
 * These routes' error body: the shared envelope, plus `code` where the API
 * names the refusal. The member refusals are Give now's, raised when the
 * recipient is locked. The page shows `message` as written.
 */
export interface AdminV2PointGrantsErrorBody {
  statusCode: number;
  message: string;
  code?:
    | typeof ADMIN_V2_POINT_GRANTS_SCHEDULE_DISABLED_CODE
    | typeof ADMIN_V2_POINT_GRANTS_SELF_APPROVAL_CODE
    | typeof ADMIN_V2_POINT_GRANTS_NOT_OPEN_CODE
    | typeof ADMIN_V2_POINT_GRANTS_KEY_REUSED_CODE
    | typeof ADMIN_V2_POINT_GRANTS_TIME_OUT_OF_RANGE_CODE
    | "MEMBER_ACCOUNT_CLOSED"
    | "MEMBER_ACCOUNT_DISABLED"
    | "MEMBER_WALLET_FROZEN"
    | "MEMBER_ACCOUNT_MERGED";
  timestamp: string;
  path: string;
}

/** One grant, as the list and every command answer it. */
export interface AdminV2PointGrant {
  /** 24-hex grant id; the ledger key is built from it. */
  id: string;
  status: AdminV2PointGrantStatus;
  when: AdminV2PointGrantWhen;
  /** ISO-8601 instant for `later`; null for `approval`. */
  give_at: string | null;
  /** The member who receives the points. */
  user_id: string;
  /** The label as sent, trimmed; the ledger action is `admin_grant:<point_name>`. */
  point_name: string;
  /** Whole points, 1 to 10,000,000. */
  points: number;
  asked_by: string;
  asked_by_name: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  approved_at: string | null;
  cancelled_by: string | null;
  cancelled_by_name: string | null;
  cancelled_at: string | null;
  /** The admin's reason, or `ADMIN_V2_POINT_GRANTS_EXPIRED_REASON`. */
  cancel_reason: string | null;
  failure_reason: AdminV2PointGrantFailureReason | null;
  /** The ledger row's id once `given`; null before. */
  ledger_point_id: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * `POST /point/admin-point-grants` body. Any other key is a 400. `point_name`,
 * `point_amount` and `user` follow Give now's rules.
 */
export interface AdminV2PointGrantAskRequest {
  point_name: string;
  point_amount: number;
  user: string;
  when: AdminV2PointGrantWhen;
  /** Required for `later`, forbidden for `approval`. ISO-8601, 5 minutes to 90 days ahead. */
  give_at?: string;
}

/** `POST /point/admin-point-grants` answer, 201. */
export interface AdminV2PointGrantAskResponse {
  grant: AdminV2PointGrant;
  /** True only when the same Idempotency-Key and body replayed an earlier request. */
  duplicate: boolean;
}

/** `POST /point/admin-point-grants/:id/approve` and `.../cancel` answer, 200. */
export interface AdminV2PointGrantOutcomeResponse {
  grant: AdminV2PointGrant;
}

/** `POST /point/admin-point-grants/:id/cancel` body. */
export interface AdminV2PointGrantCancelRequest {
  /** Trimmed, 1 to 200 characters. */
  reason: string;
}

/** `GET /point/admin-point-grants` query. */
export interface AdminV2PointGrantsQuery {
  status?: AdminV2PointGrantStatus;
  /** A Bangkok calendar day, `YYYY-MM-DD`, matched on `created_at`. */
  date?: string;
  page?: number;
  /** 1 to 100. */
  limit?: number;
}

export interface AdminV2PointGrantsMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

/** `GET /point/admin-point-grants` answer, newest first. */
export interface AdminV2PointGrantsResponse {
  data: AdminV2PointGrant[];
  meta: AdminV2PointGrantsMeta;
}
