/**
 * #5723 (email slice 2.3): how many times each message went out in the last
 * 30 days, read from the two delivery ledgers. Counts only: no member id, no
 * address and no provider id ever leaves the API on this route.
 *
 * `GET /admin/emails/counts` is `viewer` + `notification:view`, like the
 * catalog, and head office only: the member ledger stores no market, so the
 * numbers cover every country. Anyone else gets 403
 * `EMAIL_COUNTS_COUNTRY_SCOPED`. Until the count index exists (`npm run
 * migrate:email-count-index -w gogocash-api`) the route answers 503
 * `EMAIL_COUNTS_INDEX_NOT_READY` instead of scanning the ledger; trying again
 * does not help until someone runs the migration. 10 reads a minute per admin.
 */
import { bangkokMidnight } from "./bangkok-day.ts";

export const ADMIN_V2_EMAIL_COUNTS_PATH = "/admin/emails/counts";

/** The window: today and the 29 Bangkok days before it. */
export const ADMIN_V2_EMAIL_COUNTS_DAYS = 30;

/** 403 for an admin who is not head office (a region lead or a country team). */
export const ADMIN_V2_EMAIL_COUNTS_COUNTRY_SCOPED_CODE =
  "EMAIL_COUNTS_COUNTRY_SCOPED";
/** 503 until the count index exists on the member ledger. */
export const ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE =
  "EMAIL_COUNTS_INDEX_NOT_READY";

/** `member`: `notificationdeliveries`. `ops`: `opsalertdeliveries`. */
export const ADMIN_V2_EMAIL_COUNTS_LEDGERS = ["member", "ops"] as const;
export type AdminV2EmailCountsLedger =
  (typeof ADMIN_V2_EMAIL_COUNTS_LEDGERS)[number];

/**
 * The member ledger's channels, in the order the API lists them. `in_app` is
 * the member's Activity row, written for every occurrence whatever the
 * member's choices, so it counts how often the event happened.
 */
export const ADMIN_V2_EMAIL_COUNT_CHANNELS = [
  "email",
  "push",
  "line",
  "in_app",
] as const;
export type AdminV2EmailCountChannel =
  (typeof ADMIN_V2_EMAIL_COUNT_CHANNELS)[number];

/**
 * Why sends failed, from the ledger's `provider_error_kind` (#5722 slice
 * 1.3). `unknown` is a failed row with no kind: push and LINE rows, and email
 * rows written before the field existed.
 */
export interface AdminV2EmailCountFailure {
  kind: string;
  count: number;
}

/** One message on one channel, over the window. */
export interface AdminV2EmailCountRow {
  ledger: AdminV2EmailCountsLedger;
  /** The catalog key: a member message, or an ops alert kind. */
  event_key: string;
  channel: AdminV2EmailCountChannel;
  /** Rows the provider took (`status: sent`). */
  sent: number;
  /** Rows that were not sent after the transport's own retries (`status: failed`). */
  failed: number;
  /** `failed` split by kind, most first, then by kind name. Sums to `failed`. */
  failed_by_kind: AdminV2EmailCountFailure[];
  /**
   * Rows with no outcome recorded (`status: claimed`): a send still running,
   * one that stopped before it finished, or one the provider took but whose
   * `sent` could not be written. Never counted as sent or failed.
   */
  no_outcome: number;
  /** The newest `sent_at` among the window's sent rows, or null when none. */
  last_sent_at: string | null;
}

export interface AdminV2EmailCountsWindow {
  days: typeof ADMIN_V2_EMAIL_COUNTS_DAYS;
  /** Bangkok 00:00 that starts the first of the 30 days, as an ISO instant. */
  from: string;
  /** When the API read the ledgers, as an ISO instant. Rows created before it count. */
  to: string;
  time_zone: "Asia/Bangkok";
}

/**
 * `GET /admin/emails/counts`. `rows` has one row for every catalog message on
 * each channel the catalog gives it plus `in_app`, and one `email` row for
 * every ops alert kind, zeros included, in catalog order; a channel the
 * catalog does not list appears only when the ledger has rows for it.
 */
export interface AdminV2EmailCountsResponse {
  window: AdminV2EmailCountsWindow;
  rows: AdminV2EmailCountRow[];
  /**
   * False today: a skipped send (opted out, no verified email, a repeat, no
   * ops mailbox) writes no ledger row, so skips are not counted (#5813). The
   * admin draws skips as waiting on the server while it is false.
   */
  skips_recorded: boolean;
}

const DAY_MS = 86_400_000;

/**
 * The first instant the window covers: Bangkok 00:00, 29 days before the
 * Bangkok day `now` falls on. Null when `now` is not a valid date.
 */
export function adminV2EmailCountsWindowStart(
  now: Date | number,
): number | null {
  const today = bangkokMidnight(now);
  return today === null
    ? null
    : today - (ADMIN_V2_EMAIL_COUNTS_DAYS - 1) * DAY_MS;
}
