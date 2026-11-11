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
 *
 * #5813: the API also counts the sends it skips, by reason (opted out, no
 * verified email, ...), in a small counter of its own: one document per Bangkok
 * day, message, channel and reason, holding no member id. The numbers ride on
 * this response as additive fields (`skipped_by_reason` on a row,
 * `skips_recorded` and `skips_since` on the response). Until the counter's
 * index is built (`npm run migrate:notification-skip-count-index -w
 * gogocash-api`) the API counts nothing and answers `skips_recorded: false`
 * with none of them, which is exactly what an API without the counter answers,
 * so a reader that ignores the new fields reads what it read before.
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
 * The channels a send goes out on, and so the channels a skip is counted on
 * (#5813). `in_app` is the member's Activity row, which has no consent to
 * skip, so it never carries a skip.
 */
export const ADMIN_V2_EMAIL_SKIP_CHANNELS = ["email", "push", "line"] as const;
export type AdminV2EmailSkipChannel =
  (typeof ADMIN_V2_EMAIL_SKIP_CHANNELS)[number];

/**
 * Why a send was skipped (#5813). A closed list: the API's skip counter
 * writes only these, so no free text and no member data can reach a counter
 * document, and the admin words each one.
 *
 * - `opted_out`: the member has not turned the channel on (email, push, LINE).
 * - `no_verified_email`: the account has no verified address (email).
 * - `unknown_user`: the member id is not valid, no account has it, or the
 *   account is erased (email).
 * - `undeliverable`: the address had a hard bounce or a complaint (email,
 *   #5724).
 * - `duplicate`: a repeat of an occurrence the ledger already holds (any
 *   channel, and the ops mailbox).
 * - `not_in_rollout`: push is limited to a rollout list and the member is not
 *   on it (push).
 * - `no_line_account`: no LINE account is linked (LINE).
 * - `channel_off`: the channel's own switch is off (push, LINE).
 * - `not_configured`: the ops mailbox is not a usable address (ops alerts, by
 *   email).
 *
 * Not counted: a push to a member with no registered device. It writes a
 * `failed` ledger row (kind `unknown`), so the ledger already counts it.
 */
export const ADMIN_V2_EMAIL_SKIP_REASONS = [
  "opted_out",
  "no_verified_email",
  "unknown_user",
  "undeliverable",
  "duplicate",
  "not_in_rollout",
  "no_line_account",
  "channel_off",
  "not_configured",
] as const;
export type AdminV2EmailSkipReason =
  (typeof ADMIN_V2_EMAIL_SKIP_REASONS)[number];

/** Skips of one reason on one message and channel, over the window. */
export interface AdminV2EmailCountSkip {
  reason: AdminV2EmailSkipReason;
  count: number;
}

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
  /**
   * #5813: sends skipped in the window, by reason, most first, then by reason
   * name. `[]` when none. These are skip decisions, not messages: a repeat of
   * one occurrence that is skipped twice counts twice. Absent while the
   * response's `skips_recorded` is false, and on an API that predates the
   * counter: absent means "not counted", never zero. Never a member id.
   */
  skipped_by_reason?: AdminV2EmailCountSkip[];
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
   * Whether this API counts skipped sends (#5813). A skip (opted out, no
   * verified email, a repeat, no ops mailbox) writes no ledger row, so it is
   * counted in a counter of its own. True once that counter's unique index
   * exists on this database: every row then carries `skipped_by_reason` and
   * `skips_since` is set. False until then, and on an API that predates the
   * counter: no row carries `skipped_by_reason`, and the admin draws skips as
   * waiting on the server.
   */
  skips_recorded: boolean;
  /**
   * The first Bangkok day (`YYYY-MM-DD`) inside the window that has a counted
   * skip, or null when none has. It is not the day counting began: a day before
   * it has no counted skip because the counter may not have existed yet or was
   * not set up, or because nothing was skipped, and a reader cannot tell which.
   * A window that starts earlier can therefore show fewer skip days than sent
   * days. Absent while `skips_recorded` is false.
   */
  skips_since?: string | null;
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
