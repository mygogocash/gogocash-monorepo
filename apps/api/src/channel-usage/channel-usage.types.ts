/**
 * Response contract for `GET /admin/channel-usage` (plan §5.7). Counts and
 * metadata only — never message text, member ids or tokens.
 *
 * Kept in the API for now; the admin cost card (S7) mirrors it. Lift it into
 * `packages/contracts` when a second consumer needs the exact type.
 */

export type ChannelUsageEstimate = {
  /**
   * Integer satang, or null when the overage price, the usage or the free
   * quota is unknown.
   */
  amount_satang: number | null;
  /**
   * Never a bill. `est`: overage plus plan fee. `overage_est`: the plan fee
   * (`LINE_PLAN_FEE_SATANG`) is unknown, so the amount is the overage only
   * and the card must label it "overage estimate".
   */
  basis: 'est' | 'overage_est';
  /**
   * Inputs that were not available, in a stable order:
   * `overage_price`, `plan_fee`, `quota_consumed`, `free_quota`.
   */
  missing: string[];
};

export type ChannelUsageMonth = {
  /** `YYYY-MM` in Asia/Bangkok. */
  month: string;
  line: {
    /** LINE target limit from the latest snapshot in the month (null: none set / no snapshot). */
    quota_limit: number | null;
    /** LINE `totalUsage` from the latest snapshot in the month, as of `snapshot_at`. */
    quota_consumed: number | null;
    /** ISO time of that snapshot. */
    snapshot_at: string | null;
    /** Staff replies sent through the paid Push API. */
    inbox_push_sent: number;
    /** Free `replyToken` acknowledgements. */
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
    /**
     * Campaign recipients of in-app campaigns whose push reported `sent` or
     * `partial` (`campaign_recipients.push_status`). Email and feed-only
     * deliveries are not counted.
     */
    push_sent: number;
  };
  est_line_cost: ChannelUsageEstimate;
};

export type ChannelUsageReport = {
  /** Newest first: `months[0]` is the current Bangkok month. */
  months: ChannelUsageMonth[];
};
