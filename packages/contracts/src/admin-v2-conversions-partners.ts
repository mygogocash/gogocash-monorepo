/**
 * Admin redesign v2, Phase 2 contracts (#4376): the requests and responses
 * the Conversions and Partners pages read, agreed before the server work so
 * the pages build against the admin mock
 * (`apps/admin/src/lib/mockAdminV2ConversionsPartners.ts`) while the API
 * implements the same types.
 *
 * - BE-15 (#4201): saved rejection notes, beside `POST /admin/rejection-reasons/map`.
 * - BE-17 (#4223): stuck tracking links, with the member's User ID on each row.
 * - BE-23 (#4364): the Conversion lists CSV export.
 * - BE-24 (#3502): Missing conversions, with the claimant's tracked
 *   conversions on list rows.
 *
 * Field case follows the API module each route lives in: rejection reasons
 * and stuck reservations answer in snake_case, missing orders in camelCase.
 * Erasable TypeScript only: the API loads this file at Node runtime.
 */
import type { ConversionRejectionReasonType } from "./conversion-rejection-reason.ts";
import type { MissingOrderClaim, MissingOrderStatus } from "./missing-order.ts";

/* ---------- Errors (every route below) ---------- */

/**
 * What a refused or failed request answers with. The API's global filter
 * (`apps/api/src/common/sanitised-exception.filter.ts`) sends one envelope for
 * every status: `{ statusCode, message, timestamp, path }`. `message` is one
 * string; a list of validation messages is joined with ", ". There is no
 * `error` key. `path` is the request path with each query value redacted
 * (`?search=[redacted]`). Pages show `message` as it is; a 5xx or a network
 * failure is the drawn "Could not load" or "Could not save" state.
 * - 400 validation: the ValidationPipe's messages, in the order the DTO
 *   reports them; a route's own check answers its own message.
 * - 403 refused, 404, 409: the same envelope.
 * - 429: the same envelope, plus the fields the filter allowlists for a
 *   rate limit (`code`, `retry_after_seconds`, `bucket`).
 * - 500: `{ statusCode: 500, message: "Internal server error", timestamp, path }`.
 */
export interface AdminV2ConversionsPartnersErrorBody {
  statusCode: number;
  /** One string; a list of validation messages is joined with ", ". */
  message: string;
  /** Stamped on every error by the API's filter. */
  timestamp: string;
  /** The request path, query values redacted, stamped by the API's filter. */
  path: string;
  /** A rate-limit 429 only: the allowlisted fields. */
  code?: string;
  retry_after_seconds?: number;
  bucket?: string;
}

/* ---------- BE-15 (#4201): rejection notes (page 19) ---------- */

export const ADMIN_V2_REJECTION_NOTES_UNMAPPED_PATH =
  "/admin/rejection-reasons/unmapped";
/** NEW route. Same guards as `unmapped`: `viewer`, head office only. */
export const ADMIN_V2_REJECTION_NOTES_MAPPED_PATH =
  "/admin/rejection-reasons/mapped";
/** Today's write. It saves a type for a note and also changes a saved one. */
export const ADMIN_V2_REJECTION_NOTE_MAP_PATH = "/admin/rejection-reasons/map";
/** Rows a list answers when `limit` is not sent, and the most it answers. */
export const ADMIN_V2_REJECTION_NOTES_DEFAULT_LIMIT = 100;
export const ADMIN_V2_REJECTION_NOTES_MAX_LIMIT = 500;

/** Query of both lists. `limit` is cut to 1..500. */
export interface AdminV2RejectionNotesQuery {
  limit?: number;
}

/** One partner note no rule could sort (today's `unmapped` row). */
export interface AdminV2UnmappedRejectionNote {
  /** The note as matched: lower case, single spaces, no trailing full stop. */
  note_key: string;
  /** The note as the partner last sent it. */
  sample_note: string;
  /** Partner network, for example "involve". */
  source: string;
  /** Rejected orders seen with this note. */
  sightings: number;
  first_seen_at: string;
  last_seen_at: string;
  /** Up to the newest few conversion IDs that carried the note. */
  example_conversion_ids: number[];
}

