/**
 * #5723 email slice 2.3 mock: answers `GET /admin/emails/counts` (typed in
 * `packages/contracts/src/admin-v2-email-counts.ts`), so Transactional emails
 * draws in mock mode what it draws on the real API. Fixture-only;
 * `/api/backend` (real API) never reaches this module.
 *
 *   GET /admin/emails/counts   key email-counts
 *
 * Rows as the API sends them: every catalog message on each channel the
 * catalog gives it, then `in_app` (except a message with no Activity row, the
 * welcome), in catalog order; then every ops alert
 * kind on email; zeros included. The parity test pins the messages and their
 * channels to the catalog mock and the ops kinds to the API's list. Sent
 * times are a few hours to days before the request, inside the window.
 *
 * #5813: by default it answers as an API whose skip counter is set up:
 * `skips_recorded: true`, `skips_since` a Bangkok day inside the window, and
 * `skipped_by_reason` on every row (`[]` for none, most first then by reason,
 * never on the Activity row). `skips-off` answers as the API before the
 * counter's migration has run: `skips_recorded: false` and no skip field.
 *
 * Fixture switch: NEXT_PUBLIC_ADMIN_V2_MOCK, read on every request, a comma
 * list of <key>:<state>: `empty` (every row zero: nothing sent or skipped in
 * 30 days), `error` (500 "Internal server error"), `refused` (403
 * EMAIL_COUNTS_COUNTRY_SCOPED, what a region lead or a country team gets),
 * `not-ready` (503 EMAIL_COUNTS_INDEX_NOT_READY, before the count index is
 * built) or `skips-off` (the counter is not set up). "*" applies to every
 * key; an exact key wins. Example:
 *   NEXT_PUBLIC_ADMIN_V2_MOCK="email-counts:not-ready" npm run dev
 *
 * Roles, as the API: `viewer` and up, or a custom role with
 * `notification:view`; anyone else gets RolesGuard's words. The admin's
 * country scope is modelled only by the `refused` state.
 *
 * Errors use the API's envelope (`SanitisedExceptionFilter`): `statusCode`,
 * one `message` string, the allowlisted `code` when there is one, `timestamp`
 * and `path`.
 */
import {
  ADMIN_V2_EMAIL_COUNTS_COUNTRY_SCOPED_CODE,
  ADMIN_V2_EMAIL_COUNTS_DAYS,
  ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE,
  adminV2EmailCountsWindowStart,
  bangkokDayKey,
  type AdminV2EmailCountChannel,
  type AdminV2EmailCountFailure,
  type AdminV2EmailCountRow,
  type AdminV2EmailCountSkip,
  type AdminV2EmailCountsLedger,
  type AdminV2EmailCountsResponse,
} from "@gogocash/contracts";

import { roleCan } from "@/lib/rbac/roleStore";
import { meetsApiRoleFloor } from "@/lib/rbac/roles";

// Structural copies of mockApiCore's MockApiInput and MockApiResult (a type
// import from mockApiCore would close a cycle).
type MockApiInput = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
  role?: string;
};
type MockApiResult = { status: number; body: unknown };
type MockState = "empty" | "error" | "refused" | "not-ready" | "skips-off";
const MOCK_STATES: readonly MockState[] = [
  "empty",
  "error",
  "refused",
  "not-ready",
  "skips-off",
];
const MOCK_KEY = "email-counts";

const FORBIDDEN_MESSAGE =
  "You don't have permission for this action. Ask an administrator if you need access.";
const INTERNAL_MESSAGE = "Internal server error";
/** The API's words (`admin-email-counts.service.ts`); the parity test pins them. */
export const MOCK_EMAIL_COUNTS_HEAD_OFFICE_ONLY =
  "Email counts cover every country, so only head office can see them.";
export const MOCK_EMAIL_COUNTS_INDEX_NOT_READY =
  "Email counts are not set up yet: the count index has not been built. Ask an engineer to run npm run migrate:email-count-index.";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** The fixture's skip counter started this many days before the request, inside the window. */
const SKIPS_COUNTED_DAYS_AGO = 12;

