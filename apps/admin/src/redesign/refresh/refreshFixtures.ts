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

/** Board 1A: 312 to approve, 41 rejected, 12 new; 18,417 rows read. */
export const FIXTURE_SUMMARY: PartnerRefreshSummary = {
  cohort: "2026-10",
  range: { start_date: "2026-10-01", end_date: "2026-10-31" },
  cohort_before: {
    total: 18405,
    pending: 1820,
    approved: 15940,
    rejected: 640,
    held: 5,
    verdict: null,
  },
  partner_rows: 18417,
  unchanged: 18044,
  new_rows: 12,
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
  pages_read: 37,
  truncated: false,
  bounds: { preview_max_pages: 40, apply_max_pages: 200 },
  enabled: true,
  note: NOTE,
};

export const FIXTURE_PREVIEW: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: FIXTURE_SUMMARY,
};

/** Board 1E: the partner reports what is already stored. */
export const FIXTURE_PREVIEW_NOTHING: Preview<PartnerRefreshSummary> = {
  preview_token: "preview-oct-2026-nothing",
  expires_at: "2026-11-01T05:15:00.000Z",
  summary: {
    ...FIXTURE_SUMMARY,
    unchanged: 18417,
    new_rows: 0,
    held_rows: 0,
    skipped_backwards: 0,
    transitions: {},
    newly_approved: { count: 0, payout_by_currency: {} },
  },
};

/** Board 1C: the bounded re-read finished and passed every row on. */
export const FIXTURE_APPLY_DONE: PartnerRefreshResult = {
  operation_status: "completed",
  replayed: false,
  cohort: "2026-10",
  ingested: 18417,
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