/** `GET /admin/rejection-reasons/unmapped`, most recently seen first. */
export interface AdminV2UnmappedRejectionNotesResponse {
  items: AdminV2UnmappedRejectionNote[];
}

/**
 * NEW. One note that has a saved type (board 1D, "Saved notes"), newest save
 * first. To change the type, send `note_key` as `note` to the map route.
 */
export interface AdminV2SavedRejectionNote {
  note_key: string;
  /** The partner's own text when the note was on the unsorted list; null when it was typed before it ever reached the list. */
  sample_note: string | null;
  /** Partner network of the note; null when unknown. */
  source: string | null;
  type: ConversionRejectionReasonType;
  /** Admin id of who saved the current type. */
  mapped_by: string;
  /** That admin's email or username, as Platform activity names admins; null when the admin no longer exists. */
  mapped_by_label: string | null;
  /** When the current type was saved (ISO 8601). */
  mapped_at: string;
  /** Rejected orders seen with the note; 0 when it never reached the list. */
  sightings: number;
}

/** NEW. `GET /admin/rejection-reasons/mapped`. */
export interface AdminV2SavedRejectionNotesResponse {
  items: AdminV2SavedRejectionNote[];
}

/** `POST /admin/rejection-reasons/map` body (today). */
export interface AdminV2MapRejectionNoteRequest {
  note: string;
  type: ConversionRejectionReasonType;
}

/** `POST /admin/rejection-reasons/map` answer (today). */
export interface AdminV2MapRejectionNoteResponse {
  note_key: string;
  type: ConversionRejectionReasonType;
  /** The type it had before; null on a first save. */
  previous_type: ConversionRejectionReasonType | null;
}

/* ---------- BE-17 (#4223): stuck tracking links (page 41) ---------- */

/** Both routes are `superadmin` on the API. */
export const ADMIN_V2_STUCK_RESERVATIONS_PATH =
  "/admin/affiliate/stuck-reservations";
export const ADMIN_V2_STUCK_RESERVATIONS_CLEAR_PATH =
  "/admin/affiliate/stuck-reservations/clear";
/** The most reservation IDs one clear takes. */
export const ADMIN_V2_STUCK_CLEAR_MAX_BATCH = 200;

export const ADMIN_V2_STUCK_CLEAR_REFUSALS = [
  "not_stuck",
  "provider_status_code_present",
  "deeplink_exists",
  "deeplink_review_required",
  "auto_adoption_not_proven",
  "not_found",
] as const;
export type AdminV2StuckClearRefusal =
  (typeof ADMIN_V2_STUCK_CLEAR_REFUSALS)[number];

export const ADMIN_V2_STUCK_DEEPLINK_EVIDENCE = [
  "missing",
  "exact_trusted",
  "review_required",
] as const;
export type AdminV2StuckDeeplinkEvidence =
  (typeof ADMIN_V2_STUCK_DEEPLINK_EVIDENCE)[number];

/** One stuck reservation, as the API sends it today. */
export interface AdminV2StuckReservationRow {
  reservation_id: string;
  /** The member's User ID (board 1A, with Copy). Sent today. */
  user_id: string;
  offer_id: number;
  merchant_id: number;
  lease_expires_at: string;
  /** Hours since the lease expired, one decimal. */
  stuck_for_hours: number;
  provider_status_code: number | null;
  has_deeplink: boolean;
  deeplink_evidence: AdminV2StuckDeeplinkEvidence;
  /** True only with no provider status and no tracked link: safe to clear. */
  clearable: boolean;
}

export interface AdminV2StuckReservationsResponse {
  rows: AdminV2StuckReservationRow[];
}

