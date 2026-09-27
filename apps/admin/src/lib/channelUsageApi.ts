/**
 * `GET /admin/channel-usage` — monthly LINE, Messenger and in-app volume per
 * Asia/Bangkok month, with an estimated LINE cost (plan §5.7, API slice S3).
 *
 * The types mirror `apps/api/src/channel-usage/channel-usage.types.ts`. They
 * stay here until a second consumer justifies lifting them into
 * `@gogocash/contracts`.
 *
 * The body is checked before the card sees it. A count that is missing, not a
 * number, or negative rejects the whole response instead of being read as 0:
 * the card must never show a number the server did not send. Nullable fields
 * (`quota_limit`, `quota_consumed`, `snapshot_at`, `amount_satang`,
 * `median_first_response_s`) stay null so the card can say why there is no
 * number.
 */

import client from "@/lib/axios/client";

export const ADMIN_CHANNEL_USAGE_PATH = "/admin/channel-usage";

/** The card's trend window. The API default is also 6 (max 12). */
export const CHANNEL_USAGE_CARD_MONTHS = 6;

export type ChannelUsageEstimate = {
  /** Integer satang, or null when an input is unknown. */
  amount_satang: number | null;
  /**
   * `est`: overage plus plan fee. `overage_est`: the plan fee is unknown, so
   * the amount is the overage part only (label it "overage estimate").
   */
  basis: "est" | "overage_est";
  /** `overage_price`, `plan_fee`, `quota_consumed`, `free_quota` (stable order). */
  missing: string[];
};

export type ChannelUsageMonth = {
  /** `YYYY-MM`, Asia/Bangkok. */
  month: string;
  line: {
    /** LINE target limit from the month's latest snapshot; null: none set or no snapshot. */
    quota_limit: number | null;
    /** LINE's own count of messages toward the plan, as of `snapshot_at`. */
    quota_consumed: number | null;
    /** ISO time of that snapshot; null: no snapshot this month. */
    snapshot_at: string | null;
    inbox_push_sent: number;
    reply_ack_sent: number;
    inbound: number;
  };
  messenger: { sent: number; inbound: number };
  in_app: {
    member_messages: number;
    staff_replies: number;
    auto_replies: number;
    threads_started: number;
    self_serve_resolved: number;
    median_first_response_s: number | null;
  };
  updates: {
    campaigns_sent: number;
    items_delivered: number;
    push_sent: number;
  };
  est_line_cost: ChannelUsageEstimate;
};

export type ChannelUsageReport = {
  /** Newest first: `months[0]` is the current Bangkok month. */
  months: ChannelUsageMonth[];
};

const SHAPE_ERROR =
  "The channel usage response was not in the expected shape, so no numbers are shown. Refresh the page; if it keeps happening, the admin and API versions may be out of step.";

const MONTH_KEY = /^\d{4}-(0[1-9]|1[0-2])$/;

type Row = Record<string, unknown>;

function fail(): never {
  throw new Error(SHAPE_ERROR);
}

function asRow(value: unknown): Row {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    fail();
  }
  return value as Row;
}

function count(row: Row, key: string): number {
  const value = row[key];
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    fail();
  }
  return value;
}

function countOrNull(row: Row, key: string): number | null {
  return row[key] === null ? null : count(row, key);
}

function isoOrNull(row: Row, key: string): string | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) fail();
  return value;
}

function parseEstimate(value: unknown): ChannelUsageEstimate {
  const row = asRow(value);
  const basis = row.basis;
  if (basis !== "est" && basis !== "overage_est") fail();
  const missing = row.missing;
  if (
    !Array.isArray(missing) ||
    !missing.every((item) => typeof item === "string")
  ) {
    fail();
  }
  return {
    amount_satang: countOrNull(row, "amount_satang"),
    basis,
    missing: [...missing],
  };
}

function parseMonth(value: unknown): ChannelUsageMonth {
  const row = asRow(value);
  if (typeof row.month !== "string" || !MONTH_KEY.test(row.month)) fail();
  const line = asRow(row.line);
  const messenger = asRow(row.messenger);
  const inApp = asRow(row.in_app);
  const updates = asRow(row.updates);
  return {
    month: row.month,
    line: {
      quota_limit: countOrNull(line, "quota_limit"),
      quota_consumed: countOrNull(line, "quota_consumed"),
      snapshot_at: isoOrNull(line, "snapshot_at"),
      inbox_push_sent: count(line, "inbox_push_sent"),
      reply_ack_sent: count(line, "reply_ack_sent"),
      inbound: count(line, "inbound"),
    },
    messenger: {
      sent: count(messenger, "sent"),
      inbound: count(messenger, "inbound"),
    },
    in_app: {
      member_messages: count(inApp, "member_messages"),
      staff_replies: count(inApp, "staff_replies"),
      auto_replies: count(inApp, "auto_replies"),
      threads_started: count(inApp, "threads_started"),
      self_serve_resolved: count(inApp, "self_serve_resolved"),
      median_first_response_s: countOrNull(inApp, "median_first_response_s"),
    },
    updates: {
      campaigns_sent: count(updates, "campaigns_sent"),
      items_delivered: count(updates, "items_delivered"),
      push_sent: count(updates, "push_sent"),
    },
    est_line_cost: parseEstimate(row.est_line_cost),
  };
}

/** Throws (with operator-facing copy) on any shape the card cannot trust. */
export function parseChannelUsageReport(data: unknown): ChannelUsageReport {
  const months = asRow(data).months;
  if (!Array.isArray(months)) fail();
  return { months: months.map(parseMonth) };
}

export async function fetchChannelUsage(
  months: number = CHANNEL_USAGE_CARD_MONTHS,
): Promise<ChannelUsageReport> {
  const res = await client.get<unknown>(
    `${ADMIN_CHANNEL_USAGE_PATH}?months=${months}`,
  );
  return parseChannelUsageReport(res.data);
}
