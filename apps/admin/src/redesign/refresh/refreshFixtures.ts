/**
 * Page 22 · Refresh from partner (#4207): the boards' October 2026 numbers as
 * the server's preview and apply answers. Tests only.
 */
import type {
  PartnerRefreshResult,
  PartnerRefreshSummary,
  Preview,
} from "@/lib/api/moneyOperationsApi";

const NOTE =
  "Statuses are what Involve reports now. Statuses only move forward: a partner row that would move a final row back to open is skipped.";

/**
 * Board 1A: 312 to approve, 41 rejected, 12 new, which Involve reports as
 * pending with 588.20 THB commission (#5211; the server writes its exact
 * decimal, "588.2"). The server sends 100 rows a page (`job.service.ts`),
 * previews up to 50 pages and applies up to 500
 * (`admin-money-operations.service.ts`), so this is a month the preview reads
 * whole: 4,417 rows in 45 pages. The board's own 18,417-row month is
 * `FIXTURE_PREVIEW_CAPPED`.
 */
export const FIXTURE_SUMMARY: PartnerRefreshSummary = {
  cohort: "2026-10",
  range: { start_date: "2026-10-01", end_date: "2026-10-31" },
  cohort_before: {
    total: 4405,
    pending: 420,
    approved: 3340,
    rejected: 640,
    held: 5,
    verdict: null,
  },
  partner_rows: 4417,
  unchanged: 4044,
  new_rows: 12,
  new_rows_by_status: {
    pending: { count: 12, payout_by_currency: { THB: "588.2" } },
  },
  held_rows: 5,
  skipped_backwards: 3,
  skipped_final: 0,
  skipped_never_stored_before_floor: 0,
  never_stored_floor_cohort: "2026-01",
  transitions: {
    "pending→approved": {
      count: 312,
      payout_by_currency: { THB: "14880.40" },
    },
    "pending→rejected": {
      count: 41,
      payout_by_currency: { THB: "1920" },
    },
  },
  newly_approved: { count: 312, payout_by_currency: { THB: "14880.40" } },
  samples: [],
  in_lookback: true,
  pages_read: 45,
  truncated: false,
  bounds: { preview_max_pages: 50, apply_max_pages: 500 },
  enabled: true,
  note: NOTE,
};

export const FIXTURE_PREVIEW: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: FIXTURE_SUMMARY,
};

/**
 * The board's 18,417-row October as the server really previews it: the
 * preview stops at its 50-page cap after the first 5,000 rows, while the
 * apply reads up to 500 pages. Every count here is for those 5,000 rows.
 */
export const FIXTURE_PREVIEW_CAPPED: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026-capped",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: {
    ...FIXTURE_SUMMARY,
    cohort_before: {
      total: 18405,
      pending: 1820,
      approved: 15940,
      rejected: 640,
      held: 5,
      verdict: null,
    },
    partner_rows: 5000,
    unchanged: 4627,
    pages_read: 50,
    truncated: true,
  },
};

/** Board 1E: the partner reports what is already stored. */
export const FIXTURE_PREVIEW_NOTHING: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026-nothing",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: {
    ...FIXTURE_SUMMARY,
    unchanged: 4417,
    new_rows: 0,
    new_rows_by_status: {},
    held_rows: 0,
    skipped_backwards: 0,
    transitions: {},
    newly_approved: { count: 0, payout_by_currency: {} },
  },
};

/**
 * Board 1A's month from a server before #5211 PR 3, which sends no
 * `new_rows_by_status` at all: the page then greys the new rows' commission.
 */
const { new_rows_by_status: _notSent, ...OLDER_SERVER_SUMMARY } =
  FIXTURE_SUMMARY;

export const FIXTURE_PREVIEW_OLDER_SERVER: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026-older-server",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: OLDER_SERVER_SUMMARY,
};

/** Board 1C: the bounded re-read finished and passed every row on. */
export const FIXTURE_APPLY_DONE: PartnerRefreshResult = {
  operation_status: "completed",
  replayed: false,
  cohort: "2026-10",
  ingested: 4417,
  skipped_final: 0,
  skipped_backwards: 3,
  skipped_never_stored_before_floor: 0,
  never_stored_floor_cohort: "2026-01",
  failed_rows: 0,
  truncated: null,
  partner_read_failed: false,
  deferred: false,
};

/**
 * A server answer as `@/lib/axios/client` really rejects it: its response
 * interceptor rejects with the response itself (`{status, data, ...}`), not an
 * AxiosError with a `response` field.
 */
export function apiFailure(message: string, status = 400) {
  return serverAnswer(status, { statusCode: status, message });
}

/** Any server or gateway answer, in the interceptor's shape. */
export function serverAnswer(status: number, data: unknown) {
  return {
    status,
    statusText: "Error",
    data,
    headers: {},
    config: {},
    request: {},
  };
}

/** No answer at all: the interceptor throws a plain Error with its own words. */
export function noAnswer() {
  return new Error(
    "Couldn't reach the server. Check your connection and try again.",
  );
}