export interface AdminV2ClearStuckReservationsRequest {
  reservation_ids: string[];
}

export interface AdminV2StuckClearRefusalRow {
  reservation_id: string;
  reason: AdminV2StuckClearRefusal;
}

/** Cleared and refused together; never shown as a plain success. */
export interface AdminV2ClearStuckReservationsResponse {
  cleared: number;
  refused: AdminV2StuckClearRefusalRow[];
}

/* ---------- BE-23 (#4364): Conversion lists export (page 20) ---------- */

/**
 * NEW route. `support` and up, 10 a minute, logged as a personal-data read
 * (`conversion.list_exported`) before the file is sent. Answers
 * `text/csv; charset=utf-8` with
 * `Content-Disposition: attachment; filename="conversions-<yyyy-mm-dd>.csv"`
 * and `Cache-Control: no-store`: a UTF-8 byte-order mark, the header line
 * (`ADMIN_V2_CONVERSION_EXPORT_COLUMNS` joined by commas), one line per
 * conversion newest first, and a trailing newline. Cells follow the API's
 * `csvCell` (formula guard, quotes). Money is cut to 2 decimals, never rounded.
 */
export const ADMIN_V2_CONVERSION_EXPORT_PATH = "/admin/conversion-all/export";
/** More matches than this are refused with 400, never cut. */
export const ADMIN_V2_CONVERSION_EXPORT_MAX_ROWS = 10_000;
export const ADMIN_V2_CONVERSION_EXPORT_TOO_LARGE_MESSAGE =
  "More than 10000 conversions match this export. Narrow the filters, then export again.";

/** The list's "Search by" fields (today's `key`). */
export const ADMIN_V2_CONVERSION_SEARCH_KEYS = [
  "aff_sub1",
  "conversion_id",
  "adv_sub1",
  "adv_sub2",
  "adv_sub3",
  "adv_sub4",
] as const;
export type AdminV2ConversionSearchKey =
  (typeof ADMIN_V2_CONVERSION_SEARCH_KEYS)[number];

/** The list's filters, without page and limit. */
export interface AdminV2ConversionExportQuery {
  /** Searched in `key`; ignored without `key`. */
  search?: string;
  key?: AdminV2ConversionSearchKey;
  /** A stored status word, lower case; `paid` reads as `approved`. */
  status?: string;
  /**
   * One ISO-2 market, read the way the API reads it (`parseIso2`). A value that
   * is not one ISO-2 code drops the filter today; the #4364 server ticket
   * refuses it with a 400 instead.
   */
  market?: string;
}

/**
 * The header, in order. `member_user_id` is the member's bare User ID: the
 * server strips the `user_id:` prefix that the stored `aff_sub1` carries
 * (`optimise.mappers.ts`). `order_id_1..4` are `adv_sub1..4`; `commission` is
 * `payout` (what the partner pays GoGoCash); `member_cashback` is `payoutNew`
 * (what the wallet pays the member); `status` is the canonical status (`paid`
 * reads as `approved`); `converted_at` is ISO 8601 UTC. No name, email or phone
 * column.
 */
export const ADMIN_V2_CONVERSION_EXPORT_COLUMNS = [
  "conversion_id",
  "converted_at",
  "shop",
  "offer_id",
  "merchant_id",
  "market",
  "member_user_id",
  "order_id_1",
  "order_id_2",
  "order_id_3",
  "order_id_4",
  "currency",
  "sale_amount",
  "commission",
  "member_cashback",
  "status",
] as const;
export type AdminV2ConversionExportColumn =
  (typeof ADMIN_V2_CONVERSION_EXPORT_COLUMNS)[number];

/* ---------- BE-24 (#3502): Missing conversions (page 5) ---------- */