/** The catalog's messages and channels, in its order (pinned to the catalog mock). */
const EMAIL_ONLY: readonly AdminV2EmailCountChannel[] = ["email"];
const EMAIL_AND_LINE: readonly AdminV2EmailCountChannel[] = ["email", "line"];
const EMAIL_PUSH_AND_LINE: readonly AdminV2EmailCountChannel[] = [
  "email",
  "push",
  "line",
];
export const MOCK_EMAIL_COUNT_MESSAGES: readonly {
  key: string;
  channels: readonly AdminV2EmailCountChannel[];
  /** `false` = the message writes no Activity row, so it has no `in_app` row (the API's `inApp: false`). */
  inApp?: false;
}[] = [
  { key: "cashback.tracked", channels: EMAIL_AND_LINE },
  { key: "cashback.confirmed", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.requested", channels: EMAIL_AND_LINE },
  { key: "withdrawal.approved", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.paid", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.rejected", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.returned", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.payout_details_requested", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.payout_details_reminder", channels: EMAIL_PUSH_AND_LINE },
  { key: "withdrawal.payout_details_expired", channels: EMAIL_PUSH_AND_LINE },
  { key: "quest.points_earned", channels: EMAIL_PUSH_AND_LINE },
  { key: "referral.friend_joined", channels: EMAIL_PUSH_AND_LINE },
  { key: "referral.bonus_credited", channels: EMAIL_PUSH_AND_LINE },
  { key: "referral.bonus_taken_back", channels: EMAIL_PUSH_AND_LINE },
  { key: "referral.bonus_restored", channels: EMAIL_PUSH_AND_LINE },
  { key: "security.email_changed", channels: EMAIL_AND_LINE },
  { key: "security.new_sign_in", channels: EMAIL_AND_LINE },
  // #5726 slice 5.6: the welcome, an email only with no Activity row.
  { key: "account.welcome", channels: EMAIL_ONLY, inApp: false },
];

/** The API's `OPS_ALERT_EVENT_KEYS`, in its order (the parity test pins it). */
export const MOCK_OPS_ALERT_KEYS: readonly string[] = [
  "ops.withdrawal.requested",
  "ops.withdrawal.paid",
  "ops.withdrawal.sla_due",
  "ops.withdrawal.sla_overdue",
  "ops.withdrawal.payout_details_expired",
  "ops.withdrawal.payout_details_expiry_blocked",
  "ops.withdrawal.payout_details_notice_undelivered",
  "ops.offers.pending_review_batch",
  "ops.affiliate.stuck_mint_reservations",
  "ops.conversion.attributed_quarantine",
  "ops.referral.bonus_pending_overdue",
  "ops.conversion.merchant_order_identity_conflict",
  "ops.conversion.floor_skipped_member_tag",
  "ops.fx.rate_fetch_failed",
  "ops.fx.bot_rate_unavailable",
  "ops.fx.fallback_rate_refused",
  "ops.conversion.involve_notice_silence",
  "ops.conversion.save_failed",
  "ops.conversion.overdue_confirmation",
  "ops.conversion.payment_overdue",
  "ops.conversion.partner_reread_unhealthy",
  "ops.conversion.untagged_orders",
  "ops.tracking.taps_vs_conversions",
  "ops.tracking.shop_orders_drop",
  "ops.scheduler.heartbeat_stale",
  "ops.scheduler.heartbeat_conflict",
  "ops.affiliate.tracking_hop_hidden_batch",
  "ops.affiliate.involve_mint_quota_warn",
  "ops.scheduler.heartbeat_healthy",
  "ops.account.erasure_incomplete",
  "ops.daily.report",
  "ops.affiliate.programme_rules_changed",
  "ops.affiliate.catalogue_short_list",
  "ops.affiliate.catalogue_brands_hidden",
  "ops.affiliate.catalogue_brands_returned",
  "ops.affiliate.partner_currency_held",
  "ops.archive.partner_orders_failed",
  "ops.member_merge.late_sweep_failed",
  "pg.connection_errors",
  "pg.pool_exhausted",
  "pg.slow_statement",
  "pg.serialization_retries",
  "pg.compute_restart",
  "pg.storage_or_cost_budget",
  "pg.scheduler_lock_owner",
];

type Tally = {
  sent: number;
  failed?: readonly AdminV2EmailCountFailure[];
  noOutcome?: number;
  /** Hours before the request of the newest send. */
  lastSentHoursAgo?: number;
  /** #5813: skips by reason, in any order (the row sorts them as the API does). */
  skipped?: readonly AdminV2EmailCountSkip[];
};

/** The fixture's non-zero numbers: `<ledger>:<event>:<channel>`. */
const TALLIES: Readonly<Record<string, Tally>> = {
  "member:cashback.tracked:email": {
    sent: 128,
    lastSentHoursAgo: 2,
    skipped: [
      { reason: "no_verified_email", count: 96 },
      { reason: "opted_out", count: 1204 },
      { reason: "duplicate", count: 7 },
    ],
  },
  "member:cashback.tracked:line": {
    sent: 31,
    lastSentHoursAgo: 3,
    skipped: [
      { reason: "opted_out", count: 1390 },
      { reason: "no_line_account", count: 211 },
    ],
  },
  "member:cashback.tracked:in_app": { sent: 164, lastSentHoursAgo: 2 },
  "member:withdrawal.requested:email": {
    sent: 54,
    failed: [{ kind: "rate_limited", count: 1 }],
    lastSentHoursAgo: 5,
    skipped: [
      { reason: "opted_out", count: 310 },
      { reason: "no_verified_email", count: 12 },
    ],
  },
  "member:withdrawal.requested:line": { sent: 12, lastSentHoursAgo: 6 },
  "member:withdrawal.requested:in_app": { sent: 61, lastSentHoursAgo: 5 },
  "member:withdrawal.paid:email": {
    sent: 42,
    failed: [
      { kind: "rate_limited", count: 2 },
      { kind: "network", count: 1 },
    ],
    noOutcome: 1,
    lastSentHoursAgo: 20,
    skipped: [
      { reason: "opted_out", count: 288 },
      { reason: "duplicate", count: 3 },
    ],
  },
  "member:withdrawal.paid:push": {
    sent: 40,
    failed: [{ kind: "unknown", count: 1 }],
    lastSentHoursAgo: 21,
    skipped: [
      { reason: "opted_out", count: 22 },
      { reason: "not_in_rollout", count: 9 },
    ],
  },
  "member:withdrawal.paid:line": {
    sent: 9,
    lastSentHoursAgo: 26,
    skipped: [{ reason: "opted_out", count: 41 }],
  },
  "member:withdrawal.paid:in_app": { sent: 46, lastSentHoursAgo: 20 },
  "member:security.new_sign_in:email": {
    sent: 15,
    failed: [{ kind: "rejected", count: 1 }],
    lastSentHoursAgo: 30,
  },
  "member:security.new_sign_in:line": {
    sent: 0,
    skipped: [{ reason: "opted_out", count: 51 }],
  },
  "member:security.new_sign_in:in_app": { sent: 16, lastSentHoursAgo: 30 },
  "member:account.welcome:email": { sent: 9, lastSentHoursAgo: 3 },
  "ops:ops.withdrawal.requested:email": {
    sent: 48,
    failed: [{ kind: "provider_error", count: 1 }],
    lastSentHoursAgo: 5,
    skipped: [{ reason: "duplicate", count: 4 }],
  },
  "ops:ops.daily.report:email": { sent: 30, lastSentHoursAgo: 9 },
  // An alert that sent nothing but was skipped: its row stays in the table.
  "ops:ops.scheduler.heartbeat_stale:email": {
    sent: 0,
    skipped: [{ reason: "not_configured", count: 12 }],
  },
};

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

function apiError(
  status: number,
  message: string,
  path: string,
  code?: string,
): MockApiResult {
  return {
    status,
    body: {
      statusCode: status,
      message,
      ...(code ? { code } : {}),
      timestamp: new Date().toISOString(),
      path,
    },
  };
}

function row(
  ledger: AdminV2EmailCountsLedger,
  eventKey: string,
  channel: AdminV2EmailCountChannel,
  now: number,
  empty: boolean,
  skipsRecorded: boolean,
): AdminV2EmailCountRow {
  const tally = empty ? undefined : TALLIES[`${ledger}:${eventKey}:${channel}`];
  const failedByKind = [...(tally?.failed ?? [])].sort(
    (a, b) => b.count - a.count || (a.kind < b.kind ? -1 : 1),
  );
  // As the API folds them: most first, then by reason name.
  const skipped = [...(tally?.skipped ?? [])].sort(
    (a, b) => b.count - a.count || (a.reason < b.reason ? -1 : 1),
  );
  const sent = tally?.sent ?? 0;
  return {
    ledger,
    event_key: eventKey,
    channel,
    sent,
    failed: failedByKind.reduce((total, entry) => total + entry.count, 0),
    failed_by_kind: failedByKind,
    no_outcome: tally?.noOutcome ?? 0,
    last_sent_at:
      sent > 0 && tally?.lastSentHoursAgo !== undefined
        ? new Date(now - tally.lastSentHoursAgo * HOUR_MS).toISOString()
        : null,
    // Absent, not empty, while the counter is not set up.
    ...(skipsRecorded ? { skipped_by_reason: skipped } : {}),
  };
}

/**
 * The answer the API gives head office at `now`: with its skip counter set up
 * unless `skipsRecorded` is false (#5813).
 */
export function mockEmailCounts(
  now: number,
  empty = false,
  skipsRecorded = true,
): AdminV2EmailCountsResponse {
  const from = adminV2EmailCountsWindowStart(now) ?? now;
  return {
    window: {
      days: ADMIN_V2_EMAIL_COUNTS_DAYS,
      from: new Date(from).toISOString(),
      to: new Date(now).toISOString(),
      time_zone: "Asia/Bangkok",
    },
    rows: [
      ...MOCK_EMAIL_COUNT_MESSAGES.flatMap((message) =>
        [
          ...message.channels,
          ...(message.inApp === false ? [] : (["in_app"] as const)),
        ].map((channel) =>
          row("member", message.key, channel, now, empty, skipsRecorded),
        ),
      ),
      ...MOCK_OPS_ALERT_KEYS.map((key) =>
        row("ops", key, "email", now, empty, skipsRecorded),
      ),
    ],
    skips_recorded: skipsRecorded,
    ...(skipsRecorded
      ? {
          skips_since: empty
            ? null
            : bangkokDayKey(now - SKIPS_COUNTED_DAYS_AGO * DAY_MS),
        }
      : {}),
  };
}

/** Answers `GET /admin/emails/counts`, or returns null for every other route. */
export function tryMockEmailCountsRequest(
  input: MockApiInput,
): MockApiResult | null {
  const [admin, emails, counts, ...rest] = input.path;
  if (
    admin !== "admin" ||
    emails !== "emails" ||
    counts !== "counts" ||
    rest.length > 0 ||
    input.method.toUpperCase() !== "GET"
  ) {
    return null;
  }
  const path = "/admin/emails/counts";
  const role = input.role ?? "viewer";
  if (
    !meetsApiRoleFloor(role, "viewer", () => roleCan(role, "notification:view"))
  ) {
    return apiError(403, FORBIDDEN_MESSAGE, path);
  }
  const state = stateFor(MOCK_KEY);
  if (state === "error") return apiError(500, INTERNAL_MESSAGE, path);
  if (state === "refused") {
    return apiError(
      403,
      MOCK_EMAIL_COUNTS_HEAD_OFFICE_ONLY,
      path,
      ADMIN_V2_EMAIL_COUNTS_COUNTRY_SCOPED_CODE,
    );
  }
  if (state === "not-ready") {
    return apiError(
      503,
      MOCK_EMAIL_COUNTS_INDEX_NOT_READY,
      path,
      ADMIN_V2_EMAIL_COUNTS_INDEX_NOT_READY_CODE,
    );
  }
  return {
    status: 200,
    body: mockEmailCounts(Date.now(), state === "empty", state !== "skips-off"),
  };
}