/** `viewer`: list, stats, one claim. `support` + brands:manage: submit, note. */
export const ADMIN_V2_MISSING_ORDERS_PATH = "/admin/missing-orders";
export const ADMIN_V2_MISSING_ORDER_STATS_PATH = "/admin/missing-orders/stats";
export const ADMIN_V2_MISSING_ORDERS_DEFAULT_LIMIT = 20;
export const ADMIN_V2_MISSING_ORDERS_MAX_LIMIT = 100;
/** Approved claims the paid and approved frames read, newest first. */
export const ADMIN_V2_MISSING_ORDER_PAID_SCAN_CAP = 200;

/** The frames on page 5; each one filters the list. */
export const ADMIN_V2_MISSING_ORDER_STAGES = [
  "to_send",
  "submitted",
  "approved",
  "paid",
  "rejected",
  "no_answer",
] as const;
export type AdminV2MissingOrderStage =
  (typeof ADMIN_V2_MISSING_ORDER_STAGES)[number];

export const ADMIN_V2_MISSING_ORDER_PARTNERS = [
  "involve",
  "optimise",
  "manual",
  "accesstrade",
  "impact",
] as const;
export type AdminV2MissingOrderPartner =
  (typeof ADMIN_V2_MISSING_ORDER_PARTNERS)[number];

/** `GET /admin/missing-orders` query (today). */
export interface AdminV2MissingOrdersQuery {
  page?: number;
  limit?: number;
  /** One stored status or a comma list, for example "pending,under_review". */
  status?: string;
  /** Only this member's claims (24-hex id). */
  userId?: string;
  /** Order ID, member name, email or shop; a 24-hex member id matches exactly. */
  search?: string;
  /** Filed on or after (yyyy-mm-dd or ISO). */
  from?: string;
  /** Filed on or before; a date-only value includes the whole day. */
  to?: string;
  offerId?: string;
  partner?: AdminV2MissingOrderPartner;
  stage?: AdminV2MissingOrderStage;
}

/**
 * One claim as the list, the detail and the panel read it. Every
 * `MissingOrderClaim` key is present, the optional ones included. NEW: list
 * rows carry `trackedConversions` too (today only the detail does), so the
 * list shows Tracking.
 */
export type AdminV2MissingOrderClaim = Required<MissingOrderClaim>;

/**
 * What submit and add-note answer: every `MissingOrderClaim` key except
 * `trackedConversions`; `partnerTracking`, `partnerSettlement` and
 * `expectedCashback` are null on this answer. Re-read the claim to refresh
 * the panel.
 */
export type AdminV2MissingOrderWriteResponse = MissingOrderClaim;

export interface AdminV2MissingOrderListMeta {
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  /** Only on the paid or approved frame when more than 200 approved claims matched (the frame read the newest 200). Absent otherwise. */
  stageCapped?: true;
}

export interface AdminV2MissingOrderListResponse {
  data: AdminV2MissingOrderClaim[];
  meta: AdminV2MissingOrderListMeta;
}

export interface AdminV2MissingOrderStageCounts {
  toSend: number;
  submitted: number;
  /** Approved by the partner, not paid yet. */
  approved: number;
  /** The partner's paid word is still on the conversion. */
  paid: number;
  rejected: number;
  /** Sent 30 or more days ago with no partner record yet. */
  noAnswer: number;
}

/** `GET /admin/missing-orders/stats` (today). Counts ignore list filters. */
export interface AdminV2MissingOrderStats {
  /** Only statuses that have claims; a legacy `investigating` counts as `under_review`. */
  byStatus: Partial<Record<MissingOrderStatus, number>>;
  totalOpen: number;
  pendingReview: number;
  approvedWeek: number;
  rejectedWeek: number;
  avgResolutionHours: number | null;
  oldestPendingAt: string | null;
  byStage: AdminV2MissingOrderStageCounts;
  /** True when the paid split did not read every approved claim. */
  stageCountCapped: boolean;
}

/** `POST /admin/missing-orders/:id/notes` body (today). */
export interface AdminV2MissingOrderNoteRequest {
  text: string;
}
